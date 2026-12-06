import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { getSecretRequirements } from '../staging/check-secrets.mjs'
import { checkRelease } from './check-release.mjs'
import { checkProductionSecrets } from './check-secrets.mjs'
import {
  checkEnvs,
  checkSiteVars,
  parseJsonc,
  parsePlausibleSites,
  resolvePlausibleSite,
} from './check-wrangler-envs.mjs'
import {
  buildChecks,
  keyTables,
  majorVersion,
  migrationCount,
  pgEnv,
  verifyRestore,
} from './verify-restore.mjs'

/** 只验证单项规则的最小 web 配置：三个环境都带 RL_SHARE_CARD，namespace_id 各不相同。 */
const shareCardLimit = (namespace_id) => [
  { name: 'RL_SHARE_CARD', namespace_id, simple: { limit: 30, period: 60 } },
]

const wrangler = (app) =>
  parseJsonc(readFileSync(new URL(`../../apps/${app}/wrangler.jsonc`, import.meta.url), 'utf8'))

test('JSONC parser keeps // inside strings and drops comments and trailing commas', () => {
  assert.deepEqual(parseJsonc('{ "url": "https://a.b", // c\n "x": [1, 2,], /* d */ }'), {
    url: 'https://a.b',
    x: [1, 2],
  })
})

test('real web and jobs configs keep production aligned with staging', () => {
  for (const app of ['web', 'jobs']) assert.deepEqual(checkEnvs(app, wrangler(app)), [])
})

test('production drift, staging reuse and forbidden vars are reported', () => {
  const config = wrangler('web')
  const production = config.env.production
  production.kv_namespaces = []
  config.env.staging.hyperdrive[0].id = 'f'.repeat(32)
  production.hyperdrive[0].id = config.env.staging.hyperdrive[0].id
  production.queues.producers[0].queue = 'email-staging'
  production.vars.AI_FAULT_INJECTION = 'true'
  production.vars.UI_PREVIEW = 'true'
  const problems = checkEnvs('web', config)
  assert.ok(problems.includes('web: production is missing binding kv:CACHE'))
  assert.ok(problems.some((line) => line.includes('reuses staging resource id')))
  assert.ok(problems.includes('web: production references staging value email-staging'))
  assert.ok(problems.includes('web: production must not set AI_FAULT_INJECTION'))
  assert.ok(problems.includes('web: production must not set UI_PREVIEW'))
})

test('production requires explicit live payment mode for web and jobs', () => {
  for (const app of ['web', 'jobs']) {
    for (const mode of [undefined, 'test']) {
      const config = wrangler(app)
      if (mode === undefined) delete config.env.production.vars.PAYMENT_MODE
      else config.env.production.vars.PAYMENT_MODE = mode
      assert.ok(checkEnvs(app, config).includes(`${app}: production PAYMENT_MODE must be live`))
    }
  }
})

test('generator placeholder ids shared by staging and production are not staging reuse', () => {
  const config = wrangler('web')
  const placeholder = `${'0'.repeat(24)}00000003`
  config.env.staging.kv_namespaces[0].id = placeholder
  config.env.production.kv_namespaces[0].id = placeholder
  assert.deepEqual(checkEnvs('web', config), [])
  // 真实 ID 复用仍然报告
  config.env.staging.hyperdrive[0].id = 'f'.repeat(32)
  config.env.production.hyperdrive[0].id = config.env.staging.hyperdrive[0].id
  assert.ok(checkEnvs('web', config).some((line) => line.includes('reuses staging resource id')))
})

test('web declares RL_SHARE_CARD in every environment with its own namespace', () => {
  for (const environment of ['top-level', 'staging', 'production']) {
    const config = wrangler('web')
    const env = environment === 'top-level' ? config : config.env[environment]
    env.ratelimits = env.ratelimits.filter((item) => item.name !== 'RL_SHARE_CARD')
    // production 缺少时同时触发绑定集合不一致，这里只断言本条规则。
    assert.ok(
      checkEnvs('web', config).includes(`web: ${environment} is missing ratelimit RL_SHARE_CARD`),
    )
  }
  const shared = wrangler('web')
  const card = shared.env.staging.ratelimits.find((item) => item.name === 'RL_SHARE_CARD')
  card.namespace_id = shared.ratelimits.find((item) => item.name === 'RL_SHARE_CARD').namespace_id
  assert.ok(
    checkEnvs('web', shared).some((line) =>
      line.includes(`namespace_id ${card.namespace_id} is shared by top-level RL_SHARE_CARD`),
    ),
  )
})

