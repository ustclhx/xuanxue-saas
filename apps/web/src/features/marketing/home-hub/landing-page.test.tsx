import { yearMonths } from '@xuanxue/bazi'
import type { SiteId } from '@xuanxue/config'
import { birthdayNumber, lifePath } from '@xuanxue/numerology'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { resolveAnnualMonths, resolveAnnualYearMark } from '../../../../scripts/annual-months.ts'
import { m } from '../../../paraglide/messages.js'
import { EastEnLanding, eastEnFeatured } from '../../east-en/landing.tsx'
import { EAST_EN_LINKS } from '../../east-en/links.tsx'
import { testLocale } from '../../i18n/test-locales.ts'
import { readingDefinition } from '../../readings/catalog.ts'
import { checkCompliance } from '../../readings/compliance.ts'
import { SiteContext } from '../../site/context.tsx'
import { BRANCH_HANGUL, BRANCH_HANZI, STEM_HANGUL, STEM_HANZI } from '../../tools/bazi/glyphs.ts'
import { SAMPLE_BIRTH_DATE } from '../../tools/charts/samples.ts'
import { directoryGroups, siteTools } from '../../tools/directory.ts'
import { badgeText } from '../../tools/hub/badge.ts'
import { TOOL_ROUTES } from '../../tools/registry.ts'
import { toolHref } from '../../tools/tool-href.ts'
import { TAROT_YEAR_PATHS } from '../../west-content/tarot-year/paths.ts'
import { AnnualBand } from './annual-band.tsx'
import { dailyEntryHref, FEATURED_SECONDARY_LIMIT, hubFeatured } from './data.ts'
import {
  ANNUAL_REPORT_LOCALES,
  type AnnualConfig,
  FEATURED,
  featuredNavTools,
  type SeasonWindow,
  selectFeatured,
  YEARLY_TOOL_ID,
} from './featured.ts'
import { yearMark } from './featured-data.ts'
import { LandingPage } from './landing-page.tsx'
import {
  HUB_SAMPLE_KIND,
  HUB_SAMPLE_PARAGRAPHS,
  HUB_SAMPLE_SECTIONS,
  hubSampleParagraphs,
  WEST_SAMPLE,
} from './sample.ts'
import { EastSampleChart } from './sample-chart-east.tsx'
import { WestSampleChart } from './sample-chart-west.tsx'
import { todayHeadline } from './today-strip.tsx'

const language = vi.hoisted(() => ({ locale: 'zh-Hant' }))
vi.mock('../../../paraglide/runtime.js', async (original) => ({
  ...(await original<typeof import('../../../paraglide/runtime.js')>()),
  getLocale: () => language.locale,
}))
vi.mock('../../growth/forms.tsx', () => ({ GrowthForm: () => null }))
const HOMES = [
  ['east', 'zh-Hant', `/zh-hant/${encodeURI('八字排盤')}`, '八字排盤'],
  ['east', 'zh-Hans', `/zh-hans/${encodeURI('八字排盘')}`, '八字排盘'],
  ['east', 'ko', `/ko/${encodeURI('만세력')}`, '만세력'],
  ['west', 'en', '/life-path-number', 'life path number'],
] as const

/** 季节窗口之前的固定日期：首页渲染与精选测试不随运行当天变化 */
const BEFORE_SEASON = '2026-11-30'
/** 两站都没有年度报告页时的精选：季节位照旧（年度色带另见「年度色带」一组） */
const NO_ANNUAL = { east: [], west: [] } as const
/** 季节窗口内的固定日期 */
const IN_SEASON = '2026-12-10'
/** 构建时由 vite.config.ts 注入的排盘数据（年干支、立春日期、十二个月）：测试里按同样的函数算出后放到全局 */
function stubBuildData(buildDate: string | null) {
  vi.stubGlobal('__ANNUAL_MONTHS__', buildDate ? resolveAnnualMonths(buildDate) : undefined)
  vi.stubGlobal('__ANNUAL_YEAR_MARK__', buildDate ? resolveAnnualYearMark(buildDate) : undefined)
}
stubBuildData(IN_SEASON)

