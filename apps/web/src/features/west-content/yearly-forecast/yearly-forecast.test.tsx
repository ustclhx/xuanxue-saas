import { personalMonth } from '@xuanxue/numerology'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Route as SingleSegment } from '../../../routes/$slug.tsx'
import { templateConfig } from '../../../server/template-config.ts'
import { prerenderEntryPages } from '../../marketing/prerender.ts'
import { annualFallbackKind, annualUnlockKind } from '../../readings/annual-report.ts'
import { ANNUAL_WEST_SAMPLE_INPUT, recomputeAnnualWest } from '../../readings/annual-west.ts'
import { westPlanetName, westSignName } from '../../readings/annual-west-data.ts'
import { llmsTxt } from '../../seo/crawlers.ts'
import { SiteContext } from '../../site/context.tsx'
import { siteTools } from '../../tools/directory.ts'
import { TOOL_ROUTES } from '../../tools/registry.ts'
import { ordinal } from '../natal-chart/model.ts'
import { digitRoot } from '../personal-year/calc.ts'
import { PERSONAL_YEAR_COPY } from '../personal-year/copy.ts'
import { westContentRouteOf } from '../routes.ts'
import { TAROT_YEAR_PATHS, TAROT_YEAR_TOOL_ROUTES } from '../tarot-year/paths.ts'
import { COPY as EN } from './copy/en.ts'
import { COPY as ES } from './copy/es.ts'
import { parseForecastForm, shareOfBirth, unlockInput } from './form.ts'
import { YearlyForecastLead, type YearlyLeadSource } from './lead.tsx'
import { yearlyNumbers } from './model.ts'
import { ForecastResult, numberLabel, YearlyForecastPage } from './page.tsx'
import {
  YEARLY_FORECAST_LOCALES,
  YEARLY_FORECAST_PATHS,
  YEARLY_FORECAST_TITLES,
  YEARLY_FORECAST_TOOL_ROUTES,
} from './paths.ts'
import { loadYearlyForecastCopy, yearlyForecastHead } from './route-data.tsx'
import { forecastSky } from './transits.ts'

const runtime = vi.hoisted(() => ({ locale: 'en' }))
vi.mock('../../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => runtime.locale }
})
// 数据库不可达：公开页不查数据库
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
vi.mock('content-collections', () => import('../../../../.content-collections/generated/index.js'))
vi.mock('../../readings/unlock-card.tsx', () => ({
  ReadingUnlock: ({ kind, request }: { kind: string; request: unknown }) => (
    <div data-testid="unlock" data-kind={kind} data-ready={request ? 'yes' : 'no'} />
  ),
}))
const unlockKind = vi.hoisted(() => ({ value: null as string | null }))
vi.mock('../../readings/use-annual-unlock-kind.ts', () => ({
  useAnnualUnlockKind: (site: string) => (site === 'west' ? unlockKind.value : 'wrong-site'),
}))

