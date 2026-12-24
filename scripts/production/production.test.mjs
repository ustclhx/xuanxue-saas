import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse as parseYaml } from 'yaml'
import { createCloudflareApi } from '../deploy/cloudflare-api.mjs'
import { verifyActivation } from '../deploy/verify-activation.mjs'
import { entryFixture } from '../lib/entry-fixture.mjs'
import { getSecretRequirements } from '../staging/check-secrets.mjs'
import { checkRelease } from './check-release.mjs'
import { checkProductionSecrets } from './check-secrets.mjs'
import {
  checkAuthWorker,
  checkEnvs,
  checkProjectProduction,
  checkShareRenderer,
  checkSiteVars,
  parseJsonc,
  parsePlausibleSites,
  resolvePlausibleSite,
  wranglerEnvProblems,
} from './check-wrangler-envs.mjs'
import { stagingPresence } from './staging-presence.mjs'
import {
  buildChecks,
  keyTables,
  majorVersion,
  migrationCount,
  pgEnv,
  verifyRestore,
} from './verify-restore.mjs'

/** 只验证单项规则的最小 web 配置：三个环境都带 RL_SHARE_CARD（namespace_id 各不相同）与版本元数据绑定。 */
const shareCardLimit = (namespace_id) => [
  { name: 'RL_SHARE_CARD', namespace_id, simple: { limit: 30, period: 60 } },
]
const versionMetadata = { binding: 'CF_VERSION_METADATA' }

const wrangler = (app) =>
  parseJsonc(readFileSync(new URL(`../../apps/${app}/wrangler.jsonc`, import.meta.url), 'utf8'))

/**
 * 跨环境规则用的完整独立 web 夹具（顶层、staging、production 齐全），不读本仓库配置：
 * 不带预发的衍生项目同样能跑这些用例。
 */
const webFixture = () => {
  const env = (suffix, { kv, hyperdrive, namespace, vars }) => ({
    kv_namespaces: [{ binding: 'CACHE', id: kv }],
    hyperdrive: [{ binding: 'HYPERDRIVE', id: hyperdrive }],
    queues: { producers: [{ binding: 'EMAIL_QUEUE', queue: `acme-email${suffix}` }] },
    ratelimits: shareCardLimit(namespace),
    // main 起 web 每个环境都要声明版本元数据绑定（check-wrangler-envs REQUIRED_VERSION_METADATA）
    version_metadata: { binding: 'CF_VERSION_METADATA' },
    vars,
  })
  return {
    ...env('', {
      kv: 'a'.repeat(32),
      hyperdrive: 'b'.repeat(32),
      namespace: '1',
      vars: { UI_PREVIEW: 'true' },
    }),
    env: {
      staging: env('-staging', {
        kv: 'c'.repeat(32),
        hyperdrive: 'd'.repeat(32),
        namespace: '2',
        vars: { APP_URL: 'https://staging.acme.example', UI_PREVIEW: 'true' },
      }),
      production: env('-production', {
        kv: 'e'.repeat(32),
        hyperdrive: '1'.repeat(32),
        namespace: '3',
        vars: { APP_URL: 'https://acme.example' },
      }),
    },
  }
}

test('JSONC parser keeps // inside strings and drops comments and trailing commas', () => {
  assert.deepEqual(parseJsonc('{ "url": "https://a.b", // c\n "x": [1, 2,], /* d */ }'), {
    url: 'https://a.b',
    x: [1, 2],
  })
})

test('real web and jobs configs keep production aligned with staging', () => {
  for (const app of ['web', 'jobs']) {
    assert.deepEqual(checkEnvs(app, wrangler(app)), [])
    assert.deepEqual(checkProjectProduction(app, wrangler(app)), [])
  }
})

test('cross-environment fixture is clean before any change', () => {
  assert.deepEqual(checkEnvs('web', webFixture()), [])
})

test('production drift, staging reuse and forbidden vars are reported', () => {
  const config = webFixture()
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
      assert.ok(
        checkProjectProduction(app, config).includes(
          `${app}: production PAYMENT_MODE must be live`,
        ),
      )
    }
  }
})

