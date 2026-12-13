import { defineTemplateConfig } from '@xuanxue/config'

/**
 * 模板配置：功能开关与产品形态，改代码、重新部署才生效（docs/02-project-structure.md §3）。
 * 省略的项取 `@xuanxue/config` 中的默认值；密钥与可在后台修改的运行时设置不放在这里。
 * apps/web 经 `apps/web/src/server/template-config.ts` 读取。
 */
export default defineTemplateConfig({
  app: {
    // 未区分站点的场景（如认证库内部、无语言的邮件）使用西方站品牌与联系邮箱
    name: 'Arcanumber',
    url: 'https://arcanumber.com',
    supportEmail: 'support@arcanumber.com',
  },
  // 分享卡片默认有效天数（模板 0.4.0）；null 表示永不过期
  shareCards: { defaultTtlDays: 90 },
  // untranslated（模板 0.8.0，ML-04）：缺少译文的博客、法律页等在该语言下 404，不进站点地图与 hreflang；
  // 新语言的整体上线仍由 features/i18n/rollout.ts 的发布状态控制。
  // rememberHomeLocale（ML-09）：使用者 2026-11-20 决定暂缓，保持关闭。
  i18n: {
    enabled: true,
    locales: ['en', 'zh-Hant', 'zh-Hans', 'ko', 'es', 'ja'],
    defaultLocale: 'en',
    untranslated: 'hide',
    rememberHomeLocale: false,
  },
  // 站点注册表：同一个 Worker 按 Host 区分东方站与西方站，每种语言只属于一个站点。
  // 第一个 host 为规范域名；www 由 Cloudflare 重定向规则跳到裸域（决策 D2，docs/v1-decisions.md）。
  // 两站品牌分开，搜索引擎不把两站视为同一实体（launch-v1-production design）。
  sites: {
    // 东方站没有无前缀的默认语言，根路径为语言入口页；后续加入 ja
    east: {
      name: 'Ganjiday',
      hosts: ['ganjiday.com'],
      // en：东方站根路径英文页面（openspec add-locales-eu-ja 5b；无前缀，与西方站 en 各自一套页面），
      // 追加在末尾：locales[0]（繁中）仍是语言无从判断时的回退语言与 404 的导航语言；发布状态见 features/i18n/rollout.ts
      locales: ['zh-Hant', 'zh-Hans', 'ko', 'ja', 'en'],
      defaultLocale: null,
      brand: {
        name: 'Ganjiday',
        names: { 'zh-Hant': '干支日', 'zh-Hans': '干支日', ko: '간지데이', ja: '干支日' },
      },
      // Cloudflare Email Routing 转发到运营者邮箱（D6：不公开个人邮箱与地址）
      supportEmail: 'support@ganjiday.com',
      // Cloudflare Web Analytics 手动片段的公开 site token（无 Cookie，仅公开页面加载）
      analyticsToken: '21bda25feef743088c8ca9fb63b76a36',
    },
    // 后续加入 fr / de / nl / it，各语言统一使用 Arcanumber
    west: {
      name: 'Arcanumber',
      hosts: ['arcanumber.com'],
      locales: ['en', 'es'],
      defaultLocale: 'en',
      brand: { name: 'Arcanumber' },
      analyticsToken: 'aa32b146781b4880aa9686d85c3a8f66',
    },
  },
  tenancy: {
    multiTenant: false, // false = 仅个人空间；true = 允许团队 workspace
    maxWorkspacesPerUser: 5,
  },
  auth: {
    emailPassword: true,
    requireEmailVerification: false, // 邮箱密码注册是否必须先验证邮箱才能登录；默认否，领取注册赠送积分时才要求验证
    emailOtp: true, // 邮箱验证码登录（emailOTP 插件）
    magicLink: false, // 魔法链接登录（magicLink 插件）
    oauth: ['google'],
    twoFactor: false,
    turnstile: true,
    sessionDays: 30, // 登录保持天数：期间内访问过就自动续期；登录页同期标出上次使用的登录方式
  },
  billing: {
    enabled: true, // 计费依赖积分；关闭计费时同时关闭 AI
    // 写入 Stripe 结账元数据，并用来忽略同账户下别的项目的付款通知。同一 Stripe 账户下各项目使用不同标识，上线后保持固定；按项目不按站点
    appId: 'xuanxue',
    // 订阅付款卡账单上的站名只作单站默认；两站共用一个 Stripe 账户，积分包按站点品牌名生成后缀
    // （features/billing/checkout-presentation.ts），这里保持 null
    statementSuffix: null,
    // 结账页展示顺序；Stripe 未配置密钥时显示为不可用。
    // PayPal 自 2026-12-07 关闭（主人决定）。接入代码保留，重新启用时把 'paypal' 加回本列表，
    // 并确认 web 与 jobs 同时具备 Stripe 与 PayPal 密钥（见 docs/05-billing.md）。
    providers: ['stripe'],
    currency: 'usd',
    // 2026-11-18「版本 B」：新用户首次登录共送 20 积分 = 注册赠送 15（邮箱验证后，每个规范化邮箱一次，两站共享）
    // + 当天每日领取 5（运行时设置 credits.dailyAmount）。只发给决策日之后注册的账户，见 features/billing/signup-eligibility.ts。
    signupBonusCredits: 15,
    pastDueGraceDays: 7, // past_due 期间保留权益的天数
    subscriptionCreditGraceHours: 24, // 订阅积分批次在周期末之后的额外有效期
    overage: {
      // 实际消耗超出预扣时平台承担的上限，超出部分从余额补扣 / 记欠费
      maxRatio: 0.2, // 单次最多承担预扣额的 20%
      maxCredits: 50, // 单次最多承担 50 积分
      dailyBudgetPerWorkspace: 200, // 每个空间每天最多承担 200 积分
    },
    refundWindowDays: 30, // 可申请退款的付款时间范围；退款需人工审核，默认不主动退
  },
  // 每日登录赠送：额度、天数上限、有效期与验证邮箱要求用运行时设置默认值 10/10/7 天/要求验证
  // （enable-subscriptions-daily-credits D6）；同一邮箱的两站账户共享每日与每月额度
  credits: { enabled: true, dailyEnabled: true },
  // 后台时间显示的时区（IANA 名称）：列表、详情与导出按它显示；每日汇总仍按 UTC 日切分。运营在北京时间。
  // testEmailDomains 留空：本站注册不强制验证邮箱（auth.requireEmailVerification: false），
  // 填自家域名会让外人冒填的地址被自动标成测试账号而漏出统计；自己人账号逐个手动标。
  // 示例邮箱（example.com 等）由模板内置规则自动标，不受此项影响。
  admin: { timeZone: 'Asia/Shanghai', testEmailDomains: [] },
  marketing: {
    enabled: true,
    // 预渲染营销页的首屏关键路径（模板 0.5.4，docs/02-project-structure.md §3）：
    // after-paint 首帧后再加载水合脚本；used 只内联本页用到的样式。
    // homeScriptGzipBudget：模板 0.5.6 起首页水合闭包不含 zod（路由 validateSearch 改用 features/routing/search.ts，
    // 客户端构建摇掉未引用的 schema），设置后含 zod 即构建失败，并取代 check-home-bundle.mjs 的各首页预算。
    // 取值 = 2026-11-16 本地 `pnpm --filter @xuanxue/web build` 实测四个首页静态闭包 gzip 335403 B（水合闭包相同）× 1.05，向上取整；
    // 写普通字面量（template-sync 静态解析不支持数字分隔符）
    // 2026-12-03 由 352174 上调到 353500：模板 0.12.0 触屏规则等共享控件改动进入首页闭包，CI 实测 352715 B（同步前 352039 B）。
    // 2026-12-03 pvuv 改用模板实现（replace-pvuv-with-template D7）后合并时的最终构建实测 352899 B（替换前 352731 B，+168 B，
    // 余量 601 B；自有实现早已按需分包，没有减少）。实测 × 1.003 向上取整到百位为 354000，比现值宽，
    // 所以预算不放宽、保持 353500；之后只许收紧。
    // 2026-12-03 经 saas总管 批准上调到 354000，覆盖本次同步模板 0.14 和随后的解锁登录流失两件；之后首页再超一律先腾空间。
    // 模板 0.14 给首页闭包带来：/app/$slug 标签页标题改走文案（app_document_title 六种语言）、后台用户 / 空间详情与 MCP 确认页
    // 不存在时 404、结账返回与临时对话路由的顶部条声明；本地构建每页 +173 B（351608 → 351781），CI 实测 353567 B。
    // 试过删掉项目用不到的两处顶部条声明，分包随之变化反而 +85 B，未采用。
    // 2026-12-07 由 354000 收紧到 272800：空间首页路由 loader 所在的 features/daily/mount.tsx 曾静态再导出今日面板组件，
    // 面板连同下拉框、动画库、八字标签进了全站入口包；改为路由直接从 today-panel.tsx 导入组件后，
    // CI 实测 353.7K → 271961 B（本地 352055 → 270063 B）。实测 × 1.003 向上取整到百位；之后只许收紧。
    // 2026-12-07 同步模板 0.15.0 时由 272800 收紧到 264200：登录、注册、账号与后台路由的标题只取一条文案，
    // 不再把整页文案带进全站入口包，CI 实测 263334 B（× 1.003 向上取整到百位）。
    performance: {
      hydration: 'after-paint',
      criticalCss: 'used',
      homeScriptGzipBudget: 264200,
    },
  },
  // 站内链接规范（docs/seo-internal-linking.md）：未配置 seo.linking 时构建后链接图检查为 report（只报告）；
  // 报告中的孤岛、死链与指向不可索引页清零后再设 seo: { linking: { mode: 'enforce' } }
  // sites（模板 0.7.4，规范 §7）：按站点分组语言，与上方 sites 注册表一致。东方站语言显示英文条目时原语言在西方站，
  // 按普通页面处理（canonical 不跨站、留在东方站站点地图）；东方站英文入口页 `/en` 的语言归西方站，不在东方站分组里。
  // previewHost：链接图检查以该主机名作 Host 访问 preview，两站各自成图（本地 `<站点 id>.localhost`，features/site/site.ts）
  seo: {
    linking: {
      // hosts / defaultLocale（模板 0.8.1）：生产主机名与站点的无前缀语言，与上方 sites 注册表一致。两站根路径都是英文，
      // defaultLocale 均为 'en'（等于 i18n.defaultLocale，避开 0.8.1「已知问题」）；链接图检查据此在两站各查 `/en` → `/` 的 301。
      // 请求时的前缀 301 仍由站点守卫（features/site/gate.ts）负责，项目不用模板 request.server.ts 的 requestLocaleRouting。
      sites: [
        {
          locales: ['en', 'es'],
          previewHost: 'west.localhost',
          hosts: ['arcanumber.com'],
          defaultLocale: 'en',
        },
        // en 追加在东方站分组末尾（5b 东方站根路径英文）：两站各自成图，en 页面按 Host 归属
        {
          locales: ['zh-Hant', 'zh-Hans', 'ko', 'ja', 'en'],
          previewHost: 'east.localhost',
          hosts: ['ganjiday.com'],
          defaultLocale: 'en',
        },
      ],
      // x-default 偏好（模板 0.8.1，只供链接图检查 hreflang-x-default 核对指向）：英文版本存在时指向英文，否则按语言顺序取
      // 第一个存在的版本，与 features/seo/metadata.ts alternateLinks 的输出规则一致（两站语言的相对顺序与 i18n.locales 相同）
      xDefaultLocales: ['en'],
      // 项目自有语言提示（features/i18n/locale-prompt.tsx）的属性，language-prompt-ssr 据此确认它不进入服务端 HTML
      promptMarkers: ['data-locale-prompt'],
      // 钱页（openspec seo-fix-tdk-links design 决策 6）：arcanumber GSC 近 90 天曝光前 18 页，站内入链须 ≥3；
      // 地址不带语言前缀，东方站只有首页命中
      moneyPages: [
        '/',
        '/destiny-number',
        '/name-numerology',
        '/numerology-calculator',
        '/life-path-number/11',
        '/tarot/cards/the-sun',
        '/tarot/cards/the-magician',
        '/tarot/cards/death',
        '/tarot/cards/judgement',
        '/tarot/cards/the-hermit',
        '/tarot/cards/the-world',
        '/tarot/cards/eight-of-pentacles',
        '/tarot/cards/strength',
        '/tarot/cards/the-devil',
        '/tarot/cards/knight-of-pentacles',
        '/tarot/cards/the-moon',
        '/tarot/cards/five-of-swords',
        '/tarot/cards/the-high-priestess',
        // content-growth-v2-tools 第 23 组：出生星盘（design 决策 15 钱页）
        '/birth-chart',
      ],
      // 分类页脚（openspec annual-report-2027 决策 6）：两栏工具加一栏站点与法律，连同设置行的语言链接每站约 20 个
      thresholds: { footerLinksMax: 25 },
    },
  },
  // 界面主题：preset 'neutral' | 'blue' | 'violet' | 'green'；shape 'sharp' | 'rounded' | 'pill'；
  // density 'default'（36px 控件）| 'compact'（28px）。品牌色写在 apps/web/src/styles/brand.css
  // appLayout：App 区布局，'sidebar' 工作台侧边栏 | 'topbar' 原有顶部布局
  ui: { preset: 'neutral', shape: 'rounded', density: 'default', appLayout: 'topbar' },
  ai: {
    text: {
      enabled: true,
      thinking: { default: 'off', userToggle: false },
      reasoning: { display: false },
      failedReplyRefund: 'no-visible-output',
      // 回复后的推荐追问（adopt-subject-chat-readings design 决策 4）：平台承担、沿用回复所用模型
      followUps: { enabled: true, count: 3, charge: false, modelKey: null },
    },
    image: false,
    video: false,
    // 新建模型时的默认计费方式，后台可逐个模型修改：'per_call' 按次 | 'token' 按 token | 'per_unit' 按张/秒
    defaultPricingMode: { text: 'token', image: 'per_call', video: 'per_call' },
  },
  // 构建期插件（模板 0.9.0，docs/plugins.md）：只启用管理员 MCP。
  // 不启用 agents（使用者 2026-11-25 决定，首次部署前移除，见升级说明 0.9.0 动作 5）；
  // 不启用 media（ai.image / ai.video 关闭）。
  plugins: {
    'admin-mcp': {},
  },
  features: {
    analytics: 'plausible',
    publicApi: false,
    blog: true,
    docs: false,
    waitlist: false,
    newsletter: true,
    guides: false,
  },
  // pvuvSites 与 wrangler production 的 PVUV_SITES 相同：Cloudflare 运行时不读它，写上让 growth:provision 两处核对一致
  analytics: {
    plausibleDomain: '',
    plausibleHost: '',
    plausibleSites: '',
    pvuvSites: 'arcanumber.com=9WXDSwET,ganjiday.com=jphDLWjj',
  },
})