test('production jobs must declare a Cron profile that matches its triggers', () => {
  const missing = wrangler('jobs')
  delete missing.env.production.vars.CRON_PROFILE
  assert.ok(
    checkEnvs('jobs', missing).includes(
      'jobs: production CRON_PROFILE must be declared as reduced or default',
    ),
  )
  // 用与当前档位相反的触发器构造不一致，生产档位改动时用例不随之失效
  const mismatch = wrangler('jobs')
  const profile = mismatch.env.production.vars.CRON_PROFILE
  mismatch.env.production.triggers.crons = [profile === 'reduced' ? '*/5 * * * *' : '*/30 * * * *']
  assert.ok(
    checkEnvs('jobs', mismatch).includes(
      `jobs: production crons do not match CRON_PROFILE=${profile}`,
    ),
  )
  assert.deepEqual(
    checkEnvs('jobs', wrangler('jobs')).filter((line) => line.includes('CRON_PROFILE')),
    [],
  )
})

const paypalConfig = {
  billing: { enabled: true, providers: ['paypal'] },
  auth: { oauth: [], turnstile: false },
}
const paypalRequirements = getSecretRequirements(paypalConfig)

test('production secret check rejects missing PayPal credentials in either Worker and only prints names', async () => {
  const lines = []
  const calls = []
  const code = await checkProductionSecrets({
    config: paypalConfig,
    list: async (worker, environment) => {
      calls.push([worker, environment])
      return [...paypalRequirements[worker].required, ...paypalRequirements[worker].optional]
        .filter((name) => name !== 'PAYPAL_WEBHOOK_ID')
        .map((name) => ({ name, value: 'private-secret-value' }))
    },
    write: (line) => lines.push(line),
  })
  assert.equal(code, 1)
  assert.deepEqual(calls, [
    ['web', 'production'],
    ['jobs', 'production'],
  ])
  assert.deepEqual(lines, ['web required: PAYPAL_WEBHOOK_ID', 'jobs required: PAYPAL_WEBHOOK_ID'])
})

test('PayPal-only production does not require Stripe credentials', async () => {
  const lines = []
  const code = await checkProductionSecrets({
    config: paypalConfig,
    list: async (worker) =>
      [...paypalRequirements[worker].required, ...paypalRequirements[worker].optional].map(
        (name) => ({ name }),
      ),
    write: (line) => lines.push(line),
  })
  assert.equal(code, 0)
  assert.deepEqual(lines, [])
})

test('production rejects template resources and wrong domain bindings', () => {
  const config = wrangler('web')
  const production = config.env.production
  production.name = 'saas-web-production'
  production.workers_dev = true
  production.r2_buckets[0].bucket_name = 'saas-files-production'
  production.queues.producers[0].queue = 'saas-email-production'
  production.vars.APP_URL = 'https://app.ezarouter.cc'
  production.vars.R2_FILES_BUCKET = 'saas-files-production'
  production.routes = [{ pattern: 'app.ezarouter.cc', custom_domain: true }]
  production.ratelimits[0].namespace_id = config.env.staging.ratelimits[0].namespace_id
  const problems = checkEnvs('web', config)
  for (const expected of [
    'unexpected production Worker name',
    'production workers.dev and preview URLs must be disabled',
    'unexpected production R2 bucket',
    'unexpected production queue for EMAIL_QUEUE',
    'production APP_URL must be the western origin',
    'production R2_FILES_BUCKET must match the FILES bucket',
    'production routes must bind both production custom domains',
    'production reuses staging ratelimit namespace RL_AUTH',
  ])
    assert.ok(
      problems.some((line) => line.includes(expected)),
      expected,
    )
})

