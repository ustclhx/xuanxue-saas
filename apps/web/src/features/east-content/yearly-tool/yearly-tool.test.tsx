import { annualOutlook, type BirthInput, computeChart, monthlyOutlook } from '@xuanxue/bazi'
import { ziweiHoroscope } from '@xuanxue/bazi/ziwei'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { m } from '../../../paraglide/messages.js'
import { Route as SingleSegment } from '../../../routes/$slug.tsx'
import { templateConfig } from '../../../server/template-config.ts'
import { BAZI } from '../../east-en/copy/tools.ts'
import { EastEnText } from '../../east-en/links.tsx'
import { EAST_EN_CONTENT_ROUTES, isEastEnglishOnlyPath } from '../../east-en/paths.ts'
import { SiteContext } from '../../site/context.tsx'
import { routeSite } from '../../site/gate.ts'
import { TOOL_ROUTES } from '../../tools/registry.ts'
import { eastContentRouteOf } from '../routes.ts'
import { COPY as EN } from './copy/en.ts'
import { COPY as JA } from './copy/ja.ts'
import { COPY as KO } from './copy/ko.ts'
import { fill, type YearlyToolCopy } from './copy/types.ts'
import { COPY as HANS } from './copy/zh-Hans.ts'
import { COPY as HANT } from './copy/zh-Hant.ts'
import { natalRelations, pickKeyMonth } from './key-month.ts'
import { YEARLY_TOOL_KEYWORDS } from './keywords.ts'
import { monthDate, YearlyResult, YearlyToolPage, type YearlyToolResult } from './page.tsx'
import { YEARLY_TOOL_LOCALES, YEARLY_TOOL_PATHS, type YearlyToolLocale } from './paths.ts'
import { loadYearlyToolCopy, yearlyToolHead } from './route-data.tsx'

const runtime = vi.hoisted(() => ({ locale: 'zh-Hans' }))
vi.mock('../../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => runtime.locale }
})
// 数据库不可达：任何创建数据库客户端或探测连接的调用都会失败（公开页不查数据库）
const database = vi.hoisted(() => ({ calls: 0 }))
vi.mock('@xuanxue/db', async (original) => {
  const actual = await original<typeof import('@xuanxue/db')>()
  const unreachable = () => {
    database.calls += 1
    throw new Error('数据库不可达')
  }
  return { ...actual, createDb: unreachable, pingDatabase: unreachable }
})
vi.mock('../../tools/numerology/content.functions.ts', () => ({ getNumerologyPage: vi.fn() }))
// 详批卡与出生档案依赖登录、报价等运行时，这里只验证它们在页面中的位置
vi.mock('../../readings/unlock-card.tsx', () => ({
  ReadingUnlock: ({ kind, request }: { kind: string; request: unknown }) => (
    <div data-testid="unlock" data-kind={kind} data-ready={request ? 'yes' : 'no'} />
  ),
}))
vi.mock('../../profiles/profile-bar.tsx', () => ({ ProfileBar: () => null }))
// 解锁卡类型由服务端判定（annual-report-2027 决策 4）；null 为读取中
const unlockKind = vi.hoisted(() => ({
  value: null as 'annual-east' | 'bazi-full' | 'saju-full' | null,
}))
vi.mock('../../readings/use-annual-unlock-kind.ts', () => ({
  useAnnualUnlockKind: () => ({ kind: unlockKind.value, onResumeEnd: () => {} }),
}))
// 示例报告文件由协调者另行提交：这里控制「该语言有没有示例文件」
const sampleFiles = vi.hoisted(() => ({ locales: [] as string[] }))
vi.mock('./annual-sample.tsx', async (original) => {
  const actual = await original<typeof import('./annual-sample.tsx')>()
  return {
    ...actual,
    annualSampleLoader: (locale: string) =>
      sampleFiles.locales.includes(locale) ? async () => '## sample' : null,
  }
})
const birthTool = vi.hoisted(() => ({
  state: { status: 'idle' } as { status: string; result?: unknown },
}))
vi.mock('../../tools/bazi/use-birth-tool.ts', async (original) => {
  const actual = await original<typeof import('../../tools/bazi/use-birth-tool.ts')>()
  const { defaultBirthValues } = await import('../../tools/bazi/birth-form-state.ts')
  return {
    ...actual,
    useBirthTool: ({ locale }: { locale: string }) => {
      const values = {
        ...defaultBirthValues(locale),
        year: '1990',
        month: '5',
        day: '15',
        time: '10:30',
      }
      return {
        values,
        submitted: values,
        formKey: 0,
        state: birthTool.state,
        issues: [],
        fill: () => {},
        onChange: () => {},
        onSubmit: () => {},
      }
    },
  }
})

