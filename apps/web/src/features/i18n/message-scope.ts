/**
 * 文案范围：哪些「语言 × 功能文件（× 键）」按设计不翻译、运行时回退到英文。
 * 构建（scripts/vite-shared.ts：严格语言缺键时放行）与文案键一致检查（scripts/message-keys.test.ts）共用这一份。
 * 不在范围规则里的缺键都算真缺翻译：要么补译文，要么（仅限已有的）记在 i18n/message-keys.debt.json，欠账只许减少。
 *
 * 只被构建脚本与测试引用，不进客户端包。某语言开放这些工具或页面时，从这里删掉对应规则并补齐译文。
 */
import type { MissingMessage } from '../../../scripts/i18n-project.ts'

interface MessageScopeRule {
  /** 适用的语言；'*' 为除英文外的全部语言（含以后新增的），可用 except 排除 */
  readonly locales: readonly string[] | '*'
  readonly except?: readonly string[]
  /** 功能文件名（messages/<语言>/<功能>.json，不含扩展名） */
  readonly feature: RegExp
  /** 只排除这些键；省略时整个功能文件都在范围外 */
  readonly keys?: RegExp
  readonly reason: string
}

export const MESSAGE_SCOPE_RULES: readonly MessageScopeRule[] = [
  {
    locales: '*',
    feature: /^ui-preview(-|$)/,
    reason: '组件预览页只在开发环境开放（routes/dev/ui.tsx 在生产返回 404）',
  },
  {
    locales: '*',
    except: ['zh-Hans'],
    feature: /^admin(-|$)/,
    reason:
      '后台按设计回退英文（add-locales-eu-ja design「后台回退」）；管理员使用简中，简中后台文案必须完整',
  },
  {
    locales: ['ko', 'zh-Hans', 'zh-Hant'],
    feature: /^marketing-blocks$/,
    keys: /^(marketing_ai_entry|marketing_products_|marketing_stats_|marketing_steps_|ui_preview_marketing_)/,
    reason:
      '营销区块中未启用的统计、步骤、产品矩阵、悬浮 AI 入口（features/marketing/site.ts）与预览文本',
  },
  {
    locales: ['ja'],
    feature: /^(numerology(-.*)?|chart-numerology|zodiac|yearly|zodiac-pair)$/,
    reason: '东方站日语没有西方数字命理，也未开放生肖、年度生肖与生肖配对页',
  },
  {
    locales: ['es'],
    feature: /^(bazi|chart-bazi|chart-ziwei|compat|zodiac|yearly|zodiac-pair)$/,
    reason: '西方站没有八字、紫微、八字合盘、生肖、年度生肖与生肖配对',
  },
  {
    locales: ['ko', 'zh-Hans', 'zh-Hant'],
    feature: /^numerology-guides$/,
    reason: '数字命理指南只在西方站',
  },
  {
    locales: ['zh-Hant'],
    feature: /^(zodiac|zodiac-pair)$/,
    reason: '生肖与生肖配对页只开放简中、韩语与东方站英文',
  },
  {
    locales: ['ko'],
    feature: /^bazi$/,
    keys: /^bazi_(ziwei_.*|weight_.*|block_weight|desc_weight|link_(mingpan|weight|ziwei))$/,
    reason: '韩语万年历是另一套页面，没有紫微、称骨与命盘链接',
  },
]

const BASE_LOCALE = 'en'

function ruleLocales(rule: MessageScopeRule, locale: string): boolean {
  if (locale === BASE_LOCALE) return false
  if (rule.except?.includes(locale)) return false
  return rule.locales === '*' || rule.locales.includes(locale)
}

/** 这条缺失是否按设计回退英文（不算缺翻译） */
export function isMessageOutOfScope({ locale, feature, key }: MissingMessage): boolean {
  return MESSAGE_SCOPE_RULES.some(
    (rule) =>
      ruleLocales(rule, locale) &&
      rule.feature.test(feature) &&
      (!rule.keys || rule.keys.test(key)),
  )
}
