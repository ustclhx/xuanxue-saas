import { computeChart } from '@xuanxue/bazi'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BEFORE_JA_ES_EAST_EN, withRelease } from '../../i18n/rollout-fixture.ts'
import { SiteContext } from '../../site/context.tsx'
import { ToolForm } from '../form.tsx'
import { BIRTH_STORAGE_KEY, readFormMemory, writeFormMemory } from '../form-memory.ts'
import { decodeShareInput, encodeShareInput } from '../share.ts'
import { BirthFields } from './birth-fields.tsx'
import {
  defaultBirthValues,
  fromShareInput,
  KO_TRUE_SOLAR_DEFAULT,
  normalizeBirthValues,
  PLACE_IDS,
  readBirthForm,
  toBirthInput,
  toShareInput,
} from './birth-form-state.ts'
import { pageHref } from './common.tsx'
import { conceptPath, DAY_MASTER_PATHS, easternPageOf } from './eastern-routes.ts'
import { lunarDateZh } from './glyphs.ts'
import { baziToolStructuredData, easternPageCopy, easternToolHead } from './head.ts'

const messages = vi.hoisted(() => ({ locale: 'zh-Hant' }))
vi.mock('../../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => messages.locale }
})

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  }
}

const sample = {
  ...defaultBirthValues('zh-Hant'),
  year: '1990',
  month: '5',
  day: '15',
  time: '10:30',
}

function render(node: ReactNode) {
  return renderToString(<SiteContext value="east">{node}</SiteContext>)
}

describe('出生信息表单状态', () => {
  it('换算为引擎输入；不知道时辰时 time 为 null', () => {
    expect(toBirthInput(sample)).toEqual({
      ok: true,
      input: {
        calendar: 'solar',
        year: 1990,
        month: 5,
        day: 15,
        time: { hour: 10, minute: 30 },
        gender: 'male',
        location: { city: 'taipei' },
        trueSolarTime: false,
      },
    })
    const unknown = toBirthInput({ ...sample, unknownTime: true, time: '' })
    expect(unknown.ok && unknown.input.time).toBeNull()
  })

  it('缺少必填项时给出字段级错误，不调用引擎', () => {
    const result = toBirthInput({ ...sample, year: '', time: '' })
    expect(result).toEqual({
      ok: false,
      issues: [
        { field: 'year', code: 'required' },
        { field: 'time', code: 'required' },
      ],
    })
  })

  it('农历带闰月，手选时区带经度', () => {
    const result = toBirthInput({
      ...sample,
      calendar: 'lunar',
      leap: true,
      place: 'other',
      utcOffset: '-300',
      longitude: '-74.0',
    })
    expect(result.ok && result.input).toMatchObject({
      calendar: 'lunar',
      isLeapMonth: true,
      location: { utcOffsetMinutes: -300, longitude: -74 },
    })
  })

  it('双人表单按前缀读取 FormData', () => {
    const data = new FormData()
    data.set('b_calendar', 'lunar')
    data.set('b_gender', 'female')
    data.set('b_year', ' 1992 ')
    data.set('b_unknownTime', 'on')
    data.set('a_year', '1990')
    const values = readBirthForm(data, 'b_')
    expect(values).toMatchObject({
      calendar: 'lunar',
      gender: 'female',
      year: '1992',
      unknownTime: true,
    })
  })

  it('韩语页진태양시默认开启（决策 D5 的单一常量）', () => {
    expect(KO_TRUE_SOLAR_DEFAULT).toBe(true)
    expect(defaultBirthValues('ko').place).toBe('seoul')
  })

  it('默认出生地按语言区分：简体北京、繁体台北、韩语首尔，且排在下拉首位', () => {
    expect(defaultBirthValues('zh-Hans').place).toBe('beijing')
    expect(defaultBirthValues('zh-Hant').place).toBe('taipei')
    expect(defaultBirthValues('ko').place).toBe('seoul')
    for (const locale of ['zh-Hans', 'zh-Hant', 'ko'] as const)
      expect(PLACE_IDS[locale][0]).toBe(defaultBirthValues(locale).place)
  })

  it('简体默认的北京出生地：真太阳时按东经 116.4° 修正，标准时为 UTC+8', () => {
    const values = {
      ...defaultBirthValues('zh-Hans'),
      year: '1995',
      month: '5',
      day: '15',
      time: '10:30',
    }
    const off = toBirthInput(values)
    const on = toBirthInput({ ...values, trueSolar: true })
    if (!off.ok || !on.ok) throw new Error('invalid input')
    expect(off.input.location).toEqual({ city: 'beijing' })
    const plain = computeChart(off.input, { referenceYear: 2026 })
    const solar = computeChart(on.input, { referenceYear: 2026 })
    expect(plain.time.offsetSeconds).toBe(8 * 3600)
    expect(plain.time.trueSolarCorrectionMinutes).toBeNull()
    // 经度差 (116.4074 − 120) × 4 ≈ −14.4 分钟，再加 5 月中旬约 +3.6 分钟的均时差
    const correction = solar.time.trueSolarCorrectionMinutes ?? 0
    expect(correction).toBeGreaterThan(-12)
    expect(correction).toBeLessThan(-9)
    expect(solar.time.trueSolar).toMatchObject({ year: 1995, month: 5, day: 15, hour: 10 })
  })
})

