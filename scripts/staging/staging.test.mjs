import assert from 'node:assert/strict'
import { rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { entryFixture } from '../lib/entry-fixture.mjs'
import {
  checkSecrets,
  getSecretRequirements,
  resolveEnvironment,
  secretRequirements,
} from './check-secrets.mjs'

// PayPal 开关各用显式配置（审查 #384）：只把 'paypal' 加回 template.config 即可恢复，
// 发布配置当前的取值只在 web 的 shipped-payment-config.test.ts 里断言。
const authConfig = { oauth: ['google'], turnstile: true }
const paypalOff = { billing: { enabled: true, providers: ['stripe'] }, auth: authConfig }
const paypalOn = { billing: { enabled: true, providers: ['stripe', 'paypal'] }, auth: authConfig }
const paypalSecrets = ['PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_WEBHOOK_ID']

for (const [name, config, paypal] of [
  ['PayPal off', paypalOff, []],
  ['PayPal on', paypalOn, paypalSecrets],
]) {
  test(`secret check reports the actual staging payment gaps without printing present secrets (${name})`, async () => {
    const lines = []
    const requirements = getSecretRequirements(config)
    const missing = { web: ['GOOGLE_CLIENT_SECRET'], jobs: requirements.jobs.required }
    const code = await checkSecrets({
      config,
      list: async (worker) =>
        [...requirements[worker].required, ...requirements[worker].optional]
          .filter((secret) => !missing[worker].includes(secret))
          .map((secret) => ({ name: secret, type: 'secret_text', value: 'must-not-print' })),
      write: (line) => lines.push(line),
    })
    assert.equal(code, 1)
    assert.deepEqual(lines, [
      'web required: GOOGLE_CLIENT_SECRET',
      'jobs required: STRIPE_SECRET_KEY',
      'jobs required: STRIPE_WEBHOOK_SECRET',
      ...paypal.map((secret) => `jobs required: ${secret}`),
    ])
  })
}

test('secret requirements follow enabled billing, OAuth and Turnstile configuration', () => {
  for (const [config, paypal] of [
    [paypalOff, []],
    [paypalOn, paypalSecrets],
  ])
    assert.deepEqual(getSecretRequirements(config).web.required, [
      'BETTER_AUTH_SECRET',
      'TURNSTILE_SECRET_KEY',
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      ...paypal,
    ])
  const paypal = getSecretRequirements({
    billing: { enabled: true, providers: ['paypal'] },
    auth: { oauth: ['github'], turnstile: false },
  })
  assert.deepEqual(paypal.web.required, [
    'BETTER_AUTH_SECRET',
    'GITHUB_CLIENT_ID',
    'GITHUB_CLIENT_SECRET',
    ...paypalSecrets,
  ])
  assert.deepEqual(paypal.jobs.required, paypalSecrets)
  assert.deepEqual(
    getSecretRequirements({
      billing: { enabled: false, providers: ['stripe', 'paypal'] },
      auth: { oauth: [], turnstile: false },
    }).jobs.required,
    [],
  )
})

test('optional secrets do not block an otherwise configured staging environment', async () => {
  const lines = []
  const code = await checkSecrets({
    list: async (worker, environment) => {
      assert.equal(environment, 'staging')
      return secretRequirements[worker].required.map((name) => ({ name }))
    },
    write: (line) => lines.push(line),
  })
  assert.equal(code, 0)
  assert.deepEqual(lines, [
    'web optional: RESEND_API_KEY',
    'web optional: AI_GATEWAY_TOKEN',
    'web optional: SENTRY_DSN',
    'web optional: R2_ACCESS_KEY_ID',
    'web optional: R2_SECRET_ACCESS_KEY',
    'web optional: INDEXNOW_KEY',
    'jobs optional: RESEND_API_KEY',
    'jobs optional: AI_GATEWAY_TOKEN',
    'jobs optional: SENTRY_DSN',
  ])
})

test('secret list failure and invalid output fail closed without exposing CLI output', async () => {
  const errors = []
  const code = await checkSecrets({
    list: async (worker) => {
      if (worker === 'web') throw new Error('private CLI authentication output')
      return { raw: 'private malformed output' }
    },
    write: () => assert.fail('Failed secret listing must not invent missing secrets'),
    error: (line) => errors.push(line),
  })
  assert.equal(code, 1)
  assert.deepEqual(errors, ['web: secret list failed', 'jobs: secret list failed'])
})

test('显式 --env 生效；不指定时带预发默认 staging、不带预发默认 production', async () => {
  assert.equal(
    resolveEnvironment(['--env', 'production'], () => true),
    'production',
  )
  assert.equal(
    resolveEnvironment(['--env=staging'], () => false),
    'staging',
  )
  assert.equal(
    resolveEnvironment([], () => true),
    'staging',
  )
  assert.equal(
    resolveEnvironment([], () => false),
    'production',
  )
  assert.throws(() => resolveEnvironment(['--env', 'Prod;rm']), /--env 无效/)
  // 半残配置：判断本身报错，不悄悄选一个环境
  assert.throws(
    () =>
      resolveEnvironment([], () => {
        throw new Error('预发配置不完整')
      }),
    /预发配置不完整/,
  )
  const asked = []
  await checkSecrets({
    environment: 'production',
    list: async (worker, environment) => {
      asked.push(`${worker}:${environment}`)
      return secretRequirements[worker].required.map((name) => ({ name }))
    },
    write: () => {},
  })
  assert.deepEqual(asked, ['web:production', 'jobs:production'])
})

test('密钥检查命令入口把实际环境传给 Wrangler：显式 --env 优先，默认按有没有预发，半残不查', () => {
  const scripts = [
    'scripts/lib/is-main.mjs',
    'scripts/deploy/auth-worker-config.mjs',
    'scripts/deploy/resources-lib.mjs',
    'scripts/production/check-wrangler-envs.mjs',
    'scripts/production/staging-presence.mjs',
    'scripts/staging/check-secrets.mjs',
    // 项目改动：密钥清单按 template.config.ts 推导（见 check-secrets.mjs），连同其依赖一起带进临时仓库
    'template.config.ts',
  ]
  const all = JSON.stringify(
    [...new Set(Object.values(secretRequirements).flatMap((item) => item.required))].map(
      (name) => ({ name }),
    ),
  )
  const check = (staging, args) => {
    // 替身 pnpm：记录参数，返回齐全的必填密钥名
    const fixture = entryFixture({ staging, scripts, bins: { pnpm: `printf '%s' '${all}'` } })
    symlinkSync(
      join(fileURLToPath(new URL('../../', import.meta.url)), 'node_modules'),
      join(fixture.root, 'node_modules'),
    )
    try {
      const result = fixture.run('scripts/staging/check-secrets.mjs', args)
      const envs = fixture.calls().map((line) => {
        const [, worker] = /--filter \S+?\/(\w+)/.exec(line) ?? []
        const [, environment] = /--env (\S+)/.exec(line) ?? []
        return `${worker}:${environment}`
      })
      return { ...result, envs }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }
  const explicit = check('full', ['--env', 'production'])
  assert.equal(explicit.code, 0, explicit.out)
  assert.deepEqual(explicit.envs, ['web:production', 'jobs:production'])
  assert.deepEqual(check('full', []).envs, ['web:staging', 'jobs:staging'])
  assert.deepEqual(check('none', []).envs, ['web:production', 'jobs:production'])
  const half = check('half', [])
  assert.notEqual(half.code, 0)
  assert.match(half.out, /预发配置不完整/)
  assert.deepEqual(half.envs, [])
})
