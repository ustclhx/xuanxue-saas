// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BirthProfile } from '../profiles/schema.ts'
import { mainToolHref } from '../tools/tool-href.ts'
import { dateKey, isDailyLocale, referenceDate } from './date.ts'
import { eastDayFacts, eastPersonalFacts, westDayFacts, westPersonalFacts } from './facts.ts'
import { dailyPath } from './routes.ts'
import { EN_RULES } from './rules/en.ts'
import { JA_RULES } from './rules/ja.ts'
import type { EastRules } from './rules/types.ts'
import { ZH_HANT_RULES } from './rules/zh-Hant.ts'
import { panelLocale } from './today.functions.ts'
import { computeTodayPanel } from './today.server.ts'
import { eastPanelCopy, type TodayPanelData, westPanelCopy } from './today.ts'
import { TodayPanel } from './today-panel.tsx'

let locale = 'zh-Hant'
vi.mock('../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => locale }
})
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('./today.functions.ts', async (original) => {
  const actual = await original<typeof import('./today.functions.ts')>()
  return { ...actual, createDailyChatLink: vi.fn() }
})

let root: Root | undefined
let container: HTMLDivElement

async function render(data: TodayPanelData | null, chatAvailable = false) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root?.render(<TodayPanel data={data} slug="u-test" chatAvailable={chatAvailable} />),
  )
}