const COPIES: Record<YearlyToolLocale, YearlyToolCopy> = {
  'zh-Hans': HANS,
  'zh-Hant': HANT,
  ko: KO,
  ja: JA,
  en: EN,
}

const birth = (time: BirthInput['time']): BirthInput => ({
  calendar: 'solar',
  year: 1990,
  month: 5,
  day: 15,
  time,
  gender: 'male',
  location: { city: 'beijing' },
  trueSolarTime: false,
})

function compute(input: BirthInput): YearlyToolResult {
  const chart = computeChart(input, { referenceYear: 2026 })
  const horoscope = ziweiHoroscope(input, { startYear: 2027, years: 1 })
  return {
    chart,
    outlook: annualOutlook(chart, { startYear: 2027, years: 1 }),
    ziwei: horoscope.status === 'ok' ? (horoscope.years[0] ?? null) : null,
    keyMonth: pickKeyMonth(monthlyOutlook(chart, 2027).months),
  }
}

function render(node: ReactNode) {
  return renderToStaticMarkup(<SiteContext value="east">{node}</SiteContext>)
}

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('个人 2027 流年工具：地址与注册表', () => {
  it('五种语言登记地址，注册表归入 yearly 分组并带至 2027-02-28 的「2027」小标', () => {
    const route = TOOL_ROUTES.find((item) => item.id === 'yearly-tool')
    expect(route).toMatchObject({
      site: 'east',
      nav: false,
      directoryGroup: 'yearly',
      freeLabel: 'free_lookup',
      badge: { kind: 'year', label: '2027', until: '2027-02-28' },
      paths: {
        'zh-Hans': '/2027流年',
        'zh-Hant': '/2027流年',
        ko: '/2027-신년-사주',
        ja: '/年間運勢',
        en: '/bazi-2027',
      },
    })
    for (const locale of ['zh-Hans', 'zh-Hant', 'ko', 'ja'] as const)
      expect(eastContentRouteOf(locale, encodeURI(YEARLY_TOOL_PATHS[locale]))).toMatchObject({
        collection: 'yearly-tool',
      })
    expect(EAST_EN_CONTENT_ROUTES).toContainEqual(
      expect.objectContaining({ path: '/bazi-2027', collection: 'yearly-tool' }),
    )
    // 东方站英文独有地址：西方站同路径 404，两站不互链
    expect(isEastEnglishOnlyPath('/bazi-2027')).toBe(true)
    expect(routeSite(new URL('/bazi-2027', 'https://arcanumber.com'), templateConfig)).toEqual({
      kind: 'not-found',
    })
    // 日语走常青地址，不用中文页的年份地址
    expect(eastContentRouteOf('ja', '/2027流年')).toBeUndefined()
  })

  it('数据库不可达时五种语言的页面照常返回数据，head 自指 canonical 并互指 hreflang', async () => {
    const loader = SingleSegment.options.loader
    if (typeof loader !== 'function') throw new Error('缺少 $slug loader')
    for (const locale of YEARLY_TOOL_LOCALES) {
      runtime.locale = locale
      const data = await loader({
        params: { slug: YEARLY_TOOL_PATHS[locale].slice(1) },
        deps: { date: undefined },
        parentMatchPromise: Promise.resolve({ loaderData: { site: { id: 'east' } } }),
      } as unknown as Parameters<typeof loader>[0])
      expect(data.eastContent?.route).toMatchObject({ collection: 'yearly-tool', locale })
      const head = data.eastContent?.head as
        | { meta: { title?: string }[]; links: { rel: string; href: string; hrefLang?: string }[] }
        | undefined
      expect(head?.meta[0]?.title).toContain(COPIES[locale].seo.title)
      const canonical = head?.links.find((item) => item.rel === 'canonical')?.href ?? ''
      expect(decodeURI(canonical)).toContain(YEARLY_TOOL_PATHS[locale])
      const langs = head?.links
        .filter((item) => item.rel === 'alternate')
        .map((item) => item.hrefLang ?? '')
      expect(langs).toEqual(expect.arrayContaining(['zh-Hans', 'zh-Hant', 'ko', 'ja', 'en']))
    }
    expect(database.calls).toBe(0)
  })

  it('Title、H1、描述以本语言核实过的主词开头，页面输出与文案一致（annual-report-2027 决策 4）', async () => {
    for (const locale of YEARLY_TOOL_LOCALES) {
      const copy = await loadYearlyToolCopy(locale)
      expect(copy).toBe(COPIES[locale])
      const { lead, also } = YEARLY_TOOL_KEYWORDS[locale]
      expect(copy.seo.title.startsWith(lead)).toBe(true)
      for (const word of also) expect(copy.seo.title).toContain(word)
      expect(copy.h1.startsWith(lead)).toBe(true)
      expect(copy.seo.description.startsWith(lead)).toBe(true)
      // 最终页面：head 的 title 与 description、渲染出的 H1
      const head = yearlyToolHead({ locale, copy })
      expect(head.meta[0]?.title?.startsWith(lead)).toBe(true)
      expect(head.meta).toContainEqual(
        expect.objectContaining({ name: 'description', content: copy.seo.description }),
      )
      runtime.locale = locale
      birthTool.state = { status: 'idle' }
      const html = render(<YearlyToolPage locale={locale} copy={copy} />)
      const h1 = text(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '').trim()
      expect(h1).toBe(copy.h1)
    }
    expect(HANS.h1).toContain('丁未')
    expect(HANT.h1).toContain('丁未')
    expect(JA.h1).toContain('丁未')
    expect(KO.h1).toContain('정미')
    expect(EN.h1).toContain('Fire Goat')
    expect(JSON.stringify(KO)).not.toContain('띠별 운세')
  })
})