const COPIES = { en: EN, es: ES } as const
const render = (node: ReactNode) =>
  renderToStaticMarkup(<SiteContext value="west">{node}</SiteContext>)
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('西方站年度报告页：地址、注册表与收录', () => {
  it('en `/yearly-forecast`、es `/es/pronostico-anual` 登记在西方内容路由与注册表（numerology 组、2027 小标）', () => {
    expect(westContentRouteOf('en', '/yearly-forecast')?.collection).toBe('yearly-forecast')
    expect(westContentRouteOf('es', '/pronostico-anual')?.collection).toBe('yearly-forecast')
    expect(westContentRouteOf('es', '/yearly-forecast')).toBeUndefined()
    expect(TOOL_ROUTES.find((route) => route.id === 'yearly-forecast')).toMatchObject({
      site: 'west',
      nav: false,
      directoryGroup: 'numerology',
      badge: { kind: 'year', label: '2027', until: '2027-02-28' },
      paths: { en: '/yearly-forecast', es: '/pronostico-anual' },
    })
    const paths = prerenderEntryPages(templateConfig, YEARLY_FORECAST_TOOL_ROUTES).map(
      (page) => page.path,
    )
    expect(paths).toEqual(expect.arrayContaining(['/yearly-forecast', '/es/pronostico-anual']))
    // 全部工具页收录（nav: false 也进枢纽），构建日期在小标有效期内显示「2027」
    expect(siteTools('west', 'es', TOOL_ROUTES, '2026-12-20').get('yearly-forecast')).toMatchObject(
      { path: '/pronostico-anual', badge: { label: '2027' } },
    )
    expect(siteTools('east', 'en').get('yearly-forecast')).toBeUndefined()
  })

  it('llms.txt 列出两种语言的地址', () => {
    const txt = llmsTxt('west') ?? ''
    expect(txt).toMatch(/https:\/\/[^/\s]+\/yearly-forecast\b/)
    expect(txt).toMatch(/https:\/\/[^/\s]+\/es\/pronostico-anual\b/)
  })

  it('数据库不可达时两种语言照常返回页面，canonical 自指，en、es 互指 hreflang', async () => {
    const loader = SingleSegment.options.loader
    if (typeof loader !== 'function') throw new Error('缺少 $slug loader')
    for (const locale of YEARLY_FORECAST_LOCALES) {
      runtime.locale = locale
      const data = await loader({
        params: { slug: YEARLY_FORECAST_PATHS[locale].slice(1) },
        deps: { date: undefined },
        parentMatchPromise: Promise.resolve({ loaderData: { site: { id: 'west' } } }),
      } as unknown as Parameters<typeof loader>[0])
      expect(data.westContent?.route).toMatchObject({ collection: 'yearly-forecast', locale })
      const head = data.westContent?.head as
        | { meta: { title?: string }[]; links: { rel: string; href: string; hrefLang?: string }[] }
        | undefined
      expect(head?.meta[0]?.title).toContain(COPIES[locale].seo.title)
      expect(head?.links.find((item) => item.rel === 'canonical')?.href).toContain(
        YEARLY_FORECAST_PATHS[locale],
      )
      const alternates = head?.links.filter((item) => item.rel === 'alternate')
      expect(alternates?.map((item) => item.hrefLang)).toEqual(expect.arrayContaining(['en', 'es']))
    }
    expect(database.calls).toBe(0)
  })

  it('标题、H1 与描述聚焦 2027，主词按提案第三节（es 已抽查）', async () => {
    const lead = { en: '2027 Astrology Predictions', es: 'Horóscopo 2027' } as const
    for (const locale of YEARLY_FORECAST_LOCALES) {
      const copy = await loadYearlyForecastCopy(locale)
      expect(copy).toBe(COPIES[locale])
      expect(copy.seo.title.startsWith(lead[locale])).toBe(true)
      expect(copy.h1.startsWith(lead[locale])).toBe(true)
      expect(copy.seo.description).toContain('2027')
      expect(copy.crumb).toBe(YEARLY_FORECAST_TOOL_ROUTES[0]?.titles[locale])
      const head = yearlyForecastHead({ locale, copy })
      expect(head.meta).toContainEqual(
        expect.objectContaining({ name: 'description', content: copy.seo.description }),
      )
    }
    expect(EN.seo.title).toContain('Personal Year Forecast')
    expect(ES.seo.title).toContain('predicciones')
  })
})

describe('西方站年度报告页：相关工具', () => {
  it.each(['en', 'es'] as const)('%s 恰好一条塔罗年度牌计算器链接，锚文本为工具名', (locale) => {
    runtime.locale = locale
    const html = render(<YearlyForecastPage copy={COPIES[locale]} locale={locale} />)
    const path = locale === 'en' ? TAROT_YEAR_PATHS.en : `/es${TAROT_YEAR_PATHS.es}`
    const anchors = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
      .filter(([, href]) => href === path)
      .map(([, , inner]) => text(inner ?? ''))
    expect(anchors).toHaveLength(1)
    expect(anchors[0]).toContain(TAROT_YEAR_TOOL_ROUTES[0]?.titles[locale])
    runtime.locale = 'en'
  })
})