async function settle() {
  for (let i = 0; i < 20; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
}

afterEach(() => {
  act(() => root?.unmount())
  container?.remove()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const PROFILES = [{ id: 'p1', label: null, relation: 'self', isDefault: true }]

async function eastOk(date = { year: 2026, month: 11, day: 13 }): Promise<TodayPanelData> {
  const engine = await import('@xuanxue/bazi/daily')
  const natal = { dayMaster: 'geng', branches: { year: 'wu', month: 'si', day: 'chen' } } as const
  const day = eastDayFacts(engine, date)
  const personal = eastPersonalFacts(engine, natal, date)
  return {
    state: 'ok',
    site: 'east',
    locale: 'zh-Hant',
    date: dateKey(date),
    profiles: PROFILES,
    selectedId: 'p1',
    natal,
    day,
    personal,
    background: null,
    copy: eastPanelCopy(ZH_HANT_RULES, day, personal),
    toolHref: '/zh-hant#r=x',
  }
}

describe('今日面板四种状态', () => {
  it('没有档案：显示建立档案入口，不显示个人化内容', async () => {
    locale = 'zh-Hant'
    await render({ state: 'empty', date: '2026-11-13' })
    expect(container.textContent).toContain('還沒有出生檔案')
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/app/u-test/profiles')
    expect(container.querySelector('[data-testid="today-panel"]')).toBeNull()
  })

  it('字段缺失：提示补全缺少的字段', async () => {
    locale = 'zh-Hant'
    await render({
      state: 'missing',
      date: '2026-11-13',
      profiles: PROFILES,
      selectedId: 'p1',
      missing: ['gender', 'location'],
    })
    expect(container.textContent).toContain('請補上性別、出生地')
  })

  it('默认档案：显示今日十神与提示；不可用时不显示问 AI', async () => {
    vi.stubEnv('TZ', 'Asia/Taipei')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-13T04:00:00Z'))
    locale = 'zh-Hant'
    const data = await eastOk()
    await render(data)
    const text = container.textContent ?? ''
    if (data.state !== 'ok') throw new Error('expected ok')
    expect(text).toContain(data.copy.tip.theme)
    expect(text).toContain('檔案：本人（庚金日主）')
    expect(text).not.toContain('AI')
    await act(async () => root?.unmount())
    container.remove()
    await render(data, true)
    expect(container.textContent).toContain('把今天帶去問 AI')
  })

  it('spec「本地日期与参考日期不同」：西方站用户仍在前一天时显示前一天的个人日', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    vi.useFakeTimers({ toFake: ['Date'] })
    // 洛杉矶 11-12 22:00；服务端按纽约参考时区（11-13 01:00）算出 11-13
    vi.setSystemTime(new Date('2026-11-13T06:00:00Z'))
    locale = 'en'
    const reference = { year: 2026, month: 11, day: 13 }
    const birth = { year: 1990, month: 5, day: 15 }
    const personal = westPersonalFacts(birth, reference)
    await render({
      state: 'ok',
      site: 'west',
      locale: 'en',
      date: '2026-11-13',
      profiles: PROFILES,
      selectedId: 'p1',
      birth,
      day: westDayFacts(reference),
      personal,
      copy: westPanelCopy(EN_RULES, personal, '2026-11-13'),
      toolHref: '/numerology-calculator#r=x',
    })
    await settle()
    const previous = westPersonalFacts(birth, { year: 2026, month: 11, day: 12 })
    expect(container.textContent).toContain('Today · November 12')
    expect(container.textContent).toContain(
      `${previous.personalDay.value} · ${EN_RULES.number[previous.personalDay.value as 8].keyword}`,
    )
  })
})

/** 面板正文里来自规则表的全部文字（十神提示、关系、宜忌） */
function bodyTexts(panel: Extract<TodayPanelData, { state: 'ok'; site: 'east' }>): string[] {
  const { copy } = panel
  return [
    copy.tip.theme,
    copy.tip.advice,
    copy.tip.caution,
    copy.keyword,
    ...copy.relationLabels,
    ...copy.relationLines,
    ...copy.recommends,
    ...copy.avoids,
  ]
}

function ruleTexts(rules: EastRules): string[] {
  return [
    ...Object.values(rules.tenGod).flatMap((tips) =>
      tips.flatMap((tip) => [tip.theme, tip.advice, tip.caution]),
    ),
    ...Object.values(rules.tenGodKeyword),
    ...Object.values(rules.relation)
      .flat()
      .map((line) => line.replace('{pillar}', '')),
    ...rules.noRelation,
    ...rules.taboo,
  ]
}

/** 繁中规则表里、日语表没有的文字（「祭祀」「沐浴」等两表同形的词条除外）：日语面板一条也不能出现 */
function zhHantOnlyTexts(): Set<string> {
  const ja = new Set(ruleTexts(JA_RULES))
  return new Set(ruleTexts(ZH_HANT_RULES).filter((text) => !ja.has(text)))
}

describe('日语今日面板', () => {
  // 东京出生、出生时间与地点齐全的本人档案
  const JA_PROFILE: BirthProfile = {
    id: '01890000-0000-7000-8000-0000000000a1',
    label: null,
    relation: 'self',
    isDefault: true,
    birth: {
      calendar: 'solar',
      year: 1988,
      month: 4,
      day: 23,
      time: { hour: 14, minute: 30 },
      gender: 'female',
      location: { city: 'tokyo' },
    },
    fullName: null,
    createdAt: '2026-11-14T00:00:00.000Z',
    updatedAt: '2026-11-14T00:00:00.000Z',
  }

  it('正文用日语规则表与日本时间，命式按钮去日语四柱推命，不显示公开每日页入口；本地重算也用日语', async () => {
    // UTC 11-13 15:30：东京已是 11-14 00:30，台北仍是 11-13 23:30
    const now = new Date('2026-11-13T15:30:00Z')
    const jaLocale = panelLocale('east', 'ja')
    expect(jaLocale).toBe('ja')
    expect(dateKey(referenceDate(jaLocale, now))).toBe('2026-11-14')
    // 日语没有公开每日页，面板语言也不能让它出现
    expect(isDailyLocale('ja')).toBe(false)
    expect(dailyPath('ja')).toBeUndefined()

    const data = await computeTodayPanel([JA_PROFILE], {
      site: 'east',
      locale: jaLocale,
      date: referenceDate(jaLocale, now),
    })
    if (data.state !== 'ok' || data.site !== 'east') throw new Error('expected east ok')
    expect(data.locale).toBe('ja')
    expect(data.date).toBe('2026-11-14')
    expect(data.copy).toEqual(eastPanelCopy(JA_RULES, data.day, data.personal))
    const zh = zhHantOnlyTexts()
    for (const text of bodyTexts(data)) expect(zh.has(text), text).toBe(false)
    expect(data.toolHref.startsWith(`${mainToolHref('ja')}#r=`)).toBe(true)
    expect(decodeURI(mainToolHref('ja'))).toBe('/ja/四柱推命')

    // 浏览器在台北（本地仍是 11-13）：本地重算的正文同样来自日语规则表
    vi.stubEnv('TZ', 'Asia/Taipei')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    locale = 'ja'
    await render(data)
    await settle()
    const text = container.textContent ?? ''
    const local = { year: 2026, month: 11, day: 13 }
    const engine = await import('@xuanxue/bazi/daily')
    const day = eastDayFacts(engine, local)
    const personal = eastPersonalFacts(engine, data.natal, local)
    const recomputed = eastPanelCopy(JA_RULES, day, personal)
    expect(text).toContain(recomputed.tip.theme)
    for (const line of recomputed.relationLines) expect(text).toContain(line)
    for (const term of [...recomputed.recommends, ...recomputed.avoids])
      expect(text).toContain(term)
    for (const zhText of zh) if (zhText.length > 4) expect(text).not.toContain(zhText)

    const hrefs = [...container.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '')
    expect(hrefs).toContain(data.toolHref)
    expect(hrefs.some((href) => decodeURI(href).includes('運勢'))).toBe(false)
    expect(hrefs.every((href) => !href.startsWith('/zh-hant'))).toBe(true)
  })
})
