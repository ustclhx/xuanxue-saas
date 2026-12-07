import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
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
  // 演练不调用 Stripe，不需要也不校验密钥
  assert.deepEqual(liveSyncConfig({ ...base, STRIPE_SECRET_KEY: undefined }), {
    apply: false,
    connectionString: base.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE,
  })
  // 写入闸：只要设了 BILLING_SYNC_CONFIRM（无论取值、密钥是否齐全）都拒绝
  for (const confirm of ['stripe-live', 'yes'])
    for (const key of ['rk_live_offline', undefined, 'sk_test_offline'])
      assert.throws(
        () => liveSyncConfig({ ...base, STRIPE_SECRET_KEY: key, BILLING_SYNC_CONFIRM: confirm }),
        /已停用写入/,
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

test('live Stripe sync in write mode exits before touching the database or Stripe', async () => {
  const { execFileSync } = await import('node:child_process')
  let failure
  try {
    execFileSync(
      process.execPath,
      [
        // 任何网络请求都会抛错：闸门必须在连库和调用 Stripe 之前生效
        '--import',
        'data:text/javascript,globalThis.fetch%20%3D%20()%20%3D%3E%20%7Bthrow%20new%20Error(%22HTTP%20forbidden%22)%7D',
        '--experimental-strip-types',
        'scripts/sync-stripe-live.ts',
      ],
      {
        cwd: new URL('../', import.meta.url),
        env: {
          ...process.env,
          // 不可达的库：闸门之后若尝试连接会超时或报连接错误，而不是闸门提示
          CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE:
            'postgres://app:pw@127.0.0.1:1/xuanxue',
          BILLING_SYNC_DATABASE_CONFIRM: 'xuanxue',
          BILLING_SYNC_CONFIRM: 'stripe-live',
          STRIPE_SECRET_KEY: 'rk_live_offline',
        },
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 30_000,
      },
    )
  } catch (error) {
    failure = error
  }
  assert.ok(failure, 'write mode must exit non-zero')
  assert.equal(failure.status, 1)
  assert.match(failure.stderr, /已停用写入/)
  assert.doesNotMatch(failure.stderr, /Live Stripe sync failed|127\.0\.0\.1/)
})

// 实际入口（package.json 的 sync 命令）：配置读取、建连和同步失败都只打印固定文本、以 1 退出，不回显连接串与原始异常。
// 每个用例在自己的临时目录放测试配置（BILLING_SYNC_ENV_ROOT），不读工作区真实的 .env.local / .env.worktree。
const BILLING_DIR = fileURLToPath(new URL('..', import.meta.url))
const FAKE_SECRET = 'leaked-db-password'
function runSyncEntry(files) {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const [command, ...args] = manifest.scripts.sync.split(' ')
  assert.equal(command, 'node')
  // 入口不再由 Node 预读环境文件：那样文件有问题时会在脚本启动前直接报错，绕过安全出口
  assert.ok(!args.some((arg) => arg.startsWith('--env-file')), manifest.scripts.sync)
  const root = mkdtempSync(join(tmpdir(), 'billing-sync-entry-'))
  try {
    for (const [name, content] of Object.entries(files)) {
      if (content === null) mkdirSync(join(root, name))
      else writeFileSync(join(root, name), content)
    }
    const result = spawnSync(process.execPath, args, {
      cwd: BILLING_DIR,
      env: { PATH: process.env.PATH, BILLING_SYNC_ENV_ROOT: root },
      encoding: 'utf8',
      timeout: 60_000,
    })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('测试模式命令：.env.local 读不了（是目录）时只打印固定文本并以 1 退出', () => {
  const { status, stdout, stderr } = runSyncEntry({ '.env.local': null })
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.equal(
    stderr,
    'Could not read .env.local; make it a readable KEY=value file or remove it\n',
  )
})

test('测试模式命令：数据库连不上时只打印固定文本，不回显连接串与驱动报错', () => {
  const { status, stdout, stderr } = runSyncEntry({
    '.env.local': [
      'BILLING_SYNC_MODE=test',
      'STRIPE_SECRET_KEY=sk_test_offline',
      `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=postgres://leak:${FAKE_SECRET}@127.0.0.1:1/offline`,
      '',
    ].join('\n'),
  })
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.equal(stderr.trim(), 'Billing sync failed')
  for (const text of [FAKE_SECRET, '127.0.0.1', 'ECONNREFUSED', 'cause'])
    assert.ok(!stderr.includes(text), stderr)
})

test('测试模式命令：没有测试模式开关时打印固定提示，不进入同步', () => {
  const { status, stdout, stderr } = runSyncEntry({})
  assert.equal(status, 1)
  assert.equal(stdout, '')
  assert.equal(
    stderr.trim(),
    'BILLING_SYNC_MODE=test is required; live/production sync is forbidden',
  )
})

test('本地配置目录只接受绝对路径', async () => {
  const { configRoot } = await import('./sync.ts')
  assert.throws(() => configRoot('relative/dir'), /absolute path/)
  assert.equal(configRoot('/tmp/x'), '/tmp/x')
})