const GUEST = { owner: { status: 'guest' }, mark: '' } as const

describe('跨页保留输入', () => {
  it('八字页保存的输入在紫微页读取后带入表单', () => {
    const storage = memoryStorage()
    // 八字页：访客填写后写入
    writeFormMemory({ ...sample, gender: 'female' }, GUEST, storage)
    // 紫微页：挂载时读取，作为非受控控件的默认值重新渲染
    const restored = normalizeBirthValues(
      readFormMemory(storage)?.values,
      defaultBirthValues('zh-Hant'),
    )
    expect(restored).toMatchObject({ year: '1990', month: '5', day: '15', gender: 'female' })
    const html = render(
      <ToolForm label="出生資料" onSubmit={() => {}}>
        <BirthFields values={restored ?? sample} locale="zh-Hant" />
      </ToolForm>,
    )
    expect(html).toMatch(/name="year"[^>]*value="1990"|value="1990"[^>]*name="year"/)
    // 时间为时 / 分分段（tools/date-field.tsx），提交值在挂载后写入同名隐藏字段
    expect(html).toMatch(/data-part="hour"[^>]*value="10"|value="10"[^>]*data-part="hour"/)
    expect(html).toMatch(/data-part="minute"[^>]*value="30"|value="30"[^>]*data-part="minute"/)
    expect(html).toMatch(/value="female"[^>]*checked|checked[^>]*value="female"/)
  })

  it('存储不可用或内容被篡改时静默失败，不影响使用', () => {
    const throwing = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    expect(readFormMemory(throwing)).toBeNull()
    expect(() => writeFormMemory(sample, GUEST, throwing)).not.toThrow()
    const storage = memoryStorage()
    writeFormMemory({ calendar: 'gregorian' }, GUEST, storage)
    expect(
      normalizeBirthValues(readFormMemory(storage)?.values, defaultBirthValues('zh-Hant')),
    ).toBeNull()
    storage.setItem(BIRTH_STORAGE_KEY, 'not json')
    expect(readFormMemory(storage)).toBeNull()
  })

  it('分享片段往返：单人与带前缀的双人输入', () => {
    const fallback = defaultBirthValues('ko')
    const shared = decodeShareInput(
      encodeShareInput({
        ...toShareInput(sample, 'a_'),
        ...toShareInput({ ...sample, year: '1992' }, 'b_'),
      }),
    )
    expect(shared).not.toBeNull()
    expect(fromShareInput(shared ?? {}, fallback, 'a_')).toEqual(sample)
    expect(fromShareInput(shared ?? {}, fallback, 'b_')?.year).toBe('1992')
    expect(fromShareInput({}, fallback)).toBeNull()
  })
})