function render(site: SiteId, locale: string, props: Parameters<typeof LandingPage>[0] = {}) {
  language.locale = locale
  return renderToStaticMarkup(
    <SiteContext value={site}>
      <LandingPage
        sampleChart={site === 'east' ? <EastSampleChart /> : <WestSampleChart />}
        featured={hubFeatured(site, locale, TOOL_ROUTES, BEFORE_SEASON)}
        {...props}
      />
    </SiteContext>,
  )
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
/** 按块级元素分段的纯文字，供合规检查按段落判断 */
const blocks = (html: string) =>
  html.replace(/<\/(?:p|li|h[1-6]|summary|dt|dd|div|section)>/g, '\n\n').replace(/<[^>]+>/g, ' ')
const block = (html: string, name: string) =>
  html.match(new RegExp(`<section[^>]*data-landing-block="${name}"[\\s\\S]*?</section>`))?.[0] ?? ''
const order = (html: string) =>
  [...html.matchAll(/data-landing-block="(\w+)"/g)].map((match) => match[1])

const ids = (featured: ReturnType<typeof hubFeatured>) => ({
  main: featured.main?.id,
  season: featured.season && [
    featured.season.kind,
    featured.season.primary.id,
    ...featured.season.secondary.map((link) => link.id),
  ],
  secondary: featured.secondary.map((tool) => tool.id),
})

describe('落地页数据', () => {
  it.each([
    [
      'east',
      'zh-Hant',
      'bazi',
      ['saju-gunghap', 'ziwei', 'tarot-three-card', 'almanac'],
      'daily',
      '八合紫牌農',
    ],
    [
      'east',
      'zh-Hans',
      'bazi',
      ['saju-gunghap', 'ziwei', 'zodiac-pair', 'tarot-three-card'],
      'daily',
      '八合紫生牌',
    ],
    [
      'east',
      'ko',
      'bazi',
      ['saju-gunghap', 'zodiac-pair', 'tarot-three-card', 'tojeong'],
      'daily',
      '사합띠타토',
    ],
    ['east', 'ja', 'bazi', ['saju-gunghap', 'ziwei', 'tarot-three-card'], null, '四合紫22'],
    [
      'east',
      'en',
      'bazi',
      ['saju-gunghap', 'zodiac-pair', 'ziwei', 'tarot-three-card'],
      null,
      '八合配紫22',
    ],
    [
      'west',
      'en',
      'tarot-three-card',
      ['birth-chart', 'moon-phase-today', 'western-zodiac-compatibility', 'life-path'],
      'daily-numerology',
      // 星座符号带 U+FE0E，按文字样式显示（不画成彩色表情）
      '22☉☾♌\uFE0E1',
    ],
    [
      'west',
      'es',
      'tarot-three-card',
      // 第 19.4 项 es「Fase lunar hoy」上线后按设计稿决策 5 的 es 副卡排在首位
      ['moon-phase-today', 'life-path', 'numerology-calculator', 'life-path-compatibility'],
      null,
      '22☾192',
    ],
  ] as const)(
    '%s %s：主卡 1 张、副卡不超过上限，季节窗口之前季节位为每日入口',
    (site, locale, main, secondary, daily, glyphs) => {
      language.locale = locale
      // 季节窗口之前：季节位为每日运势；没有每日页的语言不出季节位
      const featured = hubFeatured(site, locale, TOOL_ROUTES, BEFORE_SEASON)
      expect(featured.main?.id).toBe(main)
      expect(featured.secondary.map((tool) => tool.id)).toEqual(secondary)
      expect(featured.secondary.length).toBeLessThanOrEqual(FEATURED_SECONDARY_LIMIT[site])
      expect(featured.season?.kind ?? null).toBe(daily ? 'daily' : null)
      expect(featured.season?.primary.id ?? null).toBe(daily)
      const cards = [featured.main, ...featured.secondary]
      expect(cards.map((tool) => tool?.glyph).join('')).toBe(glyphs)
      for (const tool of cards) {
        expect(tool?.title).toBeTruthy()
        expect(tool?.summary).toBeTruthy()
        // 入口卡只标动作式免费标签：不写 AI、不标付费
        expect(tool?.label).toBeTruthy()
        expect(`${tool?.title}${tool?.summary}${tool?.label}${tool?.action}`).not.toMatch(
          /\bAI\b|付费|付費|유료|有料|paid|de pago/i,
        )
        // 站内地址：不跨站、不链接到其他域名
        expect(tool?.href).toMatch(/^\/(?!\/)/)
      }
      expect(featured.hub?.href).toBeTruthy()
    },
  )

  it.each([
    ['2026-11-30', 'daily'],
    ['2026-12-01', 'year'],
    ['2027-02-28', 'year'],
    ['2027-03-01', 'daily'],
  ] as const)('季节窗口边界 %s：季节位为 %s', (today, kind) => {
    language.locale = 'zh-Hans'
    const featured = hubFeatured('east', 'zh-Hans', TOOL_ROUTES, today, NO_ANNUAL)
    expect(featured.main?.id).toBe('bazi')
    expect(featured.season?.kind).toBe(kind)
    if (kind === 'year') {
      // 按钮指向个人流年工具，文字链接指向 2027 生肖枢纽；小标与装饰大字取窗口配置
      expect(ids(featured).season).toEqual(['year', 'yearly-tool', 'yearly-2027'])
      expect(featured.season).toMatchObject({ badge: '2027', mark: '丁未' })
      expect(featured.season?.primary.href).toBe(`/zh-hans/${encodeURI('2027流年')}`)
    } else {
      expect(ids(featured).season).toEqual(['daily', 'daily'])
      expect(featured.season).toMatchObject({ badge: null, mark: null })
    }
    // 季节位用到的工具不占副卡；副卡按配置顺序取前 4 个有页面的
    expect(ids(featured).secondary).toEqual([
      'saju-gunghap',
      'ziwei',
      'zodiac-pair',
      'tarot-three-card',
    ])
  })

  it('当前语言没有该工具时由下一个有页面的工具顺补，季节位的链接同样只取本语言的页面', () => {
    language.locale = 'ko'
    // 韩语没有紫微页：副卡按配置取 사주궁합、띠궁합（第 17 组）、타로，再顺补到띠；季节位按钮为토정비결，
    // 文字链接为신년 사주与 2027년 띠（与其他语言一样链接年度生肖枢纽）
    const season = hubFeatured('east', 'ko', TOOL_ROUTES, '2026-12-10', NO_ANNUAL)
    expect(ids(season)).toEqual({
      main: 'bazi',
      season: ['year', 'tojeong', 'yearly-tool', 'yearly-2027'],
      secondary: ['saju-gunghap', 'zodiac-pair', 'tarot-three-card', 'zodiac'],
    })
    // 季节之外토정비결回到副卡（design 决策 5「토정비결（季节外）」）
    expect(ids(hubFeatured('east', 'ko', TOOL_ROUTES, '2027-03-01'))).toEqual({
      main: 'bazi',
      season: ['daily', 'daily'],
      secondary: ['saju-gunghap', 'zodiac-pair', 'tarot-three-card', 'tojeong'],
    })
    // 繁中有个人流年与 2027 生肖枢纽（第 9 组）：季节位按钮与文字链接都取本语言的页面
    language.locale = 'zh-Hant'
    expect(
      ids(hubFeatured('east', 'zh-Hant', TOOL_ROUTES, '2026-12-10', NO_ANNUAL)).season,
    ).toEqual(['year', 'yearly-tool', 'yearly-2027'])
    // 日语有常青的个人流年页（annual-report-2027 决策 4），没有生肖年度页：季节位只链个人流年
    language.locale = 'ja'
    expect(ids(hubFeatured('east', 'ja', TOOL_ROUTES, '2026-12-10', NO_ANNUAL)).season).toEqual([
      'year',
      'yearly-tool',
    ])
    // 东方站英文：第 11 组补上 `/chinese-zodiac-2027`，季节位与简中相同（生肖枢纽加个人流年）
    language.locale = 'en'
    expect(ids(hubFeatured('east', 'en', TOOL_ROUTES, '2026-12-10', NO_ANNUAL)).season).toEqual([
      'year',
      'yearly-2027',
      'yearly-tool',
    ])
  })

  it('西方站：季节位为月相，副卡 4 张、Birth Chart 居首（B12）；不含东方工具，链接不跨站', () => {
    language.locale = 'en'
    const season = hubFeatured('west', 'en', TOOL_ROUTES, '2026-12-10', NO_ANNUAL)
    // HomeWestB.dc.html：Birth Chart Calculator、Zodiac Compatibility、Life Path、Numerology Calculator
    expect(ids(season)).toEqual({
      main: 'tarot-three-card',
      season: ['year', 'moon-phase-today', 'full-moon-calendar'],
      secondary: [
        'birth-chart',
        'western-zodiac-compatibility',
        'life-path',
        'numerology-calculator',
      ],
    })
    expect(season.secondary[0]).toMatchObject({
      title: 'Birth Chart Calculator',
      href: '/birth-chart',
      glyph: '☉',
      badge: 'New',
      label: 'Free chart',
    })
    const off = hubFeatured('west', 'en', TOOL_ROUTES, '2027-03-01')
    expect(ids(off)).toEqual({
      main: 'tarot-three-card',
      season: ['daily', 'daily-numerology'],
      secondary: ['birth-chart', 'moon-phase-today', 'western-zodiac-compatibility', 'life-path'],
    })
    const all = [off.main, ...off.secondary].map((tool) => tool?.id)
    expect(all).not.toEqual(
      expect.arrayContaining(['bazi', 'ziwei', 'mingpan', 'saju-gunghap', 'zodiac']),
    )
    expect(off.secondary.find((tool) => tool.id === 'life-path')).toMatchObject({
      title: 'Life Path Number',
      href: '/life-path-number',
    })
    expect(off.hub).toEqual({ href: '/tools', label: 'All tools' })
  })

  it('西方站页头下拉保持 5 项，Birth Chart 替换 Numerology Calculator（B13，NavWestB.dc.html）', () => {
    const nav = (site: SiteId, locale: string, today: string) =>
      featuredNavTools(selectFeatured(site, locale, TOOL_ROUTES, today)).map((tool) => tool.id)
    expect(nav('west', 'en', '2026-11-24')).toEqual([
      'tarot-three-card',
      'birth-chart',
      'moon-phase-today',
      'western-zodiac-compatibility',
      'life-path',
    ])
    // 季节窗口内：季节位只占一行（Moon Phase Today），文字链接 Full Moon Calendar 不进下拉
    expect(nav('west', 'en', '2026-12-10')).toEqual([
      'tarot-three-card',
      'moon-phase-today',
      'birth-chart',
      'western-zodiac-compatibility',
      'life-path',
    ])
    // es 没有出生星盘：季节窗口内季节位为 Fase lunar hoy（第 19.4 项），其后为副卡
    expect(nav('west', 'es', '2026-12-10')).toEqual([
      'tarot-three-card',
      'moon-phase-today',
      'life-path',
      'numerology-calculator',
      'life-path-compatibility',
    ])
    // 东方站季节位同样只占一行（Nav.dc.html「2027 流年」）
    expect(nav('east', 'zh-Hans', '2026-12-10').slice(0, 3)).toEqual([
      'bazi',
      'yearly-tool',
      'saju-gunghap',
    ])
  })

  it('全部工具枢纽页按 HubWestB 画板分组排序，es 只列已发布的工具', () => {
    const groups = (locale: string) =>
      Object.fromEntries(
        directoryGroups('west', locale, TOOL_ROUTES, '2026-11-24').map((group) => [
          group.group,
          group.tools.map((tool) => tool.id),
        ]),
      )
    const en = groups('en')
    expect(en.tarot).toEqual([
      'tarot-three-card',
      'tarot-daily',
      'tarot-yes-or-no',
      'tarot-celtic-cross',
      'tarot-love',
      'tarot-career',
      'tarot-full-moon',
      'tarot-year-card',
      'tarot-card-index',
    ])
    expect(en.numerology?.slice(0, 6)).toEqual([
      'life-path',
      'numerology-calculator',
      'personal-year',
      'yearly-forecast',
      'angel-numbers',
      'daily-numerology',
    ])
    expect(en.astrology?.slice(0, 3)).toEqual([
      'birth-chart',
      'rising-sign-calculator',
      'western-zodiac-signs',
    ])
    expect(en.compatibility).toEqual(['western-zodiac-compatibility', 'life-path-compatibility'])
    const es = groups('es')
    expect(es.numerology).toEqual(expect.arrayContaining(['personal-year', 'angel-numbers']))
    expect(Object.values(es).flat()).not.toEqual(
      expect.arrayContaining(['birth-chart', 'rising-sign-calculator', 'tarot-love']),
    )
  })

  it('小标到期后不渲染；未发布语言不显示入口与小标', () => {
    language.locale = 'ko'
    const badgeOf = (today: string, locale: string, id: string) =>
      [...siteTools('east', locale, TOOL_ROUTES, today).values()].find((tool) => tool.id === id)
    // 到期日当天仍显示，次日起不再显示
    expect(badgeText(badgeOf('2027-02-28', 'ko', 'tojeong')?.badge)).toBe('2027')
    expect(badgeOf('2027-03-01', 'ko', 'tojeong')?.badge).toBeUndefined()
    expect(badgeText(badgeOf('2027-02-28', 'ko', 'yearly-tool')?.badge)).toBe('2027')
    expect(badgeText(badgeOf('2027-03-01', 'ko', 'yearly-tool')?.badge)).toBeNull()
    // 首页卡片与枢纽页取同一份条目：副卡上的小标随构建日期消失
    const card = (today: string) =>
      hubFeatured('east', 'ko', TOOL_ROUTES, today).secondary.find((tool) => tool.id === 'tojeong')
    expect(card('2027-03-01')).toMatchObject({ badge: null })
    // 繁中没有登记토정비결与生肖配对：入口与小标都不存在；2027 生肖枢纽由第 9 组登记
    expect(badgeOf('2026-12-10', 'zh-Hant', 'tojeong')).toBeUndefined()
    expect(badgeText(badgeOf('2026-12-10', 'zh-Hant', 'yearly-2027')?.badge)).toBe('2027')
    const zhHant = directoryGroups('east', 'zh-Hant', TOOL_ROUTES, '2026-12-10').flatMap((group) =>
      group.tools.map((tool) => tool.id),
    )
    for (const id of ['tojeong', 'zodiac-pair']) expect(zhHant).not.toContain(id)
    expect(zhHant).toContain('yearly-2027')
  })

  it('每日运势入口只在登记了公开页时给出链接', () => {
    expect(dailyEntryHref('zh-Hant', {})).toBeNull()
    expect(dailyEntryHref('zh-Hant', { 'zh-Hant': '/每日運勢' })).toBe(
      `/zh-hant/${encodeURI('每日運勢')}`,
    )
    expect(dailyEntryHref('en', { en: '/daily-numerology' })).toBe('/daily-numerology')
  })

  it('样例段落与 catalog 同源；审定开关关闭时为空', () => {
    expect(hubSampleParagraphs(false)).toEqual({})
    const approved = hubSampleParagraphs(true)
    for (const [locale, kind] of Object.entries(HUB_SAMPLE_KIND)) {
      // ja 样例段落未经使用者审定（readings/samples-ja.ts），首页只显示章节大纲
      if (locale === 'ja') {
        expect(approved.ja).toBeUndefined()
        continue
      }
      const paragraph = approved[locale as keyof typeof approved]
      expect(paragraph).toBeTruthy()
      expect(paragraph).toBe(readingDefinition(kind, locale)?.sample)
    }
  })

  it('样例大纲与详批 catalog 当前默认提示词的章节一致', () => {
    for (const [locale, kind] of Object.entries(HUB_SAMPLE_KIND)) {
      const definition = readingDefinition(kind, locale)
      expect(HUB_SAMPLE_SECTIONS[locale as keyof typeof HUB_SAMPLE_SECTIONS]).toEqual(
        definition?.prompt.sections,
      )
    }
  })

  it('西方站样例的固化数字与数字命理包一致', () => {
    expect(lifePath(SAMPLE_BIRTH_DATE).value).toBe(WEST_SAMPLE.lifePath)
    expect(birthdayNumber(SAMPLE_BIRTH_DATE).value).toBe(WEST_SAMPLE.birthday)
  })
})

describe('西方站 personal year 与塔罗年度牌入口', () => {
  // 入口全年固定在「全部工具」一行，不随季节窗口切换；英、西语首页在窗口前后都恰好出现一次
  it.each([
    ['en', '/personal-year-number', TAROT_YEAR_PATHS.en],
    ['es', '/es/ano-personal', `/es${TAROT_YEAR_PATHS.es}`],
  ] as const)('%s 首页在季节边界前后都恰好各有一个 %s 与 %s 链接', (locale, href, yearCard) => {
    for (const today of ['2026-11-30', '2026-12-01', '2027-02-28', '2027-03-01']) {
      const html = render('west', locale, {
        featured: hubFeatured('west', locale, TOOL_ROUTES, today),
      })
      const links = html.match(new RegExp(`href="${href}"`, 'g')) ?? []
      expect(links, `${locale} ${today}`).toHaveLength(1)
      expect(block(html, 'tools')).toContain(`data-tool="personal-year" class=`)
      expect(html.split(`href="${yearCard}"`), `${locale} ${today}`).toHaveLength(2)
      expect(block(html, 'tools')).toContain(`data-tool="tarot-year-card" class=`)
    }
  })

  it.each([
    ['ko', '/ko/일간'],
    ['zh-Hant', '/zh-hant/日主查詢'],
    ['ja', '/ja/日干'],
    ['en', '/day-master-calculator'],
  ] as const)('东方站 %s 首页工具区有日干页的真实链接 %s', (locale, path) => {
    const featured = hubFeatured('east', locale, TOOL_ROUTES, BEFORE_SEASON)
    language.locale = locale
    const html =
      locale === 'en'
        ? renderToStaticMarkup(
            <SiteContext value="east">
              <EastEnLanding featured={eastEnFeatured(featured)} />
            </SiteContext>,
          )
        : render('east', locale, { featured })
    const link = block(html, 'tools').match(
      new RegExp(`<a[^>]*href="${encodeURI(path)}"[^>]*>([^<]*)<span aria-hidden="true">`),
    )
    expect(link?.[1], `${locale} 工具区缺日干页链接`).toBe(DAY_MASTER_TITLES[locale])
  })

  it('没有日干页的语言（简体中文、西方站）首页不加日干页链接', () => {
    for (const [site, locale] of [
      ['east', 'zh-Hans'],
      ['west', 'en'],
      ['west', 'es'],
    ] as const) {
      expect(render(site, locale)).not.toContain('data-tool="day-master"')
    }
  })

  it('东方站首页没有塔罗年度牌链接', () => {
    for (const locale of ['ko', 'zh-Hant', 'zh-Hans', 'ja'] as const) {
      language.locale = locale
      const html = render('east', locale)
      for (const path of Object.values(TAROT_YEAR_PATHS)) expect(html).not.toContain(path)
    }
  })

  it('东方站固定链接只有日干页；固定链接不出现在任何精选候选里（selectFeatured 不再去重）', () => {
    expect(
      hubFeatured('east', 'ko', TOOL_ROUTES, '2026-12-10', NO_ANNUAL).pinned.map((l) => l.id),
    ).toEqual(['day-master'])
    expect(hubFeatured('east', 'zh-Hans', TOOL_ROUTES, '2026-12-10', NO_ANNUAL).pinned).toEqual([])
    for (const config of Object.values(FEATURED)) {
      const candidates = new Set([
        ...config.main,
        ...config.secondary,
        ...Object.values(config.secondaryByLocale ?? {}).flat(),
        ...config.seasonal.flatMap((w) => [
          ...w.links,
          ...Object.values(w.linksByLocale ?? {}).flat(),
        ]),
        ...config.offSeason,
      ])
      for (const id of config.pinned ?? []) expect(candidates.has(id), id).toBe(false)
    }
  })
})

/** 日干页的主词：取注册表导航名，与链接锚文本一致 */
const DAY_MASTER_TITLES = TOOL_ROUTES.find((route) => route.id === 'day-master')?.titles ?? {}

describe('落地页', () => {
  it.each(HOMES)('%s %s：区块顺序与入口数量', (site, locale) => {
    const html = render(site, locale)
    // 当季内容未上线时季节位就是每日运势入口，不再单独渲染今日条（每个工具在首页只链接一次）
    expect(order(html)).toEqual(['hero', 'tools', 'sample', 'steps', 'price', 'trust', 'faq'])
    const tools = block(html, 'tools')
    // 1 张主卡、1 个季节位、副卡不超过 4 张；下方一行「全部工具」链接
    expect(tools.match(/data-featured="main"/g)).toHaveLength(1)
    expect(tools.match(/data-featured="season"/g)).toHaveLength(1)
    const cards = tools.match(/data-tool-card="stack"/g) ?? []
    expect(cards.length).toBeGreaterThanOrEqual(2)
    expect(cards.length).toBeLessThanOrEqual(4)
    expect(tools).toContain('data-tool="tools-hub"')
    // 入口卡只有动作式免费标签，没有付费标签
    expect(tools).toContain('data-tool-label="free"')
    expect(tools).not.toContain('data-tool-label="paid"')
    // 一个 H1；没有工具表单
    expect(html.match(/<h1\b/g)).toHaveLength(1)
    expect(html).not.toMatch(/<(?:form|input|select|textarea)\b/)
    expect(html).not.toContain('即將')
  })

  it('季节窗口内：季节位显示 2027 入口与小标，今日条照常在样例之后', () => {
    language.locale = 'zh-Hans'
    const html = render('east', 'zh-Hans', {
      featured: hubFeatured('east', 'zh-Hans', TOOL_ROUTES, '2026-12-10', NO_ANNUAL),
    })
    expect(order(html)).toEqual([
      'hero',
      'tools',
      'sample',
      'today',
      'steps',
      'price',
      'trust',
      'faq',
    ])
    const season = html.match(/<article data-featured="season"[\s\S]*?<\/article>/)?.[0] ?? ''
    expect(season).toContain('data-season="year"')
    expect(text(season)).toContain('2027')
    expect(text(season)).toContain('丁未')
    expect(season).toContain(`href="/zh-hans/${encodeURI('2027流年')}"`)
    expect(season).toContain(`href="/zh-hans/${encodeURI('2027生肖运势')}"`)
    expect(season).not.toContain('data-today')
    // 3-01 构建：季节位换回每日运势，2027 入口与小标都不再出现在首页
    const after = render('east', 'zh-Hans', {
      featured: hubFeatured('east', 'zh-Hans', TOOL_ROUTES, '2027-03-01'),
    })
    const tools = block(after, 'tools')
    expect(tools).toContain('data-season="daily"')
    expect(tools).not.toContain('2027')
  })

  it.each(HOMES)(
    '%s %s：唯一主按钮指向主工具页，锚文本含工具关键词',
    (site, locale, href, keyword) => {
      const html = render(site, locale)
      const hero = block(html, 'hero')
      const primary = [...html.matchAll(/<a\b[^>]*\bbg-brand\b[^>]*>([\s\S]*?)<\/a>/g)]
      expect(primary).toHaveLength(1)
      expect(primary[0]?.[0]).toContain(`href="${href}"`)
      expect(primary[0]?.[1]?.toLowerCase()).toContain(keyword)
      // 首屏只有主按钮与一个页内文字链接
      const links = [...hero.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((match) => match[1])
      expect(links).toEqual([href, '#sample'])
      expect(html).toContain('id="sample"')
      // 首屏属于免费区，不写 AI
      expect(text(hero)).not.toMatch(/\bAI\b/)
    },
  )

  it.each(HOMES)('%s %s：每个站内链接在正文中只出现一次', (site, locale) => {
    const html = render(site, locale)
    const hrefs = [...html.matchAll(/<a\b[^>]*href="(\/[^"]*)"/g)].map((match) => match[1] ?? '')
    // 主工具页出现两次：首屏主按钮与工具入口卡片（设计稿如此），其余各一次
    const counts = new Map<string, number>()
    for (const href of hrefs) counts.set(href, (counts.get(href) ?? 0) + 1)
    const repeated = [...counts].filter(([, count]) => count > 1).map(([href]) => href)
    expect(repeated).toEqual([hrefs[0]])
    expect(counts.get(hrefs[0] ?? '')).toBe(2)
  })

  it('样例报告标明示例、附参考说明，不放按钮；段落与 catalog 一致', () => {
    const html = render('east', 'zh-Hant')
    const sample = block(html, 'sample')
    expect(sample).toContain('data-sample-badge')
    expect(sample).toContain(
      m.home_hub_sample_paragraph_label({}, { locale: testLocale('zh-Hant') }),
    )
    expect(sample).toContain('虛構命盤')
    expect(sample).toContain(m.tools_disclaimer())
    expect(sample).not.toMatch(/<a\b/)
    expect(HUB_SAMPLE_PARAGRAPHS['zh-Hant']).toBeTruthy()
    expect(sample).toContain(HUB_SAMPLE_PARAGRAPHS['zh-Hant'])
    for (const section of HUB_SAMPLE_SECTIONS['zh-Hant']) expect(sample).toContain(section)
    // 样例命盘：庚午 辛巳 庚辰 辛巳，日柱标日主
    expect(text(sample)).toMatch(
      /年柱 庚 金 午 火 月柱 辛 金 巳 火 日柱 · 日主 庚 金 辰 土 時柱 辛 金 巳 火/,
    )
    const west = block(render('west', 'en'), 'sample')
    expect(west).toContain('aria-label="Life Path 3"')
    expect(text(west)).toContain('3 · expression')
    expect(text(west)).toContain('6 · from the 15th')
  })

  it.each([
    ...HOMES.map(([site, locale]) => [site, locale] as const),
    ['east', 'ja'],
    ['west', 'es'],
  ] as const)('%s %s：首页文案合规，并保留定价页链接', (site, locale) => {
    const html = render(site, locale)
    expect(text(html)).not.toMatch(
      /\b(?:AI|IA|credits?|créditos?)\b|積分|积分|크레딧|クレジット(?!カード)|띠별 운세/i,
    )
    expect(checkCompliance(blocks(html), locale).violations).toEqual([])
    expect(html.includes('href="#sample"')).toBe(Boolean(block(html, 'sample')))
    const price = block(html, 'price')
    expect(text(price)).toContain(m.home_hub_plans_free())
    expect(price).toContain(
      locale === 'en' ? 'href="/pricing"' : `href="/${locale.toLowerCase()}/pricing"`,
    )
  })

  it('今日条：服务端只输出骨架与链接，不写入日期', () => {
    language.locale = 'zh-Hans'
    const today = block(
      render('east', 'zh-Hans', {
        featured: hubFeatured('east', 'zh-Hans', TOOL_ROUTES, '2026-12-10', NO_ANNUAL),
      }),
      'today',
    )
    expect(today).toContain('data-today="pending"')
    expect(today.match(/data-today-skeleton/g)).toHaveLength(2)
    expect(today).toContain(`href="/zh-hans/${encodeURI('每日运势')}"`)
    expect(text(today)).not.toMatch(/\d/)
    expect(text(today)).not.toMatch(/[甲乙丙丁戊己庚辛壬癸][子丑寅卯辰巳午未申酉戌亥]/)
    language.locale = 'en'
    expect(
      block(
        render('west', 'en', {
          featured: hubFeatured('west', 'en', TOOL_ROUTES, '2026-12-10', NO_ANNUAL),
        }),
        'today',
      ),
    ).toContain('href="/daily-numerology"')
  })

  it('季节位为每日运势入口时带当日一行：服务端只输出骨架，不写入日期', () => {
    const season =
      render('east', 'zh-Hant').match(/<article data-featured="season"[\s\S]*?<\/article>/)?.[0] ??
      ''
    expect(season).toContain('data-season="daily"')
    expect(season).toContain('data-today="pending"')
    expect(season.match(/data-today-skeleton/g)).toHaveLength(2)
    expect(season).toContain(`href="/zh-hant/${encodeURI('每日運勢')}"`)
    expect(text(season)).not.toMatch(/\d/)
    expect(text(season)).not.toMatch(/\bAI\b/)
    expect(
      render('west', 'en').match(/<article data-featured="season"[\s\S]*?<\/article>/)?.[0],
    ).toContain('href="/daily-numerology"')
  })

  it('每日运势页未登记时不渲染今日条与每日入口，其余区块顺序不变', () => {
    language.locale = 'zh-Hant'
    const html = render('east', 'zh-Hant', {
      dailyPages: {},
      featured: { ...hubFeatured('east', 'zh-Hant', TOOL_ROUTES, BEFORE_SEASON), season: null },
    })
    expect(order(html)).toEqual(['hero', 'tools', 'sample', 'steps', 'price', 'trust', 'faq'])
    expect(html).not.toContain('data-today')
    expect(html).not.toContain('data-featured="season"')
    expect(html).not.toContain(encodeURI('每日運勢'))
    expect(html).not.toContain('即將')
  })

  it('今日条填入的内容：东方站当日干支（韩语加读音），西方站 Universal Day', () => {
    const date = { year: 2026, month: 11, day: 17 }
    language.locale = 'zh-Hant'
    expect(todayHeadline('east', date)).toBe('乙未日')
    language.locale = 'ko'
    expect(todayHeadline('east', date)).toBe('을미일 乙未')
    language.locale = 'en'
    expect(todayHeadline('west', date)).toBe('Universal Day 2')
  })

  it('品牌级 FAQ 保留三条问答，第一条默认展开', () => {
    language.locale = 'zh-Hant'
    const faq = block(render('east', 'zh-Hant'), 'faq')
    expect(faq.match(/<details\b/g)).toHaveLength(3)
    expect(faq.match(/<details\b[^>]*\bopen\b/g)).toHaveLength(1)
    for (const question of [
      m.home_hub_faq_free_q(),
      m.home_hub_faq_accuracy_q(),
      m.home_hub_faq_pay_q(),
    ])
      expect(faq).toContain(question)
  })

  it('信任说明第一条链接到本语言的数字命理入门页（content-growth-phase1 6.4），东方站不链接', () => {
    for (const [locale, href, anchor] of [
      ['en', '/numerology', 'what is numerology'],
      ['es', '/es/numerologia', 'qué es la numerología'],
    ] as const) {
      language.locale = locale
      const trust = block(render('west', locale), 'trust')
      expect(trust.match(/<a\b/g)).toHaveLength(1)
      expect(trust).toContain(
        `<a href="${href}" class="text-brand-ink hover:decoration-2">${anchor}</a>`,
      )
      expect(text(trust)).not.toContain('[')
    }
    language.locale = 'zh-Hant'
    expect(block(render('east', 'zh-Hant'), 'trust')).not.toContain('<a ')
  })

  it('首屏插画位对读屏隐藏，传入插画不改变结构', () => {
    const empty = block(render('east', 'zh-Hant'), 'hero')
    expect(empty).toMatch(/<div[^>]*aria-hidden="true"[^>]*data-landing-art[^>]*><\/div>/)
    const filled = block(render('east', 'zh-Hant', { art: <svg data-art="east" /> }), 'hero')
    expect(filled).toContain('data-art="east"')
    expect(filled.replace(/<svg data-art="east"><\/svg>/, '')).toBe(empty)
  })
})

describe('年度色带', () => {
  const annualIds = (featured: ReturnType<typeof hubFeatured>) =>
    featured.annual && [featured.annual.report.id, ...featured.annual.links.map((link) => link.id)]

  it('窗口内、语言有年度报告页：色带按钮是个人流年页，季节位换回每日入口，色带里的工具不占副卡', () => {
    language.locale = 'zh-Hant'
    const featured = hubFeatured('east', 'zh-Hant', TOOL_ROUTES, IN_SEASON)
    expect(featured.annual).toMatchObject({ year: 2027, mark: '丁未' })
    expect(annualIds(featured)).toEqual(['yearly-tool', 'yearly-2027'])
    expect(featured.annual?.report.href).toBe(`/zh-hant/${encodeURI('2027流年')}`)
    expect(ids(featured).season).toEqual(['daily', 'daily'])
    expect(ids(featured).secondary).not.toEqual(
      expect.arrayContaining(['yearly-tool', 'yearly-2027']),
    )
    // 页头下拉仍有年度报告页一行
    expect(
      featuredNavTools(selectFeatured('east', 'zh-Hant', TOOL_ROUTES, IN_SEASON)).map(
        (tool) => tool.id,
      ),
    ).toContain('yearly-tool')
  })

  it('韩语多一条토정비결，排在生肖前面，토정비결不再占副卡；东方站英文的按钮同样是个人流年页', () => {
    language.locale = 'ko'
    const ko = hubFeatured('east', 'ko', TOOL_ROUTES, IN_SEASON)
    expect(annualIds(ko)).toEqual(['yearly-tool', 'tojeong', 'yearly-2027'])
    expect(ids(ko).secondary).not.toContain('tojeong')
    language.locale = 'en'
    const en = hubFeatured('east', 'en', TOOL_ROUTES, IN_SEASON)
    expect(annualIds(en)).toEqual(['yearly-tool', 'yearly-2027'])
  })

  it.each(['2026-11-30', '2027-03-01'])('窗口外 %s：没有色带，季节位照旧', (today) => {
    language.locale = 'zh-Hant'
    const featured = hubFeatured('east', 'zh-Hant', TOOL_ROUTES, today)
    expect(featured.annual).toBeNull()
    expect(ids(featured).season).toEqual(['daily', 'daily'])
  })

  it('语言不在年度报告列表：窗口内也没有色带，季节位照旧', () => {
    language.locale = 'ja'
    const ja = hubFeatured('east', 'ja', TOOL_ROUTES, IN_SEASON, NO_ANNUAL)
    expect(ja.annual).toBeNull()
    expect(ids(ja).season).toEqual(['year', 'yearly-tool'])
    language.locale = 'zh-Hant'
    const featured = hubFeatured('east', 'zh-Hant', TOOL_ROUTES, IN_SEASON, NO_ANNUAL)
    expect(featured.annual).toBeNull()
    expect(ids(featured).season).toEqual(['year', 'yearly-tool', 'yearly-2027'])
    language.locale = 'en'
    const west = hubFeatured('west', 'en', TOOL_ROUTES, IN_SEASON, NO_ANNUAL)
    expect(west.annual).toBeNull()
    expect(ids(west).season).toEqual(['year', 'moon-phase-today', 'full-moon-calendar'])
  })

  it.each([
    ['en', '/yearly-forecast'],
    ['es', '/es/pronostico-anual'],
  ] as const)(
    '西方站 %s 首页：色带按钮指向 %s，没有文字链接，季节位仍是月相，页头下拉照旧',
    (locale, path) => {
      language.locale = locale
      const featured = hubFeatured('west', locale, TOOL_ROUTES, IN_SEASON)
      expect(featured.annual).toMatchObject({
        year: 2027,
        mark: null,
        report: { id: 'yearly-forecast', href: path },
        links: [],
      })
      // 西方站季节位不让位（SPEC §1）：月相照旧，副卡与没有色带时相同
      const plain = hubFeatured('west', locale, TOOL_ROUTES, IN_SEASON, NO_ANNUAL)
      expect(ids(featured)).toEqual(ids(plain))
      expect(ids(featured).season?.slice(0, 2)).toEqual(['year', 'moon-phase-today'])
      // 色带在时月相卡不挂「2027」小标；没有色带时照旧
      expect(featured.season?.badge).toBeNull()
      expect(plain.season?.badge).toBe('2027')
      const html = render('west', locale, { featured })
      expect(order(html).slice(0, 3)).toEqual(['hero', 'annual', 'tools'])
      // 年度报告页在首页只链接一次（色带按钮）
      expect(html.match(new RegExp(`href="${path}"`, 'g'))).toHaveLength(1)
      const band = block(html, 'annual')
      expect(band.match(/<a\b/g)).toHaveLength(1)
      const cta = band.match(/<a [^>]*data-annual-cta[^>]*>[\s\S]*?<\/a>/)?.[0] ?? ''
      expect(cta).toContain(`href="${path}"`)
      expect(cta).toContain('data-tool="yearly-forecast"')
      expect(text(cta)).toContain(m.annual_band_west_cta({ year: 2027 }))
      expect(text(band)).toContain(m.annual_band_west_title({ year: 2027 }))
      expect(text(band)).toContain(m.annual_band_west_summary())
      const hero = block(html, 'hero')
      const jump = hero.match(/<a [^>]*data-annual-jump[^>]*>[\s\S]*?<\/a>/)?.[0] ?? ''
      expect(jump).toContain('href="#annual"')
      expect(hero.indexOf('data-annual-jump')).toBeLessThan(hero.indexOf('<h1'))
      expect(text(jump)).toContain(m.annual_band_west_jump())
      expect(html.match(/<h1\b/g)).toHaveLength(1)
      // 页头下拉不变（NavWestB 的五项），年度报告页不挤掉 Life Path
      const nav = (annualLocales: Parameters<typeof selectFeatured>[4]) =>
        featuredNavTools(selectFeatured('west', locale, TOOL_ROUTES, IN_SEASON, annualLocales)).map(
          (tool) => tool.id,
        )
      expect(nav(ANNUAL_REPORT_LOCALES)).toEqual(nav(NO_ANNUAL))
      expect(nav(ANNUAL_REPORT_LOCALES)).not.toContain('yearly-forecast')
      // 窗口外：色带与跳转都不在
      const after = render('west', locale, {
        featured: hubFeatured('west', locale, TOOL_ROUTES, '2027-03-01'),
      })
      expect(order(after)).not.toContain('annual')
      expect(after).not.toContain('data-annual-jump')
    },
  )

  it('报告页按年份登记：新一年的窗口没有登记该年报告页时不显示色带，不会链到上一年的工具', () => {
    language.locale = 'zh-Hant'
    const window2028 = {
      ...(FEATURED.east.seasonal[0] as SeasonWindow),
      from: '2027-12-01',
      until: '2028-02-29',
      year: 2028,
      badge: '2028',
    }
    // 2027-12-10 构建时注入的是 2028 年的数据
    stubBuildData('2027-12-10')
    const config = (reports: Record<number, string>) => ({
      ...FEATURED,
      east: {
        ...FEATURED.east,
        seasonal: [window2028],
        annual: { ...(FEATURED.east.annual as AnnualConfig), reports },
      },
    })
    const select = (reports: Record<number, string>) =>
      selectFeatured(
        'east',
        'zh-Hant',
        TOOL_ROUTES,
        '2027-12-10',
        ANNUAL_REPORT_LOCALES,
        config(reports),
      ).annual
    expect(select({ 2027: YEARLY_TOOL_ID })).toBeNull()
    expect(select({ 2027: YEARLY_TOOL_ID, 2028: YEARLY_TOOL_ID })).toMatchObject({ year: 2028 })
    expect(yearMark(2028)).toBe('戊申')
    stubBuildData(IN_SEASON)
  })

  it('年干支由年份算出，不手填：2027 年得丁未；没有该年的构建数据时不显示大字', () => {
    expect(resolveAnnualYearMark('2026-12-01')).toEqual({ year: 2027, mark: '丁未' })
    language.locale = 'zh-Hant'
    expect(hubFeatured('east', 'zh-Hant', TOOL_ROUTES, IN_SEASON).annual?.mark).toBe('丁未')
    stubBuildData(null)
    expect(hubFeatured('east', 'zh-Hant', TOOL_ROUTES, IN_SEASON).annual?.mark).toBeNull()
    stubBuildData(IN_SEASON)
  })

  it('构建时注入的立春日期与十二个月取自排盘引擎：12 月 1 日起算下一年，2027 年 2 月 4 日立春、壬寅到癸丑', () => {
    expect(resolveAnnualMonths('2026-11-30').year).toBe(2026)
    const { year, months, lichun } = resolveAnnualMonths('2026-12-01')
    expect(year).toBe(2027)
    expect(lichun).toEqual({ month: 2, day: 4 })
    // 换年后日期跟着重新算：2029 年立春在 2 月 3 日
    expect(resolveAnnualMonths('2028-12-01').lichun).toEqual({ month: 2, day: 3 })
    expect(months).toEqual(
      yearMonths(2027).map(({ stem, branch, gregorianMonth }) => ({
        stem,
        branch,
        gregorianMonth,
      })),
    )
    expect(months.map((month) => `${STEM_HANZI[month.stem]}${BRANCH_HANZI[month.branch]}`)).toEqual(
      [
        '壬寅',
        '癸卯',
        '甲辰',
        '乙巳',
        '丙午',
        '丁未',
        '戊申',
        '己酉',
        '庚戌',
        '辛亥',
        '壬子',
        '癸丑',
      ],
    )
    expect(months.map((month) => month.gregorianMonth)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1,
    ])
  })

  it('色带渲染：小标、标题、按钮与文字链接，图形栏对读屏隐藏并列出 yearMonths 的十二个月', () => {
    language.locale = 'zh-Hant'
    const annual = hubFeatured('east', 'zh-Hant', TOOL_ROUTES, IN_SEASON).annual
    if (!annual) throw new Error('窗口内应有色带')
    const html = renderToStaticMarkup(
      <AnnualBand annual={annual} site="east" calendar={resolveAnnualMonths(IN_SEASON)} />,
    )
    expect(html).toContain('<section id="annual" aria-labelledby="annual-title"')
    expect(html).toContain('bg-inverse')
    expect(html.match(/<h2\b/g)).toHaveLength(1)
    expect(text(html)).toContain(m.annual_band_east_title({ year: 2027 }))
    // 文案里「·」前是不换行空格，text() 把它归一成普通空格
    // 月份短名按调用时的语言取
    const eyebrow = (ganzhi: string) => {
      const fields = {
        ganzhi,
        month: 2,
        day: 4,
        monthName: m.annual_band_months().split(',')[1] ?? '',
        element: m.bazi_element_fire(),
        animal: m.zodiac_animal_wei(),
      }
      return m.annual_band_east_eyebrow(fields)
    }
    expect(text(html)).toContain(text(eyebrow('丁未')))
    // 点与后半句首词用不换行空格绑定，点前是普通空格，换行时点跟着后半句走
    expect(eyebrow('丁未')).toMatch(/ ·\u00a0\S/)
    // 韩语写干支读音，英文写五行加生肖
    for (const [locale, ganzhi] of [
      ['ko', `${STEM_HANGUL.ding}${BRANCH_HANGUL.wei}`],
      ['en', '丁未'],
    ] as const) {
      language.locale = locale
      const localized = hubFeatured('east', locale, TOOL_ROUTES, IN_SEASON).annual
      if (!localized) throw new Error('窗口内应有色带')
      const band = renderToStaticMarkup(
        <AnnualBand annual={localized} site="east" calendar={resolveAnnualMonths(IN_SEASON)} />,
      )
      expect(text(band), locale).toContain(text(eyebrow(ganzhi)))
    }
    language.locale = 'zh-Hant'
    expect(text(html)).toContain(m.annual_band_east_summary({ year: 2027 }))
    // 按钮沿用 data-tool，指向个人流年页；文字链接指向当年生肖运势
    const cta = html.match(/<a [^>]*data-annual-cta[^>]*>[\s\S]*?<\/a>/)?.[0] ?? ''
    expect(cta).toContain(`href="/zh-hant/${encodeURI('2027流年')}"`)
    expect(cta).toContain('data-tool="yearly-tool"')
    expect(text(cta)).toContain(m.annual_band_east_cta({ year: 2027 }))
    expect(html).toContain(`href="/zh-hant/${encodeURI('2027生肖運勢')}" data-tool="yearly-2027"`)
    expect(text(html)).toContain(m.annual_band_east_link_zodiac({ year: 2027 }))
    const art = html.match(/<div aria-hidden="true"[\s\S]*$/)?.[0] ?? ''
    expect(text(art)).toContain('丁未')
    const cells = art.match(/<li\b[\s\S]*?<\/li>/g) ?? []
    expect(cells).toHaveLength(12)
    const names = m.annual_band_months().split(',')
    expect(names).toHaveLength(12)
    expect(text(cells[0] ?? '')).toContain('壬 寅')
    expect(text(cells[0] ?? '')).toContain(names[1])
    expect(text(cells[11] ?? '')).toContain('癸 丑')
    expect(text(cells[11] ?? '')).toContain(names[0])
  })

  it('首页：色带在首屏与精选区之间，首屏有页内跳转；色带里的工具在首页只链接一次，不再渲染今日条', () => {
    language.locale = 'zh-Hant'
    const html = render('east', 'zh-Hant', {
      featured: hubFeatured('east', 'zh-Hant', TOOL_ROUTES, IN_SEASON),
    })
    expect(order(html)).toEqual([
      'hero',
      'annual',
      'tools',
      'sample',
      'steps',
      'price',
      'trust',
      'faq',
    ])
    const hero = block(html, 'hero')
    const jump = hero.match(/<a [^>]*data-annual-jump[^>]*>[\s\S]*?<\/a>/)?.[0] ?? ''
    expect(jump).toContain('href="#annual"')
    // 只在 lg 以下显示，排在 H1 之前
    expect(jump).toContain('lg:hidden')
    expect(hero.indexOf('data-annual-jump')).toBeLessThan(hero.indexOf('<h1'))
    expect(text(jump)).toContain(m.annual_band_east_jump())
    for (const path of ['2027流年', '2027生肖運勢'])
      expect(html.match(new RegExp(`href="/zh-hant/${encodeURI(path)}"`, 'g'))).toHaveLength(1)
    expect(block(html, 'tools')).toContain('data-season="daily"')
    expect(html.match(/<h1\b/g)).toHaveLength(1)
  })

  it('日语首页：季节位让位给色带，正文只有色带按钮指向流年页，首屏跳转指向 #annual', () => {
    language.locale = 'ja'
    const featured = hubFeatured('east', 'ja', TOOL_ROUTES, IN_SEASON)
    // 日语没有生肖年度页：色带只有按钮，没有文字链接
    expect(featured.annual).toMatchObject({ year: 2027, mark: '丁未' })
    expect(annualIds(featured)).toEqual(['yearly-tool'])
    // 日语没有每日运势页：季节位让出后不渲染（与窗口外的日语首页相同）
    expect(featured.season).toBeNull()
    expect(ids(featured).secondary).not.toContain('yearly-tool')
    const html = render('east', 'ja', { featured })
    expect(html).not.toContain('data-featured="season"')
    expect(order(html).slice(0, 3)).toEqual(['hero', 'annual', 'tools'])
    const report = `href="/ja/${encodeURI('年間運勢')}"`
    expect(html.match(new RegExp(report, 'g'))).toHaveLength(1)
    const band = block(html, 'annual')
    expect(band.match(/<a\b/g)).toHaveLength(1)
    const cta = band.match(/<a [^>]*data-annual-cta[^>]*>[\s\S]*?<\/a>/)?.[0] ?? ''
    expect(cta).toContain(report)
    expect(cta).toContain('data-tool="yearly-tool"')
    expect(text(cta)).toContain(m.annual_band_east_cta({ year: 2027 }))
    expect(text(band)).toContain(m.annual_band_east_title({ year: 2027 }))
    expect(text(band)).toContain(m.annual_band_east_summary({ year: 2027 }))
    const hero = block(html, 'hero')
    const jump = hero.match(/<a [^>]*data-annual-jump[^>]*>[\s\S]*?<\/a>/)?.[0] ?? ''
    expect(jump).toContain('href="#annual"')
    expect(hero.indexOf('data-annual-jump')).toBeLessThan(hero.indexOf('<h1'))
    expect(text(jump)).toContain(m.annual_band_east_jump())
    // 窗口外：色带与跳转都不在
    const after = render('east', 'ja', {
      featured: hubFeatured('east', 'ja', TOOL_ROUTES, '2027-03-01'),
    })
    expect(order(after)).not.toContain('annual')
    expect(after).not.toContain('data-annual-jump')
  })

  it('窗口外（3 月 1 日构建）：色带与首屏跳转都不渲染', () => {
    language.locale = 'zh-Hant'
    const html = render('east', 'zh-Hant', {
      featured: hubFeatured('east', 'zh-Hant', TOOL_ROUTES, '2027-03-01'),
    })
    expect(order(html)).not.toContain('annual')
    expect(html).not.toContain('data-annual-jump')
    expect(html).not.toContain('id="annual"')
    expect(block(html, 'tools')).toContain('data-season="daily"')
  })

  it('色带说明句不写逐月（设计师 2026-12-09：逐月内容在付费报告里，说明句不暗示免费）', () => {
    const monthly =
      /逐月|每月|月ごと|毎月|매달|월별|month[- ]by[- ]month|monthly|mes a mes|mensual/i
    for (const locale of ['zh-Hant', 'zh-Hans', 'ko', 'ja', 'en'] as const)
      expect(
        m.annual_band_east_summary({ year: 2027 }, { locale: testLocale(locale) }),
        locale,
      ).not.toMatch(monthly)
    for (const locale of ['en', 'es'] as const)
      expect(m.annual_band_west_summary({}, { locale: testLocale(locale) }), locale).not.toMatch(
        monthly,
      )
  })

  it('西方站色带：四角星线描与 1–12 月，没有文字链接', () => {
    language.locale = 'en'
    const html = renderToStaticMarkup(
      <AnnualBand
        annual={{
          year: 2027,
          mark: null,
          report: { id: 'yearly-forecast', href: '/yearly-forecast' },
          links: [],
        }}
        site="west"
      />,
    )
    expect(text(html)).toContain(m.annual_band_west_title({ year: 2027 }))
    expect(html.match(/<a\b/g)).toHaveLength(1)
    expect(html).toContain('<svg')
    expect(html.match(/<li\b/g)).toHaveLength(12)
  })

  it('东方站英文首页：只放色带，不加首屏跳转', () => {
    language.locale = 'en'
    const html = renderToStaticMarkup(
      <SiteContext value="east">
        <EastEnLanding
          featured={eastEnFeatured(hubFeatured('east', 'en', TOOL_ROUTES, IN_SEASON))}
        />
      </SiteContext>,
    )
    expect(order(html).slice(0, 3)).toEqual(['hero', 'annual', 'tools'])
    expect(html).not.toContain('data-annual-jump')
    expect(text(block(html, 'annual'))).toContain(m.annual_band_east_title({ year: 2027 }))
    // 色带按钮与长文里的同一目标（个人流年页）只链接一次：色带显示时长文里只留锚文本
    const report = toolHref(EAST_EN_LINKS['bazi-2027'], 'en')
    const links = (page: string) => page.match(new RegExp(`href="${report}"`, 'g')) ?? []
    expect(links(html)).toHaveLength(1)
    expect(links(block(html, 'annual'))).toHaveLength(1)
    // 窗口外没有色带，长文里的链接保留
    const after = renderToStaticMarkup(
      <SiteContext value="east">
        <EastEnLanding
          featured={eastEnFeatured(hubFeatured('east', 'en', TOOL_ROUTES, '2027-03-01'))}
        />
      </SiteContext>,
    )
    expect(order(after)).not.toContain('annual')
    expect(links(after)).toHaveLength(1)
  })
})

describe('韩文按词断行（设计师 2026-12-09 验收）', () => {
  it('首屏大标题、工具区副标题与各卡说明只在韩语加 break-keep', () => {
    for (const locale of ['ko', 'ja', 'zh-Hant', 'en']) {
      const html = render('east', locale)
      const h1 = html.match(/<h1 [^>]*>/)?.[0] ?? ''
      const intro = html.match(/<section id="tools"[\s\S]*?<p [^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ''
      expect(h1.includes('break-keep'), locale).toBe(locale === 'ko')
      expect(intro.includes('break-keep'), locale).toBe(locale === 'ko')
      expect(text(intro), locale).toContain(m.home_hub_tools_intro())
      // 主卡、季节位、副卡的说明各一处，加上副标题
      const tools = html.match(/<section id="tools"[\s\S]*?<\/section>/)?.[0] ?? ''
      const kept = tools.match(/<p [^>]*><span class="break-keep">/g)?.length ?? 0
      const cards = tools.match(/data-tool=/g)?.length ?? 0
      if (locale === 'ko') expect(kept, locale).toBeGreaterThanOrEqual(4)
      else expect(kept, locale).toBe(0)
      expect(cards, locale).toBeGreaterThan(0)
    }
  })
})