test('a project without staging compares production bindings with the top level', () => {
  for (const app of ['web', 'jobs']) {
    const config = wrangler(app)
    delete config.env.staging
    assert.deepEqual(checkEnvs(app, config), [])
  }
  const config = wrangler('web')
  delete config.env.staging
  config.env.production.kv_namespaces = []
  config.env.production.vars.AI_FAULT_INJECTION = 'enabled'
  const problems = checkEnvs('web', config)
  assert.ok(
    problems.includes(
      'web: production is missing binding kv:CACHE (compared with top-level; this project has no staging)',
    ),
  )
  assert.ok(problems.includes('web: production must not set AI_FAULT_INJECTION'))
  assert.ok(!problems.some((line) => /staging is missing|env\.staging/.test(line)))
  // 不带预发时版本元数据绑定照样逐环境检查：production 漏声明 CF_VERSION_METADATA 要失败（drop-derived-staging 1.7）
  const noVersion = wrangler('web')
  delete noVersion.env.staging
  delete noVersion.env.production.version_metadata
  assert.deepEqual(checkEnvs('web', noVersion), [
    'web: production must declare "version_metadata": { "binding": "CF_VERSION_METADATA" }',
  ])
  const web = wrangler('web')
  const jobs = wrangler('jobs')
  delete web.env.staging
  delete jobs.env.staging
  assert.deepEqual(checkSiteVars(web, jobs), [])
  delete web.env.production
  assert.deepEqual(checkEnvs('web', web), ['web: env.production is required'])
})

test('without staging, production rules still apply: no workers.dev, no -staging names, valid site maps', () => {
  const config = webFixture()
  delete config.env.staging
  assert.deepEqual(checkEnvs('web', config), [])
  const production = config.env.production
  production.queues.producers[0].queue = 'acme-email-staging'
  production.vars.APP_URL = 'https://acme-web.example.workers.dev'
  production.vars.PLAUSIBLE_SITES = 'acme.example'
  production.vars.PVUV_SITES = 'acme.example=site_a,'
  production.vars.PVUV_SITE = 'a b'
  const problems = checkEnvs('web', config)
  assert.ok(problems.includes('web: production references staging value acme-email-staging'))
  assert.ok(
    problems.includes(
      'web: production references staging value https://acme-web.example.workers.dev',
    ),
  )
  assert.ok(problems.some((line) => line.startsWith('web: env.production PLAUSIBLE_SITES ')))
  assert.ok(problems.some((line) => line.startsWith('web: env.production PVUV_SITES ')))
  assert.ok(problems.includes('web: env.production PVUV_SITE "a b" is not a valid site id'))
  assert.ok(!problems.some((line) => /staging and production share|env\.staging/.test(line)))
})

test('generator placeholder ids shared by staging and production are not staging reuse', () => {
  const config = webFixture()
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
    const config = webFixture()
    const env = environment === 'top-level' ? config : config.env[environment]
    env.ratelimits = env.ratelimits.filter((item) => item.name !== 'RL_SHARE_CARD')
    // production 缺少时同时触发绑定集合不一致，这里只断言本条规则。
    assert.ok(
      checkEnvs('web', config).includes(`web: ${environment} is missing ratelimit RL_SHARE_CARD`),
    )
  }
  const shared = webFixture()
  const card = shared.env.staging.ratelimits.find((item) => item.name === 'RL_SHARE_CARD')
  card.namespace_id = shared.ratelimits.find((item) => item.name === 'RL_SHARE_CARD').namespace_id
  assert.ok(
    checkEnvs('web', shared).some((line) =>
      line.includes(`namespace_id ${card.namespace_id} is shared by top-level RL_SHARE_CARD`),
    ),
  )
})

test('web declares CF_VERSION_METADATA in every environment, checked one by one', () => {
  const envOf = (config, environment) =>
    environment === 'top-level' ? config : config.env[environment]
  const message = (environment) =>
    `web: ${environment} must declare "version_metadata": { "binding": "CF_VERSION_METADATA" }`
  // 环境列表取自实际配置：模板带 staging，新生成的衍生项目默认没有 env.staging
  const named = Object.keys(wrangler('web').env)
  assert.ok(named.includes('production'))
  // 单个环境漏绑（含顶层）
  for (const environment of ['top-level', ...named]) {
    const config = wrangler('web')
    delete envOf(config, environment).version_metadata
    assert.ok(checkEnvs('web', config).includes(message(environment)), environment)
  }
  // 各环境同时漏绑、同时错绑：环境互比看不出来，逐环境核对要报出（无预发时即 production 单独漏绑、错绑）
  const missing = wrangler('web')
  const wrong = wrangler('web')
  for (const environment of named) {
    delete missing.env[environment].version_metadata
    wrong.env[environment].version_metadata = { binding: 'VERSION' }
  }
  for (const config of [missing, wrong]) {
    const problems = checkEnvs('web', config)
    for (const environment of named) assert.ok(problems.includes(message(environment)), environment)
  }
  // jobs 不要求
  assert.deepEqual(checkEnvs('jobs', wrangler('jobs')), [])
})