describe('出生信息字段', () => {
  it('服务端输出真实 label、fieldset/legend 与字段级错误', () => {
    const html = render(
      <ToolForm label="出生資料" onSubmit={() => {}}>
        <BirthFields
          values={{ ...sample, calendar: 'lunar' }}
          locale="zh-Hant"
          issues={[{ field: 'leapMonth', code: 'leap_month_not_exist' }]}
        />
      </ToolForm>,
    )
    expect(html).toMatch(/<legend[^>]*>曆法<\/legend>/)
    expect(html).toMatch(/<legend[^>]*>性別<\/legend>/)
    expect(html).toMatch(/<legend[^>]*>出生日期<\/legend>/)
    expect(html).toContain('閏月')
    expect(html).toContain('該年沒有這個閏月。')
    expect(html).toContain('不知道出生時辰')
    // 出生地是 @xuanxue/ui 的 Select：服务端直接输出当前选项文字，选项列表在客户端挂载
    expect(html).toMatch(/<button[^>]*role="combobox"[^>]*>[\s\S]*?台北[\s\S]*?<\/button>/)
    expect(html).not.toContain('<option value="taipei"')
    // 进阶选项（真太阳时）默认收起，字段仍在表单里
    expect(html).toMatch(/<details class="[^"]*">/)
    expect(html).toContain('name="trueSolar"')
  })
})

describe('东方站路径', () => {
  it('slug 映射接受 Unicode 与百分号编码，语言不符时不匹配', () => {
    expect(easternPageOf('zh-Hant', '紫微斗數排盤')).toBe('ziwei')
    expect(easternPageOf('zh-Hant', encodeURIComponent('命盤查詢'))).toBe('mingpan')
    expect(easternPageOf('ko', '사주궁합')).toBe('gunghap')
    // 八字排盤 / 만세력主工具页（separate-landing-homepage D1）：三个地址可解析，另一语言的 slug 为 404
    expect(easternPageOf('zh-Hant', '八字排盤')).toBe('bazi')
    expect(easternPageOf('zh-Hans', encodeURIComponent('八字排盘'))).toBe('bazi')
    expect(easternPageOf('ko', '만세력')).toBe('bazi')
    for (const [locale, path] of Object.entries(DAY_MASTER_PATHS)) {
      expect(easternPageOf(locale, encodeURIComponent(path.slice(1)))).toBe('day-master')
      expect(easternPageOf('zh-Hans', path.slice(1))).toBeUndefined()
    }
    expect(easternPageOf('ko', '八字排盤')).toBeUndefined()
    expect(easternPageOf('zh-Hant', '만세력')).toBeUndefined()
    expect(easternPageOf('zh-Hans', '八字排盤')).toBeUndefined()
    expect(pageHref('bazi', 'zh-Hans')).toBe(encodeURI('/zh-hans/八字排盘'))
    expect(pageHref('bazi', 'ko')).toBe(encodeURI('/ko/만세력'))
    expect(easternPageOf('ko', '紫微斗數排盤')).toBeUndefined()
    expect(easternPageOf('en', 'pricing')).toBeUndefined()
  })

  it('概念页路径与农历日期格式', () => {
    expect(conceptPath('zh-Hant', 'luck')).toBe('/八字/大運')
    expect(conceptPath('ko', 'void')).toBe('/사주/공망')
    expect(conceptPath('ko', 'weight')).toBeUndefined()
    expect(lunarDateZh({ year: 1990, month: 4, day: 21, isLeapMonth: false })).toBe('四月廿一')
    expect(lunarDateZh({ year: 2023, month: 2, day: 10, isLeapMonth: true })).toBe('閏二月初十')
  })
})

