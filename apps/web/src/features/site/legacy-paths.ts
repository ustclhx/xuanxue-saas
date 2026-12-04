import type { SiteId } from '@xuanxue/config'
import { ZH_PAGE_PATHS } from './legacy-zh-pages.gen.ts'

/**
 * 站外引用到的错误地址 301 到对应页面（AI 推荐、搜索引擎抓到的旧写法）。只收「有明确对应页」的写法；
 * 没有对应页的保持 404（登记在 legacy-paths.test.ts 的有意 404 清单）。保留查询参数。
 * legacy-paths.test.ts 核对：每个目标都是本站真实的公开页，来源不是真实页面。
 *
 * 1. 简繁混写：繁中前缀下用了简体写法的路径段（`/zh-hant/八字/大运`），或简中前缀下用了繁体写法
 *    （`/zh-hans/紫微斗數排盤`），逐段换成该语言的写法；只在改写后是真实页面（legacy-zh-pages.gen.ts）时跳转。对应表取自两种语言页面的 hreflang 配对（2026-12-03 线上站点地图）。
 * 2. 罗马字或英文写法的工具与栏目地址（`/ko/manseryeok`、`/zh-hant/tarot`）：整条地址对应。
 */

/** 简体写法 → 繁中页面的写法（同一页面两种语言的路径段） */
const HANS_TO_HANT: Readonly<Record<string, string>> = {
  '2027生肖运势': '2027生肖運勢',
  亲子: '親子',
  八字合盘: '八字合盤',
  八字排盘: '八字排盤',
  凯尔特十字: '凱爾特十字',
  合伙: '合夥',
  命盘查询: '命盤查詢',
  塔罗: '塔羅',
  大运: '大運',
  属兔: '屬兔',
  属牛: '屬牛',
  属狗: '屬狗',
  属猪: '屬豬',
  属猴: '屬猴',
  属羊: '屬羊',
  属虎: '屬虎',
  属蛇: '屬蛇',
  属马: '屬馬',
  属鸡: '屬雞',
  属鼠: '屬鼠',
  属龙: '屬龍',
  恋人: '戀人',
  每日一张: '每日一張',
  每日运势: '每日運勢',
  牌义: '牌義',
  紫微斗数排盘: '紫微斗數排盤',
  身强身弱: '身強身弱',
  黄历: '農民曆',
}

const HANT_TO_HANS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(HANS_TO_HANT).map(([hans, hant]) => [hant, hans]),
)

/** 各语言前缀下的段对应：前缀 → 错误写法 → 正确写法 */
const SCRIPT_SEGMENTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'zh-hant': HANS_TO_HANT,
  'zh-hans': HANT_TO_HANS,
}

/** 整条地址的对应（解码后的路径，含语言前缀） */
const EXACT: Readonly<Record<SiteId, Readonly<Record<string, string>>>> = {
  east: {
    '/en.html': '/',
    '/ko/manseryeok': '/ko/만세력',
    '/ko/saju-gunghap': '/ko/사주궁합',
    '/ko/tarot': '/ko/타로',
    '/ko/tojeong-bigyeol': '/ko/토정비결',
    '/ja/shichusuimei': '/ja/四柱推命',
    '/ja/tarot': '/ja/タロット',
    '/zh-hant/bazi': '/zh-hant/八字排盤',
    '/zh-hant/ziwei': '/zh-hant/紫微斗數排盤',
    '/zh-hant/tarot': '/zh-hant/塔羅',
    '/zh-hans/bazi': '/zh-hans/八字排盘',
    '/zh-hans/ziwei': '/zh-hans/紫微斗数排盘',
    '/zh-hans/tarot': '/zh-hans/塔罗',
  },
  // 西方站的原始 .html 地址按项目闸门规则交给动态流程返回 404（project-gate.test.ts）
  west: {},
}

/** 错误地址应跳到的路径（解码后），没有对应时返回 null */
export function legacyPath(site: SiteId, pathname: string): string | null {
  let path: string
  try {
    path = decodeURI(pathname)
  } catch {
    return null
  }
  const exact = EXACT[site][path]
  if (exact) return exact
  if (site !== 'east') return null
  const [, prefix = '', ...rest] = path.split('/')
  const segments = SCRIPT_SEGMENTS[prefix]
  if (!segments || rest.length === 0) return null
  const fixed = rest.map((segment) => segments[segment] ?? segment)
  if (fixed.every((segment, index) => segment === rest[index])) return null
  // 只跳到确实存在的页面；改写后没有对应页面的保持原样 404，不先跳一次再 404
  const target = `/${prefix}/${fixed.join('/')}`
  return ZH_PAGE_PATHS.has(target) ? target : null
}

/** 供检查使用：整条地址对应表 */
export const LEGACY_EXACT_PATHS = EXACT