test('release workflow builds with both origins and verifies both sites independently', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/deploy-production.yml', import.meta.url),
    'utf8',
  )
  assert.match(workflow, /EAST_URL: https:\/\/ganjiday\.com/)
  assert.match(workflow, /WEST_URL: https:\/\/arcanumber\.com/)
  assert.doesNotMatch(workflow, /ezarouter/)
  const build = workflow.split('- name: Build web\n')[1].split('\n      - name:')[0]
  assert.match(build, /EAST_URL: \$\{\{ env\.EAST_URL }}/)
  assert.match(build, /WEST_URL: \$\{\{ env\.WEST_URL }}/)
  assert.match(build, /APP_URL: \$\{\{ env\.WEST_URL }}/)
  for (const site of ['EAST', 'WEST']) {
    assert.ok(workflow.includes(`wait-healthy.mjs "$${site}_URL/api/health" "$DEPLOY_SHA"`))
    assert.ok(workflow.includes(`PRODUCTION_URL: \u0024{{ env.${site}_URL }}`))
  }
  assert.ok(workflow.includes('--project production --output test-results/east'))
  assert.ok(workflow.includes('--project production --output test-results/west'))
})

test('production jobs must declare a Cron profile that matches its triggers', () => {
  const missing = wrangler('jobs')
  delete missing.env.production.vars.CRON_PROFILE
  assert.ok(
    checkEnvs('jobs', missing).includes(
      'jobs: production CRON_PROFILE must be declared as reduced or default',
    ),
  )
  // 用与当前档位相反的触发器构造不一致，生产档位改动时用例不随之失效
  const mismatch = wrangler('jobs')
  const profile = mismatch.env.production.vars.CRON_PROFILE
  mismatch.env.production.triggers.crons = [profile === 'reduced' ? '*/5 * * * *' : '*/30 * * * *']
  assert.ok(
    checkEnvs('jobs', mismatch).includes(
      `jobs: production crons do not match CRON_PROFILE=${profile}`,
    ),
  )
  assert.deepEqual(
    checkEnvs('jobs', wrangler('jobs')).filter((line) => line.includes('CRON_PROFILE')),
    [],
  )
})

const sha = 'a'.repeat(40)

function run(overrides = {}) {
  const lines = []
  const deps = {
    isOnMain: async () => true,
    stagingRuns: async () => [{ head_sha: sha, status: 'completed', conclusion: 'success' }],
    ciRuns: async () => [
      {
        head_sha: sha,
        head_branch: 'main',
        event: 'push',
        status: 'completed',
        conclusion: 'success',
      },
    ],
    write: (line) => lines.push(line),
    ...overrides,
  }
  const target = 'sha' in overrides ? overrides.sha : sha
  return checkRelease(target, deps).then((code) => ({ code, lines }))
}

test('accepts a main commit with a successful staging deployment', async () => {
  const { code, lines } = await run()
  assert.equal(code, 0)
  assert.match(lines[0], /deployed to staging/)
})

test('rejects a commit that is not on main before querying staging runs', async () => {
  let queried = false
  const { code, lines } = await run({
    isOnMain: async () => false,
    stagingRuns: async () => {
      queried = true
      return []
    },
  })
  assert.equal(code, 1)
  assert.equal(queried, false)
  assert.match(lines[0], /not on main/)
})

test('rejects a commit without a successful staging deployment of the same SHA', async () => {
  const other = 'b'.repeat(40)
  for (const runs of [
    [],
    [{ head_sha: sha, status: 'completed', conclusion: 'failure' }],
    [{ head_sha: other, status: 'completed', conclusion: 'success' }],
    [{ head_sha: sha, status: 'in_progress', conclusion: null }],
  ]) {
    const { code, lines } = await run({ stagingRuns: async () => runs })
    assert.equal(code, 1)
    assert.match(lines[0], /no successful Deploy staging run/)
  }
})

test('rejects abbreviated or malformed SHAs', async () => {
  for (const value of [undefined, '', 'abc1234', 'z'.repeat(40)]) {
    const { code } = await run({ sha: value })
    assert.equal(code, 1)
  }
})