describe('西方站年度报告页：免费结果', () => {
  it('个人年与 personal year 计算器一致；12 个个人月按引擎 personalMonth 化为 1–9', () => {
    const numbers = yearlyNumbers({ year: 1990, month: 5, day: 15 })
    if (!numbers) throw new Error('缺少结果')
    // 5 + 1 + 6 → 1990-05-15 在 2027 年：5 + 15→6 + 2027→11 = 22 → 化为 4
    expect(numbers.year.value).toBe(4)
    expect(numbers.months.map((cell) => cell.value)).toEqual(
      Array.from({ length: 12 }, (_, i) =>
        digitRoot(
          personalMonth({ year: 1990, month: 5, day: 15 }, { year: 2027, month: i + 1 }).value,
        ),
      ),
    )
    // 个人月与个人年同一循环：1 月为个人年 + 1
    expect(numbers.months[0]?.value).toBe(5)
    expect(numbers.months[8]?.value).toBe(4)
  })

  it('只填生日：显示个人年与 12 个个人月，不显示行运块，提示补时间与地点', () => {
    const parsed = parseForecastForm({ date: '1990-05-15', time: '', place: null }, '2026-12-09')
    if (!parsed.ok) throw new Error('应通过')
    const numbers = yearlyNumbers(parsed.birth)
    if (!numbers) throw new Error('缺少结果')
    runtime.locale = 'en'
    const html = render(<ForecastResult numbers={numbers} sky={null} locale="en" copy={EN} />)
    expect(html).toContain('id="personal-year"')
    expect(html).toContain('id="personal-months"')
    expect(html.match(/<li /g)).toHaveLength(12)
    expect(text(html)).toContain(PERSONAL_YEAR_COPY.en.theme[4])
    expect(html).toContain('href="/personal-year-number/4"')
    expect(html).toContain('data-testid="yearly-forecast-needs-birth"')
    expect(html).not.toContain('id="transits"')
  })

  it('主数写成「主数/约简数」：个人年 22 显示 22/4，个人月 11 显示 11/2，主题、关键词与链接按约简数', () => {
    expect(numberLabel(22, 4)).toBe('22/4')
    expect(numberLabel(11, 2)).toBe('11/2')
    expect(numberLabel(4, 4)).toBe('4')
    const numbers = yearlyNumbers({ year: 1990, month: 5, day: 15 })
    if (!numbers) throw new Error('缺少结果')
    expect(numbers.year.engine.value).toBe(22)
    const master = numbers.months.filter((cell) => cell.engine === 11)
    expect(master.length).toBeGreaterThan(0)
    for (const locale of ['en', 'es'] as const) {
      runtime.locale = locale
      const copy = COPIES[locale]
      const py = PERSONAL_YEAR_COPY[locale]
      const html = render(
        <ForecastResult numbers={numbers} sky={null} locale={locale} copy={copy} />,
      )
      const year = html.match(
        /<span[^>]*data-testid="yearly-forecast-year"[^>]*>([\s\S]*?)<\/span><\/span>/,
      )
      expect(text(year?.[1] ?? '').trim()).toBe('22/4')
      // 读屏名不念斜杠（会被读成日期或分数）
      expect(html).toContain(
        `aria-label="${copy.result.yearRingMaster.replace('{master}', '22').replace('{value}', '4')}"`,
      )
      expect(html).not.toMatch(/aria-label="[^"]*\d\/\d/)
      // 说明文字解释 22/4 两个数的关系
      expect(text(html)).toContain(
        copy.result.yearMasterNote
          .replace('{label}', '22/4')
          .replace('{master}', '22')
          .replace('{value}', '4'),
      )
      expect(text(html)).toContain(copy.result.monthsMasterNote)
      expect(text(html)).toContain(py.theme[4])
      const cells = [...html.matchAll(/<li [\s\S]*?<\/li>/g)].map((match) => text(match[0]).trim())
      expect(cells).toHaveLength(12)
      for (const cell of numbers.months) {
        const month = py.months[cell.month - 1]
        const shown =
          cell.engine === cell.value ? String(cell.value) : `${cell.engine}/${cell.value}`
        expect(cells[cell.month - 1]).toBe(`${month} ${shown} ${py.keyword[cell.value]}`)
      }
      for (const cell of master) expect(cells[cell.month - 1]).toContain(`11/2 ${py.keyword[2]}`)
    }
  })

  it('没有主数时只写数字本身，不出现主数说明', () => {
    // 个人年与 12 个个人月都不是主数的生日
    const birth = Array.from({ length: 28 }, (_, i) => ({ year: 1991, month: 3, day: i + 1 })).find(
      (candidate) => {
        const result = yearlyNumbers(candidate)
        return (
          result &&
          result.year.engine.value === result.year.value &&
          result.months.every((cell) => cell.engine === cell.value)
        )
      },
    )
    if (!birth) throw new Error('缺少没有主数的生日')
    const numbers = yearlyNumbers(birth)
    if (!numbers) throw new Error('缺少结果')
    runtime.locale = 'en'
    const html = render(<ForecastResult numbers={numbers} sky={null} locale="en" copy={EN} />)
    expect(html).toContain(
      `aria-label="${EN.result.yearRing.replace('{value}', String(numbers.year.value))}"`,
    )
    expect(html).not.toContain('yearly-forecast-master-note')
    expect(html).not.toContain('yearly-forecast-months-master')
  })

  it('填了出生时间与地点：行运块与 annual-west 复算同一组数据（星座段、本命宫位、水逆窗口）', () => {
    const lisbon = { latitude: 38.7223, longitude: -9.1393, timeZone: 'Europe/Lisbon' }
    const sky = forecastSky(
      { year: 1990, month: 5, day: 15 },
      { hour: 10, minute: 30 },
      lisbon,
      2027,
    )
    const server = recomputeAnnualWest(ANNUAL_WEST_SAMPLE_INPUT, new Date('2026-12-09'), 'en')
    // 服务端只给到「上旬 / 中旬 / 下旬」：星座、宫位与段数一致
    expect(
      sky.transits.planets.map((p) => p.segments.map((s) => [s.sign, s.houses?.map(ordinal)])),
    ).toEqual(
      server.result.slowPlanets.map((p) =>
        p.signs.map((s) => [s.sign.toLowerCase(), s.houses?.map((h) => h.replace(' house', ''))]),
      ),
    )
    expect(sky.transits.mercuryRetrogrades).toHaveLength(server.result.mercuryRetrogrades.length)
    expect(sky.highLatitudeFallback).toBe(false)
    const numbers = yearlyNumbers({ year: 1990, month: 5, day: 15 })
    if (!numbers) throw new Error('缺少结果')
    for (const locale of ['en', 'es'] as const) {
      runtime.locale = locale
      const copy = COPIES[locale]
      const html = render(
        <ForecastResult
          numbers={numbers}
          sky={{ name: 'done', sky }}
          locale={locale}
          copy={copy}
        />,
      )
      expect(html).not.toContain('yearly-forecast-needs-birth')
      expect(html).toContain('id="transits"')
      expect(html).toContain('id="mercury-retrograde"')
      const body = text(html)
      // 土星、海王星全年在白羊座
      expect(body).toContain(westPlanetName(locale, 'saturn'))
      expect(body).toContain(westSignName(locale, 'aries'))
      expect(body).toContain(copy.result.allYear)
      expect(body).toContain(copy.result.skyNote)
    }
    runtime.locale = 'en'
    const loading = render(
      <ForecastResult numbers={numbers} sky={{ name: 'loading' }} locale="en" copy={EN} />,
    )
    expect(loading).toContain('role="status"')
    expect(loading).not.toContain('id="transits"')
  })

  it('表单：日期必填且在 1900 至今天之间；时间可留空，填了须有效', () => {
    const today = '2026-12-09'
    expect(parseForecastForm({ date: '', time: '', place: null }, today)).toEqual({
      ok: false,
      errors: { date: 'date' },
    })
    expect(parseForecastForm({ date: '1990-02-30', time: '', place: null }, today).ok).toBe(false)
    expect(parseForecastForm({ date: '2027-01-01', time: '', place: null }, today)).toEqual({
      ok: false,
      errors: { date: 'dateRange' },
    })
    expect(parseForecastForm({ date: '1990-05-15', time: '25:00', place: null }, today)).toEqual({
      ok: false,
      errors: { time: 'time' },
    })
    const ok = parseForecastForm({ date: '1990-05-15', time: '9:05', place: null }, today)
    expect(ok.ok && ok.birth.time).toEqual({ hour: 9, minute: 5 })
  })

  it('解锁请求与分享片段：年度详批的时间与出生地要么都带要么都不带，数字命理详批只带日期', () => {
    const place = {
      name: 'Lisbon',
      admin1: '',
      country: 'PT',
      latitude: 38.7167,
      longitude: -9.1333,
      timeZone: 'Europe/Lisbon',
      label: 'Lisbon, Portugal',
    }
    const parsed = parseForecastForm({ date: '1990-05-15', time: '10:30', place }, '2026-12-09')
    if (!parsed.ok) throw new Error('应通过')
    expect(unlockInput(parsed.birth)).toEqual({
      year: 1990,
      month: 5,
      day: 15,
      hour: 10,
      minute: 30,
      latitude: 38.7167,
      longitude: -9.1333,
      timeZone: 'Europe/Lisbon',
    })
    expect(shareOfBirth(parsed.birth)).toEqual({
      date: '1990-05-15',
      time: '10:30',
      lat: 38.7167,
      lon: -9.1333,
      tz: 'Europe/Lisbon',
      place: 'Lisbon, Portugal',
    })
    const dateOnly = parseForecastForm({ date: '1990-05-15', time: '', place: null }, '2026-12-09')
    if (!dateOnly.ok) throw new Error('应通过')
    expect(unlockInput(dateOnly.birth)).toEqual({ year: 1990, month: 5, day: 15 })
    // 时间与地点只填一项：请求体只带日期
    const timeOnly = parseForecastForm(
      { date: '1990-05-15', time: '10:30', place: null },
      '2026-12-09',
    )
    if (!timeOnly.ok) throw new Error('应通过')
    expect(unlockInput(timeOnly.birth)).toEqual({ year: 1990, month: 5, day: 15 })
    expect(shareOfBirth(dateOnly.birth)).toEqual({ date: '1990-05-15', time: '' })
  })
})

