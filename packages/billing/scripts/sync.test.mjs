import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSyncProviders } from './sync.ts'

test('configured Stripe sync succeeds without reading disabled PayPal credentials', () => {
  const env = { BILLING_SYNC_MODE: 'test', STRIPE_SECRET_KEY: 'sk_test_offline' }
  const providers = createSyncProviders(
    (name) => {
      assert.ok(name in env, `Unexpected credential read: ${name}`)
      return env[name]
    },
    { enabled: true, providers: ['stripe'] },
  )
  assert.deepEqual(
    providers.map((provider) => provider.id),
    ['stripe'],
  )
})

test('PayPal-only sync requires sandbox credentials and does not read Stripe credentials', () => {
  const billing = { enabled: true, providers: ['paypal'] }
  const env = {
    BILLING_SYNC_MODE: 'test',
    PAYPAL_CLIENT_ID: 'offline-client',
    PAYPAL_CLIENT_SECRET: 'offline-secret',
  }
  assert.deepEqual(
    createSyncProviders((name) => {
      assert.ok(name in env, `Unexpected credential read: ${name}`)
      return env[name]
    }, billing).map((provider) => provider.id),
    ['paypal'],
  )
  assert.throws(
    () =>
      createSyncProviders(
        (name) => (name === 'PAYPAL_CLIENT_SECRET' ? undefined : env[name]),
        billing,
      ),
    /PayPal sandbox credentials are required/,
  )
})

test('sync rejects non-test modes and live or missing Stripe credentials', () => {
  for (const mode of [undefined, 'live', 'production']) {
    assert.throws(() => createSyncProviders(() => mode), /BILLING_SYNC_MODE=test is required/)
  }
  for (const key of [undefined, 'sk_live_offline']) {
    assert.throws(
      () =>
        createSyncProviders((name) => (name === 'BILLING_SYNC_MODE' ? 'test' : key), {
          enabled: true,
          providers: ['stripe'],
        }),
      /Stripe test credentials are required/,
    )
  }
})

test('live Stripe sync requires live credentials only to apply, a confirmed target database, and defaults to dry run', async () => {
  const { liveSyncConfig } = await import('./sync-stripe-live.ts')
  const base = {
    STRIPE_SECRET_KEY: 'rk_live_offline',
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: 'postgres://app@db.example/xuanxue',
    BILLING_SYNC_DATABASE_CONFIRM: 'xuanxue',
  }
  assert.equal(liveSyncConfig(base).apply, false)
  assert.equal(liveSyncConfig({ ...base, BILLING_SYNC_CONFIRM: 'stripe-live' }).apply, true)
  // 演练不调用 Stripe，不需要也不校验密钥
  assert.deepEqual(liveSyncConfig({ ...base, STRIPE_SECRET_KEY: undefined }), {
    apply: false,
    connectionString: base.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE,
  })
  for (const key of [undefined, 'sk_test_offline'])
    assert.throws(
      () =>
        liveSyncConfig({ ...base, STRIPE_SECRET_KEY: key, BILLING_SYNC_CONFIRM: 'stripe-live' }),
      /Stripe live credentials are required/,
    )
  assert.throws(
    () => liveSyncConfig({ ...base, BILLING_SYNC_DATABASE_CONFIRM: 'other' }),
    /must match the target database name/,
  )
})

test('live Stripe dry run describes monthly subscription prices beside credit packs', async () => {
  const { describeLiveSync } = await import('./sync-stripe-live.ts')
  const lines = describeLiveSync([
    { key: 'plus', currency: 'USD', amount: 499, mapping: 'unsynced:stripe:a', interval: 'month' },
    { key: 'plus', currency: 'TWD', amount: 16200, mapping: 'price_twd', interval: 'month' },
    {
      key: 'premium',
      currency: 'KRW',
      amount: 14000,
      mapping: 'unsynced:stripe:b',
      interval: 'month',
    },
    {
      key: 'reading_single',
      currency: 'USD',
      amount: 199,
      mapping: 'unsynced:stripe:c',
      interval: null,
    },
  ])
  assert.ok(lines.includes('plus TWD 16200 /month price_twd'))
  assert.ok(lines.includes('Would create 3 live Stripe prices:'))
  assert.ok(lines.includes('  + plus USD 499 /month on canonical product'))
  assert.ok(lines.includes('  + premium KRW 14000 /month on ko localized product'))
  assert.ok(
    lines.includes(
      '  + reading_single USD 199 on canonical product + zh-Hant/zh-Hans/ko/ja localized USD variants',
    ),
  )
})

test('live Stripe dry run ignores unsynced placeholders outside the catalog', async () => {
  const { describeLiveSync } = await import('./sync-stripe-live.ts')
  const catalog = new Set(['reading_single|USD|299|'])
  const lines = describeLiveSync(
    [
      {
        key: 'reading_single',
        currency: 'USD',
        amount: 299,
        mapping: 'unsynced:stripe:a',
        interval: null,
      },
      {
        key: 'reading_single',
        currency: 'USD',
        amount: 99,
        mapping: 'unsynced:stripe:b',
        interval: null,
      },
      { key: 'reading_single', currency: 'USD', amount: 199, mapping: 'price_old', interval: null },
    ],
    catalog,
  )
  assert.ok(lines.includes('reading_single USD 99 unsynced (not in catalog, ignored)'))
  assert.ok(lines.includes('reading_single USD 199 price_old'))
  assert.ok(lines.includes('Would create 1 live Stripe prices:'))
  assert.ok(!lines.some((line) => line.startsWith('  + reading_single USD 99 ')))
})

test('catalog tuples cover every current catalog price', async () => {
  const { catalogTuples } = await import('./sync-stripe-live.ts')
  const tuples = catalogTuples()
  assert.ok(tuples.has('reading_single|USD|299|'))
  assert.ok(tuples.has('plus|USD|499|month'))
  assert.ok(!tuples.has('reading_single|USD|99|'))
})

test('live Stripe sync prints conflict instructions with validated ids and hides other errors', async () => {
  const { failureLines } = await import('./sync-stripe-live.ts')
  const { CatalogMappingConflictError } = await import('../src/provider.ts')
  const conflict = new CatalogMappingConflictError({
    provider: 'stripe',
    planPriceId: '019a0000-0000-7000-8000-000000000004',
    container: 'xuanxue_plan_x',
    candidates: ['price_a', 'postgres://app:secret@db.example/x'],
  })
  conflict.catalogItem = 'reading_single one-time USD 299'
  const lines = failureLines(conflict)
  assert.match(lines[0], /reading_single one-time USD 299/)
  assert.match(lines[0], /price_a, \(unrecognized id\)/)
  assert.ok(lines.every((line) => !line.includes('secret')))
  assert.deepEqual(failureLines(new Error('postgres://app:secret@db.example/x')), [
    'Live Stripe sync failed',
  ])
})

test('live Stripe dry run prints only Stripe Price ID shaped mappings', async () => {
  const { describeLiveSync, printableMapping } = await import('./sync-stripe-live.ts')
  assert.equal(printableMapping('price_1AbC'), 'price_1AbC')
  for (const bad of ["postgres://app:ab'cd@db.example/x", 'price_ab cd', 'price_', 'x'])
    assert.equal(printableMapping(bad), '(unrecognized id)')
  const lines = describeLiveSync([
    { key: 'reading_single', currency: 'USD', amount: 1, mapping: "postgres://a:b'c@h/x" },
  ])
  assert.ok(lines.every((line) => !line.includes('postgres')))
})