test('backup probe client is new enough to read the production server version', () => {
  // backup.sh 先用探测镜像读服务器版本：探测客户端不得低于生产主版本（xuanxue 生产为 Postgres 18），否则连版本都读不出。
  // 恢复校验不写死主版本：verify-restore.mjs 从 SOURCE_DATABASE_URL 读生产实际版本（#371）。
  const backup = readFileSync(new URL('./backup.sh', import.meta.url), 'utf8')
  const probe = /PROBE_IMAGE=\$\{BACKUP_PG_PROBE_IMAGE:-postgres:(\d+)\}/.exec(backup)
  assert.ok(probe, 'backup.sh must declare the probe image')
  assert.ok(Number(probe[1]) >= 18, 'raise the backup probe image to the production major')
  assert.match(buildChecks({ expectedMigrations: 1, sourceMajor: 18 })[0].sql, />= 18$/)
})

test('restore checks compare migrations with the journal and add role checks only on request', () => {
  assert.equal(migrationCount(JSON.stringify({ entries: [{}, {}, {}] })), 3)
  const base = buildChecks({ expectedMigrations: 16, sourceMajor: 18 })
  assert.deepEqual(
    base.map((check) => check.name),
    ['server_version', 'migrations', 'business_tables', 'constraints', 'credits_balance'],
  )
  // 按生产实际大版本校验，不写死版本号：恢复目标不得低于生产
  assert.match(base[0].sql, /server_version_num'\)::int \/ 10000 >= 18$/)
  assert.equal(majorVersion('180007'), 18)
  assert.equal(majorVersion('170004'), 17)
  assert.throws(() => majorVersion('abc'))
  assert.match(base[1].sql, /count\(\*\) = 16 FROM drizzle\.__drizzle_migrations/)
  assert.deepEqual(
    buildChecks({ expectedMigrations: 16, sourceMajor: 18, roles: true })
      .slice(-2)
      .map((check) => check.name),
    ['roles', 'role_permissions'],
  )
})

test('restore connection is split into PG env vars', () => {
  assert.deepEqual(pgEnv('postgresql://ro%40x:p%2Fw@db.example:6543/saas?sslmode=require'), {
    PGHOST: 'db.example',
    PGPORT: '6543',
    PGUSER: 'ro@x',
    PGPASSWORD: 'p/w',
    PGDATABASE: 'saas',
    PGSSLMODE: 'require',
  })
})

test('restore verification fails when any check is false and never prints credentials', () => {
  const lines = []
  const code = verifyRestore({
    url: 'postgresql://readonly:secret-pw@db.example/saas',
    sourceUrl: 'postgresql://readonly:source-pw@prod.example/saas',
    write: (line) => lines.push(line),
    run: (sql) => {
      if (sql === "SELECT current_setting('server_version_num')")
        return { ok: true, value: '180007' }
      if (sql.startsWith('SELECT count(*) FROM public')) return { ok: true, value: '7' }
      if (sql.includes('credit_ledger')) return { ok: true, value: 'f' }
      return { ok: true, value: 't' }
    },
  })
  assert.equal(code, 1)
  assert.ok(lines.includes('{"check":"credits_balance","ok":false}'))
  assert.equal(lines.filter((line) => line.includes('"rows":7')).length, keyTables.length)
  assert.ok(lines.includes('{"check":"source_version","ok":true,"major":18}'))
  assert.ok(
    lines.every(
      (line) =>
        !line.includes('secret-pw') &&
        !line.includes('db.example') &&
        !line.includes('source-pw') &&
        !line.includes('prod.example'),
    ),
  )
})

test('restore verification fails when the production version cannot be read', () => {
  const lines = []
  const code = verifyRestore({
    url: 'postgresql://readonly:secret-pw@db.example/saas',
    sourceUrl: 'postgresql://readonly:source-pw@prod.example/saas',
    write: (line) => lines.push(line),
    run: () => ({ ok: false, value: null }),
  })
  assert.equal(code, 1)
  assert.deepEqual(lines, ['{"check":"source_version","ok":false}'])
})

test('production requires successful main push CI in addition to staging', async () => {
  const { code } = await run({ ciRuns: async () => [] })
  assert.equal(code, 1)
})

test('testing CI bypass still requires main ancestry and staging success', async () => {
  assert.equal((await run({ phase: 'testing', isOnMain: async () => false })).code, 1)
  assert.equal((await run({ phase: 'testing', stagingRuns: async () => [] })).code, 1)
})

// 这些用例只覆盖站点变量；最小配置会命中项目自有的生产资源规则，这里只看站点相关问题。
const siteProblems = (problems) => problems.filter((line) => /share|PLAUSIBLE/.test(line))

test('site vars: staging must not share production site settings, web and jobs must agree', () => {
  const env = (vars) => ({
    ratelimits: shareCardLimit('1'),
    env: {
      staging: { vars, ratelimits: shareCardLimit('2') },
      production: {
        vars: { APP_URL: 'https://a.example', PLAUSIBLE_DOMAIN: 'a' },
        ratelimits: shareCardLimit('3'),
      },
    },
  })
  assert.match(checkEnvs('web', env({ APP_URL: 'https://a.example' })).join(), /share APP_URL/)
  assert.match(
    checkEnvs('web', env({ APP_URL: 'https://s.example', PLAUSIBLE_DOMAIN: 'a' })).join(),
    /share PLAUSIBLE_DOMAIN/,
  )
  assert.deepEqual(
    siteProblems(
      checkEnvs('web', env({ APP_URL: 'https://s.example', PLAUSIBLE_DOMAIN: 'a-staging' })),
    ),
    [],
  )
  const web = env({ APP_URL: 'https://s.example', PLAUSIBLE_DOMAIN: 'a-staging' })
  assert.deepEqual(checkSiteVars(web, web), [])
  assert.match(
    checkSiteVars(web, env({ APP_URL: 'https://s.example', PLAUSIBLE_DOMAIN: 'other' })).join(),
    /disagree on PLAUSIBLE_DOMAIN/,
  )
})

// 与 @xuanxue/config 的 analytics.test.ts 读取同一份用例，门禁与运行时解析不能各自漂移。
const sitesCases = JSON.parse(
  readFileSync(
    new URL('../../packages/config/src/plausible-sites.cases.json', import.meta.url),
    'utf8',
  ),
).cases
for (const item of sitesCases)
  test(`PLAUSIBLE_SITES shared case: ${item.name}`, () => {
    const parsed = parsePlausibleSites(item.raw)
    if (item.error) {
      assert.ok(parsed.error)
      return
    }
    assert.deepEqual(parsed, { sites: item.sites })
    for (const [host, fallback, expected] of item.resolve ?? [])
      assert.equal(resolvePlausibleSite(parsed.sites, fallback, host), expected)
  })

test('site vars: PLAUSIBLE_SITES must parse, stay apart across environments and match in web/jobs', () => {
  const config = (staging, production) => ({
    ratelimits: shareCardLimit('1'),
    env: {
      staging: {
        vars: { APP_URL: 'https://s.example', ...staging },
        ratelimits: shareCardLimit('2'),
      },
      production: {
        vars: { APP_URL: 'https://a.example', ...production },
        ratelimits: shareCardLimit('3'),
      },
    },
  })
  const production = { PLAUSIBLE_SITES: 'a.example=a,b.example=b' }
  assert.deepEqual(siteProblems(checkEnvs('web', config({}, production))), [])
  assert.deepEqual(
    siteProblems(
      checkEnvs('web', config({ PLAUSIBLE_SITES: 's.a.example=a-staging' }, production)),
    ),
    [],
  )
  assert.match(
    checkEnvs('web', config({ PLAUSIBLE_SITES: 's.example=b' }, production)).join(),
    /share Plausible site b/,
  )
  // staging 兜底等于生产映射里的 site，同样串站。
  assert.match(
    checkEnvs('web', config({ PLAUSIBLE_DOMAIN: 'a' }, production)).join(),
    /share Plausible site a/,
  )
  assert.match(
    checkEnvs('web', config({ PLAUSIBLE_SITES: 'x.example=a' }, { PLAUSIBLE_DOMAIN: 'a' })).join(),
    /share Plausible site a/,
  )
  for (const bad of ['a.example', '=a', 'a.example=a,'])
    assert.match(
      checkEnvs('web', config({}, { PLAUSIBLE_SITES: bad })).join(),
      /env\.production PLAUSIBLE_SITES/,
    )
  const web = config({}, production)
  assert.deepEqual(checkSiteVars(web, web), [])
  assert.match(
    checkSiteVars(web, config({}, { PLAUSIBLE_SITES: 'a.example=a' })).join(),
    /production: web and jobs disagree on PLAUSIBLE_SITES/,
  )
})

test('pvuv vars: PVUV_SITES must parse, PVUV_SITE must be one id, staging and production never share a site (add-growth-autoprovision 3.3)', () => {
  // 项目改动：本项目 checkEnvs 另有生产 Worker 名、域名、支付模式等规则，最小配置会报这些问题；本用例只看 pvuv
  const checkPvuv = (...args) => checkEnvs(...args).filter((problem) => /pvuv/i.test(problem))
  const config = (staging, production) => ({
    ratelimits: shareCardLimit('1'),
    env: {
      staging: {
        vars: { APP_URL: 'https://s.example', ...staging },
        ratelimits: shareCardLimit('2'),
      },
      production: {
        vars: { APP_URL: 'https://a.example', ...production },
        ratelimits: shareCardLimit('3'),
      },
    },
  })
  // 未配置（空值）时不报任何问题
  assert.deepEqual(
    checkPvuv('web', config({ PVUV_SITE: '', PVUV_SITES: '' }, { PVUV_SITE: '', PVUV_SITES: '' })),
    [],
  )
  const production = { PVUV_SITES: 'a.example=site_a,www.b.example=site_b' }
  assert.deepEqual(checkPvuv('web', config({ PVUV_SITE: 'site_staging' }, production)), [])
  assert.deepEqual(checkPvuv('web', config({}, { PVUV_SITE: 'site_a' })), [])
  assert.match(
    checkPvuv('web', config({ PVUV_SITE: 'site_b' }, production)).join(),
    /staging and production share pvuv site site_b/,
  )
  assert.match(
    checkPvuv('web', config({ PVUV_SITES: 's.example=site_a' }, production)).join(),
    /share pvuv site site_a/,
  )
  assert.match(
    checkPvuv('web', config({ PVUV_SITE: 'site_x' }, { PVUV_SITE: 'site_x' })).join(),
    /share pvuv site site_x/,
  )
  for (const bad of ['a.example', '=a', 'a.example=a,', 'a.example=a,a.example=b'])
    assert.match(
      checkPvuv('web', config({}, { PVUV_SITES: bad })).join(),
      /env\.production PVUV_SITES/,
    )
  assert.match(
    checkPvuv('web', config({ PVUV_SITE: 'a b' }, {})).join(),
    /env\.staging PVUV_SITE "a b" is not a valid site id/,
  )
  // 本项目：生产两站各自的 pvuv site（沿用线上 data-site），不设兜底；staging 不统计
  const web = wrangler('web')
  assert.equal(web.env.production.vars.PVUV_SITE ?? '', '')
  assert.equal(web.env.production.vars.PVUV_SITES, 'arcanumber.com=9WXDSwET,ganjiday.com=jphDLWjj')
  assert.equal(web.env.staging.vars.PVUV_SITE ?? '', '')
  assert.equal(web.env.staging.vars.PVUV_SITES ?? '', '')
  assert.deepEqual(checkPvuv('web', web), [])
})

test('UI_PREVIEW opens /dev/ui in development and staging only (add-ui-design-system D6)', () => {
  const config = wrangler('web')
  assert.equal(config.vars.UI_PREVIEW, 'true')
  assert.equal(config.env.staging.vars.UI_PREVIEW, 'true')
  assert.equal('UI_PREVIEW' in config.env.production.vars, false)
  assert.equal('UI_PREVIEW' in (wrangler('jobs').env.production.vars ?? {}), false)
})
