/**
 * 文案范围：哪些「语言 × 功能文件（× 键）」按设计不翻译、运行时回退到英文。
 * 构建（scripts/vite-shared.ts：严格语言缺键时放行）与文案键一致检查（scripts/message-keys.test.ts）共用这一份。
 *
 * - 组件预览：明文规则（按设计回退，见下方 DESIGN_FALLBACKS）。后台文案在 messages-admin，不在这里检查。
 * - 工具与内容页：按实际开放的来源计算（东方站排盘路由 EASTERN_PAGES、数字命理语言、生肖 / 年度生肖 / 生肖配对的
 *   发布路径、营销悬浮入口开关）。某语言开放了某工具，该工具的文件与键立即要求该语言齐全，检查随之报出缺键。
 *
 * 只被构建脚本与测试引用，不进客户端包。
 */
import type { MissingMessage } from '../../../scripts/i18n-project.ts'
import { templateConfig } from '../../server/template-config.ts'
import { YEARLY_LOCALES } from '../east-content/yearly/paths.ts'
import { ZODIAC_HUB_PATHS } from '../east-content/zodiac/paths.ts'
import { ZODIAC_PAIR_PUBLISHED } from '../east-content/zodiac-pair/paths.ts'
import { EASTERN_PAGES, type EasternPageId } from '../tools/bazi/eastern-routes.ts'
import { NUMEROLOGY_LOCALES } from '../tools/numerology/routes.ts'

const BASE_LOCALE = 'en'

interface DesignFallback {
  /** 适用的语言；'*' 为除英文外的全部语言（含以后新增的），可用 except 排除 */
  readonly locales: '*'
  readonly except?: readonly string[]
  readonly feature: RegExp
  readonly keys?: RegExp
  readonly reason: string
}

/** 按设计回退英文的明文规则 */
const DESIGN_FALLBACKS: readonly DesignFallback[] = [
  {
    locales: '*',
    feature: /^ui-preview(-|$)/,
    reason: '组件预览页只在开发环境开放（routes/dev/ui.tsx 在生产返回 404）',
  },
  {
    locales: '*',
    feature: /^marketing-blocks$/,
    keys: /^(marketing_(products|stats|steps)_|ui_preview_marketing_)/,
    reason:
      '统计、步骤、产品矩阵区块只在组件预览里渲染（features/ui-preview/section-marketing.tsx），项目首页不用',
  },
]

/** 东方站八字工具页：韩语用만세력页面（routes/$slug.tsx），其余语言用 BaziHome，只有 BaziHome 有称骨与这几条链接 */
const BAZI_HOME_ONLY_KEYS =
  /^bazi_(weight_.*|block_weight|desc_weight|link_(mingpan|weight|ziwei))$/

function easternLocales(id: EasternPageId): ReadonlySet<string> {
  return new Set(EASTERN_PAGES.filter((page) => page.id === id).map((page) => page.locale))
}

interface ToolScope {
  readonly tool: string
  /** 开放这部分页面的语言（从实际路由 / 发布配置计算） */
  readonly open: () => ReadonlySet<string>
  readonly feature: RegExp
  readonly keys?: RegExp
}

/**
 * 工具与内容页的文案归属：先匹配到的规则决定一条键属于哪部分页面（键级规则写在文件级规则前面）。
 * 文案开放的语言不在 open() 里时，这部分缺键按设计回退英文。
 */
const TOOL_SCOPES: readonly ToolScope[] = [
  // 命盘查询只用在有命盘页的语言，韩式柱序与两条链接只属于万年历页面。
  {
    tool: 'mingpan',
    open: () => easternLocales('mingpan'),
    feature: /^bazi$/,
    keys: /^bazi_mingpan_/,
  },
  {
    tool: 'manseryeok',
    open: () => new Set(['ko']),
    feature: /^bazi$/,
    keys: /^bazi_(pillars_order_note|link_(gunghap|shensha))$/,
  },
  { tool: 'ziwei', open: () => easternLocales('ziwei'), feature: /^bazi$/, keys: /^bazi_ziwei_/ },
  { tool: 'ziwei', open: () => easternLocales('ziwei'), feature: /^chart-ziwei$/ },
  {
    tool: 'bazi-home',
    // 八字工具页用 BaziHome 的语言：开放八字工具、且不是韩语만세력（routes/$slug.tsx 的分发）
    open: () => new Set([...easternLocales('bazi')].filter((locale) => locale !== 'ko')),
    feature: /^bazi$/,
    keys: BAZI_HOME_ONLY_KEYS,
  },
  { tool: 'bazi', open: () => easternLocales('bazi'), feature: /^(bazi|chart-bazi)$/ },
  { tool: 'gunghap', open: () => easternLocales('gunghap'), feature: /^compat$/ },
  { tool: 'day-master', open: () => easternLocales('day-master'), feature: /^day-master$/ },
  {
    tool: 'numerology',
    open: () => new Set(NUMEROLOGY_LOCALES),
    feature: /^(numerology(-.*)?|chart-numerology)$/,
  },
  { tool: 'zodiac', open: () => new Set(Object.keys(ZODIAC_HUB_PATHS)), feature: /^zodiac$/ },
  { tool: 'zodiac-pair', open: () => new Set(ZODIAC_PAIR_PUBLISHED), feature: /^zodiac-pair$/ },
  { tool: 'yearly', open: () => new Set(YEARLY_LOCALES), feature: /^yearly$/ },
  // 首页年度色带（annual-report-2027 决策 5）：两站各写一套文案，只要求本站语言齐全；토정비결链接只有韩语首页有
  {
    tool: 'annual-band-tojeong',
    open: () => new Set(['ko']),
    feature: /^annual-band$/,
    keys: /^annual_band_east_link_tojeong$/,
  },
  {
    tool: 'annual-band-east',
    open: () => new Set(templateConfig.sites.east.locales),
    feature: /^annual-band$/,
    keys: /^annual_band_east_/,
  },
  {
    tool: 'annual-band-west',
    open: () => new Set(templateConfig.sites.west.locales),
    feature: /^annual-band$/,
    keys: /^annual_band_west_/,
  },
  {
    tool: 'ai-entry',
    // 营销页悬浮 AI 入口（features/marketing/site.ts）：模板配置关闭时各语言都不显示
    open: () =>
      templateConfig.marketing.enabled &&
      templateConfig.marketing.aiEntry.enabled &&
      templateConfig.ai.text.enabled
        ? new Set(['*'])
        : new Set(),
    feature: /^marketing-blocks$/,
    keys: /^marketing_ai_entry/,
  },
]

/** 这条缺失是否按设计回退英文（不算缺翻译） */
export function isMessageOutOfScope({ locale, feature, key }: MissingMessage): boolean {
  if (locale === BASE_LOCALE) return false
  const designed = DESIGN_FALLBACKS.some(
    (rule) =>
      !rule.except?.includes(locale) &&
      rule.feature.test(feature) &&
      (!rule.keys || rule.keys.test(key)),
  )
  if (designed) return true
  const scope = TOOL_SCOPES.find(
    (rule) => rule.feature.test(feature) && (!rule.keys || rule.keys.test(key)),
  )
  if (!scope) return false
  const open = scope.open()
  return !open.has('*') && !open.has(locale)
}