describe('西方站年度报告页：解锁卡', () => {
  it('西方站年度详批不可用时退回 numerology-full（en 与东方站区分）', () => {
    expect(annualUnlockKind('en', true, 'west')).toBe('annual-west')
    expect(annualUnlockKind('es', false, 'west')).toBe('numerology-full')
    expect(annualFallbackKind('en', 'west')).toBe('numerology-full')
    expect(annualFallbackKind('en')).toBe('bazi-full')
  })

  it('判定读取中不渲染解锁卡；按西方站判定挂卡', () => {
    runtime.locale = 'es'
    unlockKind.value = null
    expect(render(<YearlyForecastPage locale="es" copy={ES} />)).not.toContain(
      'data-testid="unlock"',
    )
    unlockKind.value = 'numerology-full'
    const html = render(<YearlyForecastPage locale="es" copy={ES} />)
    expect(html).toContain('data-kind="numerology-full"')
    expect(html).toContain('data-ready="no"')
    const h1 = text(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? '').trim()
    expect(h1).toBe(ES.h1)
  })
})

describe('导流到年度报告页的承接段（annual-report-2027 7.4）', () => {
  const sources: YearlyLeadSource[] = [
    'personal-year',
    'personal-year-number',
    'birth-chart',
    'retrograde-calendar',
    'zodiac-sign',
    'tarot-year-card',
    'tarot-year-lovers',
  ]
  const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1])

  it('en 每类来源各一段，只有一个正文链接，指向 /yearly-forecast，锚文本为年度报告页主词', () => {
    for (const from of sources) {
      const html = renderToStaticMarkup(<YearlyForecastLead from={from} locale="en" />)
      expect(hrefs(html), from).toEqual(['/yearly-forecast'])
      expect(html).toContain(`data-yearly-lead="${from}"`)
      expect(text(html.match(/<a[\s\S]*<\/a>/)?.[0] ?? '')).toContain(YEARLY_FORECAST_TITLES.en)
      // 正文链接：不标区域（docs/seo-internal-linking.md §3），年份由报告年填入
      expect(html).not.toContain('data-link-zone')
      expect(html).not.toMatch(/\{\w+\}/)
    }
  })

  it('es 只有 personal year 与塔罗年度牌（其余来源页没有西语版），链接本语言的 /es/pronostico-anual', () => {
    for (const from of sources) {
      const html = renderToStaticMarkup(<YearlyForecastLead from={from} locale="es" />)
      if (from.startsWith('personal-year') || from.startsWith('tarot-year')) {
        expect(hrefs(html), from).toEqual(['/es/pronostico-anual'])
        expect(text(html)).toContain(YEARLY_FORECAST_TITLES.es)
      } else expect(html, from).toBe('')
    }
  })
})