describe('东方站排盘页 head', () => {
  const languages = (links: ReturnType<typeof easternToolHead>['links']) =>
    links.flatMap((link) => ('hrefLang' in link ? [link.hrefLang] : []))

  // 2026-11-21 发布 ja 与东方站根路径英文：各语言版本互指，x-default 为东方站英文版本；不出现西方站地址
  it('八字排盤 / 八字排盘 / 만세력 / 四柱推命 / bazi-calculator 互指 hreflang；紫微页没有韩语', () => {
    const bazi = easternToolHead(
      { path: '/八字排盤', locale: 'zh-Hant', title: 't', description: 'd' },
      'http://localhost',
    )
    expect(languages(bazi.links)).toEqual(['zh-Hant', 'zh-Hans', 'ko', 'ja', 'en', 'x-default'])
    expect(bazi.links).toContainEqual({
      rel: 'alternate',
      hrefLang: 'zh-Hans',
      href: `https://ganjiday.com${encodeURI('/zh-hans/八字排盘')}`,
    })
    expect(bazi.links).toContainEqual({
      rel: 'alternate',
      hrefLang: 'ko',
      href: `https://ganjiday.com${encodeURI('/ko/만세력')}`,
    })
    expect(bazi.links).toContainEqual({
      rel: 'alternate',
      hrefLang: 'en',
      href: 'https://ganjiday.com/bazi-calculator',
    })
    // x-default 为东方站英文版本；canonical 为编码后的地址、不带结尾斜杠
    const canonicalOf = (head: typeof bazi) =>
      head.links.find((link) => link.rel === 'canonical')?.href ?? ''
    expect(canonicalOf(bazi)).toBe(
      'https://ganjiday.com/zh-hant/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%A4',
    )
    expect(bazi.links).toContainEqual({
      rel: 'alternate',
      hrefLang: 'x-default',
      href: 'https://ganjiday.com/bazi-calculator',
    })
    expect(JSON.stringify(bazi.links)).not.toContain('arcanumber.com')
    // 东方站英文未发布时：不列英文，x-default 为繁中页自身
    const before = withRelease(BEFORE_JA_ES_EAST_EN, () =>
      easternToolHead(
        { path: '/八字排盤', locale: 'zh-Hant', title: 't', description: 'd' },
        'http://localhost',
      ),
    )
    expect(languages(before.links)).toEqual(['zh-Hant', 'zh-Hans', 'ko', 'x-default'])
    expect(before.links).toContainEqual({
      rel: 'alternate',
      hrefLang: 'x-default',
      href: canonicalOf(before),
    })
    const ziwei = easternToolHead(
      { path: '/紫微斗數排盤', locale: 'zh-Hant', title: 't', description: 'd' },
      'http://localhost',
    )
    expect(languages(ziwei.links)).toEqual(['zh-Hant', 'zh-Hans', 'ja', 'en', 'x-default'])
    expect(decodeURI(new URL(canonicalOf(ziwei)).pathname)).toBe('/zh-hant/紫微斗數排盤')
  })

  it.each([
    ['zh-Hant', '/八字排盤', '免費八字排盤｜線上排出四柱八字，看大運流年與喜用神｜干支日'],
    ['zh-Hans', '/八字排盘', '免费八字排盘｜在线生辰八字排盘、大运流年与喜用神解析｜干支日'],
    // 模板 0.17.0：韩文标题加站名超过 60 显示宽度，不再带站名，只用页面标题（标题清单交增长官确认）
    ['ko', '/만세력', null],
  ] as const)(
    '%s 主工具页沿用迁移前首页的 Title（放得下时加站名），输出 WebApplication、面包屑与 FAQPage',
    (locale, path, title) => {
      messages.locale = locale
      try {
        const page = { path, locale, ...easternPageCopy('bazi') }
        const head = easternToolHead(page, 'http://localhost', baziToolStructuredData(page))
        expect(head.meta).toContainEqual({ title: title ?? page.title })
        const canonical = head.links.find((link) => link.rel === 'canonical')?.href
        const data = head.scripts.map((script) => JSON.parse(script.children))
        expect(data.map((item) => item['@type'])).toEqual([
          'WebApplication',
          'BreadcrumbList',
          'FAQPage',
        ])
        // 结构化数据中的地址与 canonical 相同；免费工具
        expect(data[0]).toMatchObject({ url: canonical, inLanguage: locale, offers: { price: 0 } })
        expect(data[1].itemListElement.map((item: { item: string }) => item.item)).toEqual([
          new URL(`https://ganjiday.com/${locale.toLowerCase()}`).href,
          canonical,
        ])
        expect(data[2].mainEntity).toHaveLength(3)
      } finally {
        messages.locale = 'zh-Hant'
      }
    },
  )
})