describe('个人 2027 流年工具：结果', () => {
  it('结果与引擎一致：流年干支、十神、合冲、大运、太岁与喜忌', () => {
    runtime.locale = 'zh-Hans'
    const result = compute(birth({ hour: 10, minute: 30 }))
    const year = result.outlook.years[0]
    if (!year) throw new Error('缺少 2027 流年')
    // 2027 立春后为丁未年
    expect([year.stem, year.branch]).toEqual(['ding', 'wei'])
    const html = render(<YearlyResult result={result} locale="zh-Hans" copy={HANS} share={{}} />)
    const plain = text(html)
    // 1990-05-15 10:30 北京：庚午 辛巳 庚辰 辛巳；丁为正官、未本气己土为正印；午未六合
    expect(year.stemTenGod).toBe('zhengGuan')
    expect(plain).toContain('天干 丁 十神 正官 五行 火 喜忌 喜用')
    expect(plain).toContain('地支 未 十神 正印 五行 土 喜忌 忌')
    expect(plain).toContain('藏干另有丁（正官）、乙（正财）')
    expect(year.relations).toEqual([{ with: 'year', type: 'sixCombine' }])
    expect(plain).toContain('年柱 庚午 六合')
    expect(plain).toContain('日柱 庚辰 无匹配关系')
    // 大运乙酉在 2027 年交运
    expect(year.decade).toEqual({ stem: 'yi', branch: 'you' })
    expect(plain).toContain('大运 乙酉 无匹配关系；2027 年为这步大运的起始年')
    expect(plain).toContain('本命年支午与流年未既不同支也不相冲')
    expect(plain).toContain('流年天干丁火为喜用，地支未土为忌')
    expect(html).not.toContain('data-testid="yearly-approximate"')
    // 紫微流年：丁年四化固定为太阴禄、天同权、天机科、巨门忌，落宫因人而异
    expect(result.ziwei?.mutagens.map((item) => item.star)).toEqual([
      'taiyin',
      'tiantong',
      'tianji',
      'jumen',
    ])
    expect(html).toContain('id="ziwei-year"')
    expect(html).not.toContain('yearly-ziwei-needs-hour')
    const ziwei = text(html.slice(html.indexOf('id="ziwei-year"')))
    expect(ziwei).toContain(m.bazi_ziwei_star_taiyin())
    expect(ziwei).toContain(m.bazi_ziwei_mutagen_ji())
  })

  it('关键月预告：只给与本命关系最强的一个月（冲最重，同分取较早的月份）', () => {
    runtime.locale = 'zh-Hant'
    const input = birth({ hour: 10, minute: 30 })
    const months = monthlyOutlook(computeChart(input, { referenceYear: 2026 }), 2027).months
    const weight = { clash: 3, punish: 2, sixCombine: 2, triad: 1, stemCombine: 1 }
    const score = (month: (typeof months)[number]) =>
      natalRelations(month).reduce((sum, item) => sum + weight[item.type], 0)
    const best = Math.max(...months.map(score))
    const key = pickKeyMonth(months)
    expect(best).toBeGreaterThan(0)
    expect(key).toBe(months.find((month) => score(month) === best))
    if (!key) throw new Error('缺少关键月')
    // 只看本命四柱，不把与流年（annual）、大运的关系算进来
    expect(natalRelations(key).map((item) => item.with)).not.toContain('decade')
    expect(natalRelations(key).length).toBeLessThanOrEqual(key.relations.length)
    expect(pickKeyMonth(months.map((month) => ({ ...month, relations: [] })))).toBeNull()

    const result = compute(input)
    const html = render(<YearlyResult result={result} locale="zh-Hant" copy={HANT} share={{}} />)
    expect(html.match(/data-testid="yearly-key-month"/g)).toHaveLength(1)
    const plain = text(html.slice(html.indexOf('id="key-month"')))
    expect(plain).toContain(`${key.gregorianMonth}月`)
  })

  it('关键月落在次年 1 月（东京男 1990-08-01 10:30 的癸丑月）时写出完整年份', () => {
    runtime.locale = 'ja'
    const result = compute({
      ...birth({ hour: 10, minute: 30 }),
      month: 8,
      day: 1,
      location: { city: 'tokyo' },
    })
    const key = result.keyMonth
    if (!key) throw new Error('缺少关键月')
    expect([key.stem, key.branch, key.gregorianMonth]).toEqual(['gui', 'chou', 1])
    const date = monthDate(key.startsAt, 'ja')
    expect(date.startsWith('2028')).toBe(true)
    const html = text(render(<YearlyResult result={result} locale="ja" copy={JA} share={{}} />))
    expect(html).toContain(date)
    // 流年内的月份不带年份
    expect(monthDate('2027-03-05T20:00:00.000Z', 'ja').startsWith('2027')).toBe(false)
  })

  it('紫微大限缺失（东京男 1900-01-01 10:30）时省略大限一句，流年命宫、四化与八字结果照常', () => {
    runtime.locale = 'ja'
    const input: BirthInput = {
      ...birth({ hour: 10, minute: 30 }),
      year: 1900,
      month: 1,
      day: 1,
      location: { city: 'tokyo' },
    }
    const result = compute(input)
    const ziwei = result.ziwei
    if (!ziwei) throw new Error('缺少紫微流年')
    // 129 虚岁超出命盘十二个大限，引擎给不出大限宫位
    expect(ziwei.decadePalace).toBeUndefined()
    const html = render(<YearlyResult result={result} locale="ja" copy={JA} share={{}} />)
    expect(html).toContain('id="ziwei-year"')
    expect(html).toContain('id="ten-gods"')
    const plain = text(html)
    expect(plain).toContain(fill(JA.result.ziweiLead, { palace: m.bazi_ziwei_palace_siblings() }))
    expect(plain).toContain(JA.result.ziweiTable)
    expect(plain).not.toContain(JA.result.ziweiDecade.slice(0, 4))
    expect(plain).toContain(m.bazi_ziwei_mutagen_ji())
  })

  it('紫微流年块：韩语用本页的宫名星名，其他语言用共用文案', () => {
    runtime.locale = 'ko'
    const result = compute(birth({ hour: 10, minute: 30 }))
    const ziwei = result.ziwei
    const terms = KO.ziweiTerms
    if (!ziwei || !terms?.palaces || !terms.stars || !terms.mutagens)
      throw new Error('缺少紫微流年')
    const html = text(render(<YearlyResult result={result} locale="ko" copy={KO} share={{}} />))
    expect(html).toContain(terms.palaces[ziwei.soulPalace])
    for (const item of ziwei.mutagens) {
      expect(html).toContain(terms.stars[item.star as 'jumen'])
      expect(html).toContain(terms.mutagens[item.mutagen])
    }
  })

  it('属牛者冲太岁、属羊者值太岁（与引擎的太岁判定一致）', () => {
    runtime.locale = 'zh-Hant'
    const ox = compute({ ...birth({ hour: 8, minute: 0 }), year: 1985, month: 6, day: 1 })
    expect(ox.outlook.years[0]?.taiSui).toBe('chong')
    expect(
      text(render(<YearlyResult result={ox} locale="zh-Hant" copy={HANT} share={{}} />)),
    ).toContain('年支丑與流年未相沖')
    const goat = compute({ ...birth({ hour: 8, minute: 0 }), year: 1991, month: 6, day: 1 })
    expect(goat.outlook.years[0]?.taiSui).toBe('zhi')
    expect(
      text(render(<YearlyResult result={goat} locale="zh-Hant" copy={HANT} share={{}} />)),
    ).toContain('年支與流年同為未')
  })

  it('不知道时辰：标注近似，只比对年、月、日三柱', () => {
    runtime.locale = 'ko'
    const result = compute(birth(null))
    expect(result.outlook.approximate).toBe(true)
    const html = render(<YearlyResult result={result} locale="ko" copy={KO} share={{}} />)
    expect(html).toContain('data-testid="yearly-approximate"')
    expect(text(html)).toContain(KO.result.approximate)
    const relations = text(html.slice(html.indexOf('id="relations"'), html.indexOf('id="tai-sui"')))
    expect(relations).not.toContain('시주')
    expect(relations).toContain('연주 庚(경)午(오) 육합')
    expect(relations).toContain('일주 庚(경)辰(진) 해당 관계 없음')
    // spec「没有时辰」：不显示紫微流年块，提示填时辰可看
    expect(result.ziwei).toBeNull()
    expect(html).not.toContain('id="ziwei-year"')
    expect(html).toContain('data-testid="yearly-ziwei-needs-hour"')
    expect(text(html)).toContain(KO.result.ziweiNeedsHour)
  })

  it('详批入口在免费结果之后、说明长文之前；年度详批开放时挂 annual-east', () => {
    unlockKind.value = 'annual-east'
    for (const locale of YEARLY_TOOL_LOCALES) {
      runtime.locale = locale
      birthTool.state = { status: 'idle' }
      const idle = render(<YearlyToolPage locale={locale} copy={COPIES[locale]} />)
      expect(idle).not.toContain('yearly-unlock-lead')
      expect(idle).toContain('data-ready="no"')
      expect(idle).toContain(`<h1`)
      expect(text(idle)).toContain(COPIES[locale].article.title)

      birthTool.state = { status: 'done', result: compute(birth({ hour: 10, minute: 30 })) }
      const html = render(<YearlyToolPage locale={locale} copy={COPIES[locale]} />)
      const result = html.indexOf('id="result"')
      const tenGods = html.indexOf('id="ten-gods"')
      const lead = html.indexOf('data-testid="yearly-unlock-lead"')
      const unlock = html.indexOf('data-testid="unlock"')
      const article = html.indexOf(COPIES[locale].article.title)
      expect(result).toBeGreaterThan(-1)
      expect(tenGods).toBeGreaterThan(result)
      expect(lead).toBeGreaterThan(tenGods)
      expect(unlock).toBeGreaterThan(lead)
      expect(article).toBeGreaterThan(unlock)
      expect(html).toContain('data-kind="annual-east"')
      expect(html).toContain('data-ready="yes"')
      expect(text(html)).toContain(COPIES[locale].result.unlockLeadAnnual)
    }
    birthTool.state = { status: 'idle' }
    unlockKind.value = null
  })

  it('年度详批关闭时回退：ko 接사주详批，其余接八字详批，引导语用终身详批的', () => {
    birthTool.state = { status: 'done', result: compute(birth({ hour: 10, minute: 30 })) }
    sampleFiles.locales = [...YEARLY_TOOL_LOCALES]
    for (const locale of YEARLY_TOOL_LOCALES) {
      runtime.locale = locale
      unlockKind.value = locale === 'ko' ? 'saju-full' : 'bazi-full'
      const html = render(<YearlyToolPage locale={locale} copy={COPIES[locale]} />)
      expect(html).toContain(`data-kind="${unlockKind.value}"`)
      expect(text(html)).toContain(COPIES[locale].result.unlockLead)
      expect(text(html)).not.toContain(COPIES[locale].result.unlockLeadAnnual)
      // 示例报告是年度详批的，回退到终身详批时不显示
      expect(html).not.toContain('data-testid="annual-sample"')
    }
    birthTool.state = { status: 'idle' }
    sampleFiles.locales = []
    unlockKind.value = null
  })

  it('解锁类型读取中：不渲染解锁卡与引导语，不先闪出终身详批', () => {
    unlockKind.value = null
    birthTool.state = { status: 'done', result: compute(birth({ hour: 10, minute: 30 })) }
    for (const locale of YEARLY_TOOL_LOCALES) {
      runtime.locale = locale
      const html = render(<YearlyToolPage locale={locale} copy={COPIES[locale]} />)
      expect(html).toContain('id="ten-gods"')
      expect(html).not.toContain('data-testid="unlock"')
      expect(html).not.toContain('yearly-unlock-lead')
      expect(html).not.toContain('data-testid="annual-sample"')
    }
    birthTool.state = { status: 'idle' }
  })

  it('示例报告入口：年度详批开放、有结果且该语言有示例文件时才显示，排在解锁卡之后', () => {
    unlockKind.value = 'annual-east'
    sampleFiles.locales = ['zh-Hant']
    birthTool.state = { status: 'done', result: compute(birth({ hour: 10, minute: 30 })) }
    for (const locale of YEARLY_TOOL_LOCALES) {
      runtime.locale = locale
      const html = render(<YearlyToolPage locale={locale} copy={COPIES[locale]} />)
      if (locale === 'zh-Hant') {
        expect(html.indexOf('data-testid="annual-sample"')).toBeGreaterThan(
          html.indexOf('data-testid="unlock"'),
        )
        expect(text(html)).toContain(COPIES[locale].sample.show)
        // 正文按需加载：渲染时只有按钮，没有示例正文
        expect(html).not.toContain('annual-sample-notice')
      } else expect(html).not.toContain('data-testid="annual-sample"')
    }
    birthTool.state = { status: 'idle' }
    runtime.locale = 'zh-Hant'
    expect(render(<YearlyToolPage locale="zh-Hant" copy={HANT} />)).not.toContain(
      'data-testid="annual-sample"',
    )
    sampleFiles.locales = []
    unlockKind.value = null
  })

  it('正文内链 2–5 条，均为东方站同语言页面', () => {
    for (const locale of YEARLY_TOOL_LOCALES) {
      runtime.locale = locale
      const html = render(<YearlyToolPage locale={locale} copy={COPIES[locale]} />)
      const nav = html.slice(html.lastIndexOf('<nav'))
      const hrefs = [...nav.matchAll(/<a href="([^"]+)"/g)].map((match) => match[1] ?? '')
      expect(hrefs.length).toBeGreaterThanOrEqual(2)
      expect(hrefs.length).toBeLessThanOrEqual(5)
      for (const href of hrefs) {
        expect(href.startsWith('/')).toBe(true)
        if (locale !== 'en') expect(href.startsWith(`/${locale.toLowerCase()}`)).toBe(true)
      }
    }
  })

  it('东方站英文正文的 `[BaZi 2027](bazi-2027)` 输出真实 <a>（链接键含数字）', () => {
    runtime.locale = 'en'
    const paragraph = BAZI.sections
      .flatMap((section) => section.paragraphs)
      .find((text) => text.includes('(bazi-2027)'))
    if (!paragraph) throw new Error('八字计算器正文缺少 2027 入链')
    const html = render(<EastEnText text={paragraph} />)
    expect(html).toContain('href="/bazi-2027"')
    expect(html).not.toContain('](bazi-2027)')
  })
})