test('an unterminated block comment is a parse error, not a hang', () => {
  // 旧实现在这里死循环，同进程里的断言等不到结果：放进子进程并限时
  const module = new URL('./check-wrangler-envs.mjs', import.meta.url).href
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { parseJsonc } from ${JSON.stringify(module)}
try { parseJsonc('{ "name": "web" } /* tail'); console.log('parsed') }
catch (error) { console.log(error.name + ': ' + error.message) }`,
    ],
    { encoding: 'utf8', timeout: 5_000 },
  )
  assert.equal(result.signal, null, '解析未闭合注释超时')
  assert.match(result.stdout, /SyntaxError: Unterminated \/\* comment/)
})

test('web 三段都经 SHARE_RENDERER 绑定到同环境的渲染 Worker，渲染 Worker 不开公开地址', () => {
  const web = wrangler('web')
  const renderer = wrangler('share-renderer')
  assert.deepEqual(checkShareRenderer(web, renderer), [])
  const binding = (section) => section.services.find((item) => item.binding === 'SHARE_RENDERER')
  const cases = [
    [
      (w) => {
        binding(w.env.staging).service = 'xuanxue-share-renderer-production'
      },
      /web: env\.staging SHARE_RENDERER must point to xuanxue-share-renderer-staging/,
    ],
    [
      (w) => {
        w.env.production.services = []
      },
      /web: env\.production is missing service binding SHARE_RENDERER/,
    ],
    [
      (_w, r) => {
        r.env.production.workers_dev = true
      },
      /share-renderer: env\.production must disable workers\.dev/,
    ],
    [
      (_w, r) => {
        r.env.staging.routes = [{ pattern: 'x.example/*' }]
      },
      /share-renderer: env\.staging must not bind routes/,
    ],
    [
      (_w, r) => {
        delete r.env.staging
      },
      /share-renderer: env\.staging is missing/,
    ],
  ]
  for (const [change, expected] of cases) {
    const w = structuredClone(web)
    const r = structuredClone(renderer)
    change(w, r)
    assert.match(checkShareRenderer(w, r).join('\n'), expected)
  }
})

test('预发与生产的 web 都绑定同环境的登录 Worker，公开的 web 不许冒充登录 Worker', () => {
  const web = wrangler('web')
  assert.deepEqual(checkAuthWorker(web), [])
  const cases = [
    [(w) => (w.env.production.services = []), /env\.production AUTH_NEAR_DB must point to/],
    [
      (w) => (w.env.staging.services = w.env.production.services),
      /env\.staging AUTH_NEAR_DB must point to xuanxue-web-auth-staging/,
    ],
    [(w) => (w.services = w.env.staging.services), /top-level must not bind AUTH_NEAR_DB/],
    [(w) => (w.env.production.vars.AUTH_WORKER = 'true'), /production must not set AUTH_WORKER/],
    [(w) => (w.vars.AUTH_WORKER = 'false'), /top-level must not set AUTH_WORKER/],
  ]
  for (const [change, expected] of cases) {
    const w = structuredClone(web)
    change(w)
    assert.match(checkAuthWorker(w).join('\n'), expected)
  }
})

test('check-wrangler-envs fails on a config that cannot be parsed instead of passing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wrangler-envs-'))
  try {
    for (const app of ['web', 'jobs', 'share-renderer']) {
      await mkdir(join(root, 'apps', app), { recursive: true })
      await writeFile(join(root, 'apps', app, 'wrangler.jsonc'), JSON.stringify(wrangler(app)))
    }
    assert.deepEqual(wranglerEnvProblems(root), [])
    await writeFile(join(root, 'apps/share-renderer/wrangler.jsonc'), '{ "name": ')
    assert.match(
      wranglerEnvProblems(root).join(),
      /share-renderer: apps\/share-renderer\/wrangler\.jsonc cannot be parsed/,
    )
    // web 绑定了渲染 Worker 却没有它的配置：报出来，而不是当作没有问题
    await rm(join(root, 'apps/share-renderer'), { recursive: true })
    assert.match(wranglerEnvProblems(root).join(), /declares SHARE_RENDERER but .* is missing/)
    await writeFile(join(root, 'apps/web/wrangler.jsonc'), '{ "name": "web", ')
    assert.match(
      wranglerEnvProblems(root).join(),
      /web: apps\/web\/wrangler\.jsonc cannot be parsed/,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/** 发布 job 与两个版本核对步骤；健康地址按步骤 env 覆盖 job env 的方式解析（`${{ env.X }}` 取 job env） */
function verifySteps() {
  const job = parseYaml(
    readFileSync(new URL('../../.github/workflows/deploy-production.yml', import.meta.url), 'utf8'),
  ).jobs.deploy
  const steps = job.steps
  const index = (name) => steps.findIndex((step) => step.name === name)
  const healthUrl = (step) => {
    const env = { ...job.env, ...step.env }
    const url = String(env.PRODUCTION_URL).replace(
      /^\$\{\{ env\.(\w+) \}\}$/,
      (_, key) => job.env[key],
    )
    const arg = /--health "([^"]+)"/.exec(step.run)?.[1]
    return arg?.replace('$PRODUCTION_URL', url)
  }
  return { job, steps, index, healthUrl }
}

test('both sites verify the active Worker version after health and before smoke, with the template command', () => {
  const { steps, index, healthUrl } = verifySteps()
  const west = index('Verify active Worker versions')
  const east = index('Verify active Worker versions (eastern site)')
  assert.ok(west >= 0 && east >= 0, '两站都要有版本核对步骤')
  assert.ok(index('Confirm deployment health and version') < west, '核对在健康检查之后')
  assert.equal(east, west + 1, '东方站核对紧跟模板的核对步骤')
  assert.ok(east < index('Read-only smoke test production'), '东方站核对在冒烟之前')
  // 同一命令、同两份上传记录，只换健康地址；不跳过、不吞掉失败
  assert.equal(steps[east].run, steps[west].run)
  for (const step of [steps[west], steps[east]]) {
    assert.equal(step.if, undefined)
    assert.ok(!step['continue-on-error'])
  }
  assert.equal(healthUrl(steps[west]), 'https://arcanumber.com/api/health')
  assert.equal(healthUrl(steps[east]), 'https://ganjiday.com/api/health')
})

test('same SHA but the eastern site serving another Worker version fails the release', async () => {
  const { steps, index, healthUrl } = verifySteps()
  const web = {
    workerName: 'xuanxue-web-production',
    versionId: 'aaaaaaaa-0000-4000-8000-000000000001',
  }
  const jobs = {
    workerName: 'xuanxue-jobs-production',
    versionId: 'bbbbbbbb-0000-4000-8000-000000000002',
  }
  const stale = 'cccccccc-0000-4000-8000-000000000003'
  const json = (body) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  // 控制面：两个 Worker 都只有这次上传、占 100%
  const api = createCloudflareApi({
    token: 'tok',
    accountId: 'acct',
    fetch: async (input) => {
      const name = new URL(input).pathname.match(/\/workers\/scripts\/([^/]+)\/deployments$/)?.[1]
      const versionId = name === web.workerName ? web.versionId : jobs.versionId
      return json({
        success: true,
        result: {
          deployments: [
            { id: `dep-${name}`, versions: [{ version_id: versionId, percentage: 100 }] },
          ],
        },
      })
    },
  })
  // 两站健康接口返回同一个完整 SHA；西方站是本次上传，东方站还是同一提交的旧上传
  const health = async (input) => {
    const host = new URL(input).host
    return json({
      status: 'ok',
      version: 'd'.repeat(40),
      workerVersionId: host === 'arcanumber.com' ? web.versionId : stale,
    })
  }
  const run = (step) =>
    verifyActivation({
      api,
      fetch: health,
      uploads: { jobs, web },
      healthUrl: healthUrl(step),
      attempts: 2,
      intervalMs: 1,
      sleep: async () => {},
      write: () => {},
    })
  assert.equal(await run(steps[index('Verify active Worker versions')]), 0)
  assert.equal(await run(steps[index('Verify active Worker versions (eastern site)')]), 1)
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

test('发版文件桶会按期清空：web 与 jobs 在预发、生产都不能有别的绑定指向它', () => {
  const problemsAfter = (app, env) => {
    const root = mkdtempSync(join(tmpdir(), 'release-bucket-'))
    try {
      for (const name of ['web', 'jobs', 'share-renderer']) {
        const config = wrangler(name)
        if (name === app)
          config.env[env].r2_buckets.find((item) => item.binding === 'FILES').bucket_name =
            `xuanxue-release-assets-${env}`
        mkdirSync(join(root, 'apps', name), { recursive: true })
        writeFileSync(join(root, 'apps', name, 'wrangler.jsonc'), JSON.stringify(config))
      }
      return wranglerEnvProblems(root).join('\n')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
  assert.equal(problemsAfter(), '')
  for (const app of ['web', 'jobs'])
    for (const env of ['staging', 'production'])
      assert.match(
        problemsAfter(app, env),
        new RegExp(`${app}: env\\.${env} FILES must not use the release assets bucket`),
      )
})

test('发版文件桶按绑定核对：生产、预发都要绑定，且不能和用户文件用同一个桶', () => {
  const bucketOf = (config, env) =>
    config.env[env].r2_buckets.find((item) => item.binding === 'RELEASE_ASSETS')
  const problemsAfter = (change) => {
    const config = wrangler('web')
    change(config)
    return [...checkEnvs('web', config), ...checkProjectProduction('web', config)].join('\n')
  }
  assert.equal(
    problemsAfter(() => {}),
    '',
  )
  assert.match(
    problemsAfter((config) => {
      bucketOf(config, 'production').bucket_name = 'xuanxue-files-production'
    }),
    /unexpected production R2 bucket xuanxue-files-production/,
  )
  assert.match(
    problemsAfter((config) => {
      config.env.production.r2_buckets.pop()
    }),
    /production is missing binding r2:RELEASE_ASSETS/,
  )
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
  const problems = [...checkEnvs('web', config), ...checkProjectProduction('web', config)]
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
  // 两站同一 Worker：健康（完整 SHA）、站点隔离与只读冒烟逐站各跑一遍
  for (const site of ['EAST', 'WEST']) {
    assert.ok(workflow.includes(`node "$script" "$${site}_URL/api/health" "$DEPLOY_SHA"`))
    assert.ok(workflow.includes(`node "$script" production "$${site}_URL"`))
  }
  assert.ok(
    workflow.includes(
      'PRODUCTION_URL="$EAST_URL" pnpm --filter @xuanxue/web exec playwright test --project production --output test-results/east',
    ),
  )
  assert.ok(
    workflow.includes(
      'PRODUCTION_URL="$WEST_URL" pnpm --filter @xuanxue/web exec playwright test --project production --output test-results/west',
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

test('a repository without staging releases main commits that passed CI without querying staging', async () => {
  let queried = false
  const { code, lines } = await run({
    hasStaging: false,
    stagingRuns: async () => {
      queried = true
      return []
    },
  })
  assert.equal(code, 0)
  assert.equal(queried, false)
  assert.match(lines[0], /has no staging deployment/)
})

test('a repository without staging still rejects commits off main or with failed CI', async () => {
  assert.equal((await run({ hasStaging: false, isOnMain: async () => false })).code, 1)
  const failed = await run({
    hasStaging: false,
    phase: 'live',
    ciRuns: async () => [
      {
        head_sha: sha,
        head_branch: 'main',
        event: 'push',
        status: 'completed',
        conclusion: 'failure',
      },
    ],
  })
  assert.equal(failed.code, 1)
})

test('stagingPresence: 完整有预发、完整无预发都能判断，只删了一部分（半残）报错', async () => {
  const root = await mkdtemp(join(tmpdir(), 'release-staging-'))
  const layout = async ({ workflow, web, jobs }) => {
    await rm(root, { recursive: true, force: true })
    for (const [app, staging] of [
      ['web', web],
      ['jobs', jobs],
    ]) {
      await mkdir(join(root, 'apps', app), { recursive: true })
      const env = { production: { vars: {} }, ...(staging ? { staging: { vars: {} } } : {}) }
      // 带注释的 JSONC，与真实配置同一种写法
      await writeFile(
        join(root, 'apps', app, 'wrangler.jsonc'),
        `// ${app}\n${JSON.stringify({ env })}\n`,
      )
    }
    await mkdir(join(root, '.github/workflows'), { recursive: true })
    if (workflow) await writeFile(join(root, '.github/workflows/deploy-staging.yml'), 'name: x\n')
  }
  try {
    await layout({ workflow: true, web: true, jobs: true })
    assert.equal(stagingPresence(root), true)
    await layout({ workflow: false, web: false, jobs: false })
    assert.equal(stagingPresence(root), false)
    // 只删了工作流：两份配置还带 env.staging
    await layout({ workflow: false, web: true, jobs: true })
    assert.throws(
      () => stagingPresence(root),
      /预发配置不完整：有 apps\/web\/wrangler\.jsonc env\.staging、apps\/jobs\/wrangler\.jsonc env\.staging，缺 \.github\/workflows\/deploy-staging\.yml/,
    )
    // 只删了一份配置里的预发
    await layout({ workflow: true, web: true, jobs: false })
    assert.throws(() => stagingPresence(root), /缺 apps\/jobs\/wrangler\.jsonc env\.staging/)
    // 本仓库自身三者一致
    assert.doesNotThrow(() => stagingPresence())
  } finally {
    await rm(root, { recursive: true, force: true })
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
    version_metadata: versionMetadata,
    env: {
      staging: { vars, ratelimits: shareCardLimit('2'), version_metadata: versionMetadata },
      production: {
        vars: { APP_URL: 'https://a.example', PLAUSIBLE_DOMAIN: 'a' },
        ratelimits: shareCardLimit('3'),
        version_metadata: versionMetadata,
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
    version_metadata: versionMetadata,
    env: {
      staging: {
        vars: { APP_URL: 'https://s.example', ...staging },
        ratelimits: shareCardLimit('2'),
        version_metadata: versionMetadata,
      },
      production: {
        vars: { APP_URL: 'https://a.example', ...production },
        ratelimits: shareCardLimit('3'),
        version_metadata: versionMetadata,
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
    version_metadata: versionMetadata,
    env: {
      staging: {
        vars: { APP_URL: 'https://s.example', ...staging },
        ratelimits: shareCardLimit('2'),
        version_metadata: versionMetadata,
      },
      production: {
        vars: { APP_URL: 'https://a.example', ...production },
        ratelimits: shareCardLimit('3'),
        version_metadata: versionMetadata,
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
  if (config.env.staging) assert.equal(config.env.staging.vars.UI_PREVIEW, 'true')
  assert.equal('UI_PREVIEW' in config.env.production.vars, false)
  assert.equal('UI_PREVIEW' in (wrangler('jobs').env.production.vars ?? {}), false)
})

test('发布命令入口按真实文件布局决定是否查预发：有预发要求预发成功，无预发只查 CI，半残停下', () => {
  const sha = 'b'.repeat(40)
  const success = JSON.stringify({
    head_sha: sha,
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
  })
  const scripts = [
    'scripts/lib/is-main.mjs',
    'scripts/deploy/auth-worker-config.mjs',
    'scripts/deploy/resources-lib.mjs',
    'scripts/production/check-wrangler-envs.mjs',
    'scripts/production/staging-presence.mjs',
    'scripts/production/release-policy.mjs',
    'scripts/production/check-release.mjs',
  ]
  // 替身 gh：按查询的工作流返回对应运行记录；替身 git：提交都在 main 上
  const bins = {
    gh: 'case "$*" in *deploy-staging.yml*) printf "%s" "$STAGING_RUNS" ;; *) printf "%s" "$CI_RUNS" ;; esac',
    git: 'exit 0',
  }
  const release = (staging, runs) => {
    const fixture = entryFixture({ staging, scripts, bins })
    try {
      const result = fixture.run('scripts/production/check-release.mjs', [sha], {
        GITHUB_REPOSITORY: 'acme/app',
        RELEASE_PHASE: 'live',
        RELEASE_BYPASS: 'none',
        STAGING_RUNS: runs.staging ?? '',
        CI_RUNS: runs.ci ?? '',
      })
      return { ...result, queried: fixture.calls().filter((line) => line.startsWith('gh ')) }
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }

  const full = release('full', { staging: success, ci: success })
  assert.equal(full.code, 0, full.out)
  assert.ok(full.queried.some((line) => line.includes('deploy-staging.yml')))
  const fullWithoutStaging = release('full', { ci: success })
  assert.equal(fullWithoutStaging.code, 1, fullWithoutStaging.out)
  assert.match(fullWithoutStaging.out, /no successful Deploy staging run/)

  const none = release('none', { ci: success })
  assert.equal(none.code, 0, none.out)
  assert.match(none.out, /no staging deployment/)
  assert.ok(!none.queried.some((line) => line.includes('deploy-staging.yml')))
  assert.ok(none.queried.some((line) => line.includes('ci.yml')))
  assert.equal(release('none', {}).code, 1)

  const half = release('half', { staging: success, ci: success })
  assert.notEqual(half.code, 0)
  assert.match(half.out, /预发配置不完整/)
  assert.deepEqual(half.queried, [])
})
