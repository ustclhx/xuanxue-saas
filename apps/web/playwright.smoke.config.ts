import { defineConfig, devices } from '@playwright/test'
import { logTo, serverLogPath } from './e2e/server-log.ts'
import base from './playwright.config.ts'

// 用例会写夹具、在本地签发会话并走登录与付款，不能对着线上站点跑；playwright.unlock-return.config.ts 继承本配置，同样受这里保护
if (
  process.env.STAGING_URL ||
  process.env.PRODUCTION_URL ||
  process.env.E2E_REAL_TURNSTILE === '1' ||
  process.env.CLOUDFLARE_ENV
)
  throw new Error(
    'Smoke e2e only supports the isolated local server and Turnstile stub: unset STAGING_URL, PRODUCTION_URL, E2E_REAL_TURNSTILE and CLOUDFLARE_ENV, then retry. To check a deployed site, run playwright.config.ts with --project staging or --project production',
  )

// 首页年度色带只在季节窗口内出现（annual-entry-events.spec.ts 要点它）：固定构建日期，用例不随运行日期变化
process.env.BUILD_DATE = '2026-12-15'

/**
 * 合并前冒烟分两份，在 CI 上两台机器并行（ci.yml 的 e2e-smoke 矩阵，各有自己的数据库）；本地不带 --project 时依次全跑。
 * 新增文件只写进其中一份，放较短的那份（各份耗时见 docs/ci.md §3）。不用 --shard：它按条数切，慢机器上第一份 6.2–6.5 分钟、
 * 第二份约 5 分钟，用例增减时文件还会换边。两份与矩阵一致、文件不重复由 scripts/check-nightly.mjs 核对。
 * 直接写成数组，不用函数拼：scripts/check-test-files.mjs 只读得懂字面写法。
 */
const PARTS = [
  {
    name: 'smoke-1',
    testMatch: [
      // 年度报告入口点击与示例展开：需要本配置按生产值输出的 Plausible 与 pvuv 头部
      'annual-entry-events.spec.ts',
      // 两站各语言首页与主工具页水合无报错：正式域名代理到本地，头部统计配置按生产值输出（hydration.spec.ts）
      'hydration.spec.ts',
      // 旧 HTML 跨年、跨月（浏览器时钟改到下一年元旦与 3 月 1 日）后水合与控制台无报错
      'hydration-clock.spec.ts',
      // 预渲染页带统计、广告、未知参数与分享参数打开时水合无报错（事项 277，page-search.ts）
      'hydration-query.spec.ts',
      // 结果页订阅卡三语提交与成功态：改共享的人机验证组件会影响它（约 15 秒）
      'reading-optin.spec.ts',
      // 从 ChatGPT 进东方站，出结果后问询能提交入库、之后不再出现；其余在夜间的 ai-prompt.spec.ts
      'ai-prompt-smoke.spec.ts',
    ],
  },
  {
    name: 'smoke-2',
    testMatch: [
      // 语言偏好（东方站应用区语言回退、页头语言菜单）只依赖本地服务
      'i18n-preference.spec.ts',
      // 注册、登录与购买；同名的 production/smoke.spec.ts 也由它匹配到，只访问本地服务
      'smoke.spec.ts',
      // 外部 unlock 链接不自动扣费的关键断言拆成轻量用例（不经注册）
      'smoke-reading-unlock.spec.ts',
      // 点解锁去登录 / 付款再回来最关键的四条：返回键重载、回来后解锁区进视口、键盘遮挡、换号不露出资料（事项 391）；
      // 其余由 playwright.unlock-return.config.ts 在夜间运行
      'unlock-return.spec.ts',
      // split-site-accounts 4.1：两站账户隔离的双 Host 流程
      'split-site-accounts.spec.ts',
      // 主题刷新保留与手机导航面板关闭（就绪前后各一遍）
      'smoke-theme-nav.spec.ts',
      // 带令牌的地址不进第三方统计、不作为来源的两条；其余由 playwright.token-address.config.ts 在夜间运行
      'token-address-smoke.spec.ts',
      // 线上只读用例的统计出口：离页上报只记录、不发出（只用本机服务端，约 2 秒）
      'stats-outlet.spec.ts',
    ],
  },
]

export default defineConfig({
  ...base,
  projects: PARTS,
  testIgnore: '**/staging/**',
  // 先写夹具，再预热开发服务器：否则两份各自的第一条用例要承担冷启动
  globalSetup: ['./e2e/smoke-setup.ts', './e2e/smoke-warmup.ts'],
  // 停用冒烟套餐，免得它留在本地 worktree 库里出现在定价页（CI 的 xuanxue_ci_e2e 为一次性库）
  globalTeardown: './e2e/smoke-teardown.ts',
  timeout: 60_000,
  // 本地一次跑完两份的总时限；CI 每份的上限由 ci.yml 命令里的 --global-timeout 给出（docs/ci.md §3）
  globalTimeout: 900_000,
  reporter: [['list'], ['html', { open: 'never' }]],
  // trace 默认关；smoke-theme-nav.spec 失败时保留（只含公开页）
  use: {
    ...devices['Desktop Chrome'],
    ...base.use,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    serviceWorkers: 'block',
  },
  webServer: {
    ...(Array.isArray(base.webServer) ? base.webServer[0] : base.webServer),
    command: logTo('pnpm exec vite dev --config e2e/smoke.vite.ts', serverLogPath('e2e-smoke')),
    env: {
      ...(Array.isArray(base.webServer) ? base.webServer[0]?.env : base.webServer?.env),
      WRANGLER_SEND_METRICS: 'false',
      // 与 production 一致：不开启组件预览页，smoke.spec 断言 /dev/ui 返回 404
      UI_PREVIEW: 'false',
      // 与 production 一致的统计多站映射（wrangler.jsonc env.production）：只在正式域名输出头部配置，
      // localhost 未登记、不加载统计；hydration.spec.ts 经正式域名代理时与生产的头部脚本顺序相同
      PLAUSIBLE_HOST: 'https://stats.ganjiday.com',
      PLAUSIBLE_SITES: 'ganjiday.com=ganjiday.com,arcanumber.com=arcanumber.com',
      PVUV_SITES: 'arcanumber.com=9WXDSwET,ganjiday.com=jphDLWjj',
    },
    reuseExistingServer: false,
  },
})
