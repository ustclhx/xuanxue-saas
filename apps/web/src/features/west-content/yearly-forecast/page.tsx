import { FactTable, PlaceCombobox } from '@xuanxue/ui/project'
import { useRef, useState } from 'react'
import { m } from '../../../paraglide/messages.js'
import {
  AnnualSample,
  annualSampleLoader,
  useSampleOpen,
} from '../../east-content/yearly-tool/annual-sample.tsx'
import { fill } from '../../east-content/yearly-tool/copy/types.ts'
import { westPlanetName, westSignName } from '../../readings/annual-west-data.ts'
import { ReadingUnlock, type UnlockRequest } from '../../readings/unlock-card.tsx'
import { useAnnualUnlockKind } from '../../readings/use-annual-unlock-kind.ts'
import { Breadcrumb } from '../../tools/breadcrumb.tsx'
import { DateField, TimeField } from '../../tools/date-field.tsx'
import { SubmitButton, ToolForm } from '../../tools/form.tsx'
import { ReadingSlots } from '../../tools/reading-slots.tsx'
import { ResultBlock } from '../../tools/result-block.tsx'
import { ToolArticle } from '../../tools/tool-article.tsx'
import { toolHref } from '../../tools/tool-href.ts'
import type { ToolLink } from '../../tools/tool-links.tsx'
import { ToolPage } from '../../tools/tool-page.tsx'
import { scrollToResult } from '../../tools/unlock-return.ts'
import { useShareFragment } from '../../tools/use-share-fragment.ts'
import { useInitialViewerState } from '../../workspace/viewer-store.ts'
import { ordinal } from '../natal-chart/model.ts'
import { NATAL_PATHS } from '../natal-chart/paths.ts'
import { type LabeledPlace, placeFromShare, usePlaceField } from '../natal-chart/place-field.tsx'
import { PERSONAL_YEAR_COPY } from '../personal-year/copy.ts'
import { PERSONAL_YEAR_PATHS, personalYearNumberPath } from '../personal-year/paths.ts'
import { RETROGRADE_PATH } from '../retrograde-calendar/paths.ts'
import { TAROT_YEAR_PATHS } from '../tarot-year/paths.ts'
import type { YearlyForecastCopy } from './copy/types.ts'
import {
  type BirthData,
  type FormErrors,
  parseForecastForm,
  shareOfBirth,
  unlockInput,
} from './form.ts'
import { type YearlyNumbers, yearlyNumbers } from './model.ts'
import { YEARLY_FORECAST_YEAR, type YearlyForecastLocale } from './paths.ts'
import type { ForecastSky } from './transits.ts'

const caption = 'm-0 text-caption text-ink-subtle'
const muted = 'm-0 max-w-180 text-body text-ink-muted'
const inlineLink =
  'inline-flex min-h-11 items-center text-body text-brand-ink underline underline-offset-4 hover:decoration-2'

const LIFE_PATH_PATHS: Readonly<Record<YearlyForecastLocale, string>> = {
  en: '/life-path-number',
  es: '/numero-de-vida',
}

/** 访客当地日期 `YYYY-MM-DD`：出生日期不能晚于今天 */
function todayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/**
 * 延伸阅读（2–5 条，锚文本为各页主词）：personal year 计算器、塔罗年度牌计算器、Life Path；en 另有逆行日历与出生星盘（es 尚无这两页）。
 */
function relatedLinks(locale: YearlyForecastLocale): ToolLink[] {
  const href = (path: string) => toolHref(path, locale)
  const links: ToolLink[] = [
    {
      href: href(PERSONAL_YEAR_PATHS[locale]),
      title: locale === 'en' ? 'Personal Year Calculator' : 'Calculadora del año personal',
      target: 'personal-year',
    },
    {
      href: href(TAROT_YEAR_PATHS[locale]),
      title: locale === 'en' ? 'Tarot Year Card Calculator' : 'Calculadora del arcano del año',
      target: 'tarot-year-card',
    },
    {
      href: href(LIFE_PATH_PATHS[locale]),
      title: locale === 'en' ? 'Life Path Number calculator' : 'Calculadora del número de vida',
      target: 'life-path',
    },
  ]
  if (locale === 'en')
    links.push(
      {
        href: href(RETROGRADE_PATH),
        title: 'Mercury retrograde calendar',
        target: 'retrograde-calendar',
      },
      {
        href: href(NATAL_PATHS['birth-chart']),
        title: 'Birth chart calculator',
        target: 'birth-chart',
      },
    )
  return links
}

type Phase =
  | { readonly name: 'idle' }
  | { readonly name: 'done'; readonly birth: BirthData; readonly numbers: YearlyNumbers }

/** 行运块：没填出生时间与地点时为 null（显示补填提示） */
export type SkyState =
  | null
  | { readonly name: 'loading' }
  | { readonly name: 'failed' }
  | { readonly name: 'done'; readonly sky: ForecastSky }

// 星历引擎（含行运与宫头计算）只在填了出生时间与地点时按需加载，不进首屏脚本
let skyPromise: Promise<typeof import('./transits.ts')> | null = null
function loadSky() {
  skyPromise ??= import('./transits.ts').catch((error: unknown) => {
    skyPromise = null
    throw error
  })
  return skyPromise
}

/**
 * 西方站年度报告页（annual-report-2027 design 决策 7，specs/numerology-pages「西方站年度报告页」）：
 * 版式沿用东方站流年页（ToolPage：面包屑、H1、导语、表单 → 结果 → 解锁卡与示例 → 长文 → FAQ → 内链），不新增样式。
 * 只填生日即在浏览器算出报告年的个人年与 12 个个人月；填了出生时间与地点再出行运落宫与水逆窗口。
 * 解锁卡挂 annual-west，不可用时退回 numerology-full（服务端判定；登录 / 支付回跳时整页固定为令牌里的类型）。
 */
export function YearlyForecastPage({
  locale,
  copy,
}: {
  locale: YearlyForecastLocale
  copy: YearlyForecastCopy
}) {
  const [phase, setPhase] = useState<Phase>({ name: 'idle' })
  const [sky, setSky] = useState<SkyState>(null)
  // 连续提交时只采用最后一次的行运结果
  const skyRun = useRef(0)
  const [errors, setErrors] = useState<FormErrors>({})
  const [values, setValues] = useState({ date: '', time: '' })
  // 分享片段恢复时重新挂载分段输入（非受控），带入默认值
  const [formKey, setFormKey] = useState(0)
  const place = usePlaceField(locale)
  // 顶层挂载期即固定页面初始身份三态，避免年度判定异步完成后才挂载的解锁卡吞并中途登录的账号
  const initialViewer = useInitialViewerState()
  const kind = useAnnualUnlockKind('west')
  const sample = kind === 'annual-west' ? annualSampleLoader(locale, 'annual-west') : null
  const onSampleOpen = useSampleOpen('annual-west')

  const run = (date: string, time: string, chosen: LabeledPlace | null) => {
    const parsed = parseForecastForm({ date, time, place: chosen }, todayKey())
    if (!parsed.ok) {
      setErrors(parsed.errors)
      return false
    }
    const numbers = yearlyNumbers(parsed.birth)
    if (!numbers) {
      setErrors({ date: 'date' })
      return false
    }
    setErrors({})
    setPhase({ name: 'done', birth: parsed.birth, numbers })
    const { birth } = parsed
    const ticket = ++skyRun.current
    const { time: clock, place: where } = birth
    if (!clock || !where) {
      setSky(null)
      return true
    }
    setSky({ name: 'loading' })
    loadSky()
      .then((engine) => engine.forecastSky(birth, clock, where, YEARLY_FORECAST_YEAR))
      .then(
        (result) => {
          if (ticket === skyRun.current) setSky({ name: 'done', sky: result })
        },
        () => {
          if (ticket === skyRun.current) setSky({ name: 'failed' })
        },
      )
    return true
  }

  const submit = (data: FormData) => {
    const date = String(data.get('date') ?? '')
    const time = String(data.get('time') ?? '')
    setValues({ date, time })
    if (run(date, time, place.place)) requestAnimationFrame(() => scrollToResult())
  }

  // 分享链接与登录 / 支付回跳（`#r=`）：恢复日期、时间与出生地并直接出结果；无效链接不改表单
  useShareFragment((shared) => {
    const date = typeof shared.date === 'string' ? shared.date : ''
    const time = typeof shared.time === 'string' ? shared.time : ''
    const chosen = placeFromShare(shared)
    if (!parseForecastForm({ date, time, place: chosen }, todayKey()).ok) return
    setValues({ date, time })
    setFormKey((key) => key + 1)
    place.restore(chosen)
    run(date, time, chosen)
  })

  const done = phase.name === 'done' ? phase : null
  const request: UnlockRequest | null = done && kind ? unlockRequest(kind, done.birth) : null
  const formEl = (
    <ToolForm key={formKey} label={copy.form.label} onSubmit={submit}>
      <DateField
        label={copy.form.date}
        name="date"
        defaultValue={values.date}
        required
        error={errors.date ? copy.form.errors[errors.date] : undefined}
      />
      <TimeField
        label={copy.form.time}
        name="time"
        defaultValue={values.time}
        error={errors.time ? copy.form.errors.time : undefined}
      />
      <PlaceCombobox
        className="col-span-full"
        label={copy.form.place}
        placeholder={copy.form.placePlaceholder}
        items={place.items}
        value={place.selected?.value ?? ''}
        onValueChange={place.onPick}
        onQueryChange={place.onQueryChange}
        emptyText={
          place.query.trim().length < 2
            ? copy.form.placeTypeMore
            : place.status === 'loading'
              ? copy.form.placeLoading
              : place.status === 'none'
                ? copy.form.placeNone
                : place.status === 'failed'
                  ? copy.form.placeFailed
                  : copy.form.placeTypeMore
        }
        hint={copy.form.optionalHint}
        clearLabel={copy.form.placeClear}
      />
      <div className="col-span-full flex flex-col gap-3 sm:flex-row-reverse sm:items-center sm:justify-end sm:gap-6">
        <p className={caption}>{copy.form.browserNote}</p>
        <SubmitButton>{copy.form.submit}</SubmitButton>
      </div>
    </ToolForm>
  )

  return (
    <ToolPage
      tool="yearly-forecast"
      breadcrumb={
        <Breadcrumb
          items={[
            { name: m.marketing_nav_home(), href: toolHref('/', locale) },
            { name: copy.crumb },
          ]}
        />
      }
      title={copy.h1}
      intro={<p className="m-0">{copy.intro}</p>}
      succeeded={done !== null}
      form={formEl}
      result={
        done ? (
          <ForecastResult numbers={done.numbers} sky={sky} locale={locale} copy={copy} />
        ) : null
      }
      links={relatedLinks(locale)}
      linksTitle={copy.linksTitle}
      article={<ToolArticle title={copy.article.title} sections={copy.article.sections} />}
      faq={copy.faq.map((item) => ({ question: item.q, answer: item.a }))}
    >
      {/* 详批入口在免费结果之后：结果出现后才带请求；判定读取中不渲染，免得先挂数字命理详批再换 */}
      <ReadingSlots tool="yearly-forecast">
        {done && kind && (
          <p data-testid="yearly-forecast-unlock-lead" className={muted}>
            {kind === 'annual-west' ? copy.result.unlockLeadAnnual : copy.result.unlockLead}
          </p>
        )}
        {kind && <ReadingUnlock kind={kind} request={request} initialViewer={initialViewer} />}
        {done && sample && <AnnualSample load={sample} copy={copy.sample} onOpen={onSampleOpen} />}
      </ReadingSlots>
    </ToolPage>
  )
}

/**
 * 解锁请求：数字命理详批只收出生日期；年度详批另带可选的出生时间与出生地（服务端复算行运，不采用浏览器结果）。
 * 分享片段两者相同，回跳后整页恢复。
 */
function unlockRequest(kind: string, birth: BirthData): UnlockRequest {
  return {
    input:
      kind === 'annual-west'
        ? unlockInput(birth)
        : { year: birth.year, month: birth.month, day: birth.day },
    share: shareOfBirth(birth),
  }
}

/** 主数写成「主数/约简数」（22/4、11/2），其余只写数字本身 */
export function numberLabel(engine: number, root: number): string {
  return engine === root ? String(root) : `${engine}/${root}`
}

export function ForecastResult({
  numbers,
  sky,
  locale,
  copy,
}: {
  numbers: YearlyNumbers
  sky: SkyState
  locale: YearlyForecastLocale
  copy: YearlyForecastCopy
}) {
  const py = PERSONAL_YEAR_COPY[locale]
  const value = numbers.year.value
  // 主数写成「22/4」（主数/约简数，与付费报告的主数一致），主题、说明与年份数页按约简数
  const engine = numbers.year.engine.value
  const shown = numberLabel(engine, value)
  const text = copy.result
  return (
    <>
      <ResultBlock
        id="personal-year"
        index={1}
        title={fill(text.yearTitle, { year: String(YEARLY_FORECAST_YEAR) })}
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-8">
          <span
            role="img"
            aria-label={
              engine === value
                ? fill(text.yearRing, { value: shown })
                : fill(text.yearRingMaster, { master: String(engine), value: String(value) })
            }
            className="font-bold font-heading text-display text-ink"
            data-testid="yearly-forecast-year"
          >
            <span aria-hidden="true">{shown}</span>
          </span>
          <div className="flex flex-col gap-2">
            <p className="m-0 font-heading text-ink text-subtitle">
              {fill(text.yearTheme, { theme: py.theme[value] })}
            </p>
            <p className={muted}>{py.summary[value]}</p>
            {engine !== value && (
              <p className={muted} data-testid="yearly-forecast-master-note">
                {fill(text.yearMasterNote, {
                  label: shown,
                  master: String(engine),
                  value: String(value),
                })}
              </p>
            )}
            <a
              href={toolHref(personalYearNumberPath(locale, value), locale)}
              className={inlineLink}
            >
              {py.readAbout(value)}
            </a>
          </div>
        </div>
      </ResultBlock>
      <ResultBlock
        id="personal-months"
        index={2}
        title={text.monthsTitle}
        description={text.monthsLead}
      >
        <ol
          className="m-0 grid list-none grid-cols-3 gap-2 p-0 sm:grid-cols-4 lg:grid-cols-6"
          data-testid="yearly-forecast-months"
        >
          {numbers.months.map((cell) => {
            const month = py.months[cell.month - 1] ?? String(cell.month)
            const keyword = py.keyword[cell.value]
            const label = numberLabel(cell.engine, cell.value)
            return (
              <li
                key={cell.month}
                aria-label={
                  cell.engine === cell.value
                    ? fill(text.monthCell, { month, value: label, keyword })
                    : fill(text.monthCellMaster, {
                        month,
                        master: String(cell.engine),
                        value: String(cell.value),
                        keyword,
                      })
                }
                className="flex min-h-18 min-w-0 flex-col items-center justify-center rounded-field bg-surface-2 px-1 py-2 text-center"
              >
                <span aria-hidden="true" className="text-caption text-ink-muted">
                  {month}
                </span>
                <span aria-hidden="true" className="font-bold font-heading text-body text-ink">
                  {label}
                </span>
                <span aria-hidden="true" className="text-caption text-ink-muted">
                  {keyword}
                </span>
              </li>
            )
          })}
        </ol>
        {numbers.months.some((cell) => cell.engine !== cell.value) && (
          <p className={caption} data-testid="yearly-forecast-months-master">
            {text.monthsMasterNote}
          </p>
        )}
      </ResultBlock>
      <SkyBlocks sky={sky} locale={locale} copy={copy} />
    </>
  )
}

const note = 'm-0 rounded-object bg-surface-2 px-6 py-4 text-body text-ink-muted'

/**
 * 行运块（annual-report-2027 specs/numerology-pages）：填了出生时间与地点才计算；
 * 版式同东方站流年页的紫微块（ResultBlock + FactTable，没有时辰时的提示条）。
 * 日期按访客设备时区写出（结果只在浏览器算，不参与预渲染），宫位为本命宫。
 */
function SkyBlocks({
  sky,
  locale,
  copy,
}: {
  sky: SkyState
  locale: YearlyForecastLocale
  copy: YearlyForecastCopy
}) {
  const text = copy.result
  if (!sky)
    return (
      <p role="note" data-testid="yearly-forecast-needs-birth" className={note}>
        {text.skyNeedsBirth}
      </p>
    )
  if (sky.name === 'loading')
    return (
      <p role="status" className={note}>
        {text.loading}
      </p>
    )
  if (sky.name === 'failed')
    return (
      <p role="alert" className={note}>
        {text.engineFailed}
      </p>
    )
  const { transits, highLatitudeFallback } = sky.sky
  const day = dayFormatter(locale)
  const house = (n: number) => (locale === 'en' ? ordinal(n) : String(n))
  const arrow = (items: readonly string[]) => items.join(' → ')
  const planetRows = transits.planets.flatMap(({ planet, segments }) =>
    segments.map((segment, i) => {
      const dates =
        segment.enteredInYear && segment.leftInYear
          ? fill(text.dateRange, { from: day(segment.startMs), to: day(segment.endMs) })
          : segment.enteredInYear
            ? fill(text.fromDate, { date: day(segment.startMs) })
            : segment.leftInYear
              ? fill(text.untilDate, { date: day(segment.endMs) })
              : text.allYear
      return {
        key: `${planet}-${i}`,
        planet: westPlanetName(locale, planet),
        sign: westSignName(locale, segment.sign),
        dates,
        // 逆行退回的说明在手机一栏布局里另起一行（值不折行）
        back: segment.enteredInYear && segment.enteredRetrograde,
        houses: arrow((segment.houses ?? []).map(house)),
      }
    }),
  )
  const retroRows = transits.mercuryRetrogrades.map((period) => ({
    key: String(period.startMs),
    dates: fill(text.dateRange, { from: day(period.startMs), to: day(period.endMs) }),
    signs: arrow(period.signs.map((sign) => westSignName(locale, sign))),
    houses: period.houses
      ? arrow(
          period.houses.start === period.houses.end
            ? [house(period.houses.start)]
            : [house(period.houses.start), house(period.houses.end)],
        )
      : '',
  }))
  return (
    <>
      <ResultBlock id="transits" index={3} title={text.skyTitle} description={text.skyLead}>
        <FactTable
          caption={text.skyTitle}
          narrow
          stack="single"
          rows={planetRows}
          rowKey={(row) => row.key}
          columns={[
            { key: 'planet', header: text.skyCols[0], cell: (row) => row.planet, kind: 'key' },
            { key: 'sign', header: text.skyCols[1], cell: (row) => row.sign, stacked: 'label' },
            {
              key: 'dates',
              header: text.skyCols[2],
              cell: (row) =>
                row.back ? (
                  <>
                    {row.dates} <span className="max-sm:block">{text.backByRetrograde}</span>
                  </>
                ) : (
                  row.dates
                ),
              stacked: 'label',
            },
            { key: 'houses', header: text.skyCols[3], cell: (row) => row.houses, stacked: 'label' },
          ]}
        />
      </ResultBlock>
      <ResultBlock
        id="mercury-retrograde"
        index={4}
        title={text.retroTitle}
        description={text.retroLead}
      >
        <FactTable
          caption={text.retroTitle}
          narrow
          stack="single"
          rows={retroRows}
          rowKey={(row) => row.key}
          columns={[
            { key: 'dates', header: text.retroCols[0], cell: (row) => row.dates, kind: 'key' },
            { key: 'signs', header: text.retroCols[1], cell: (row) => row.signs, stacked: 'label' },
            {
              key: 'houses',
              header: text.retroCols[2],
              cell: (row) => row.houses,
              stacked: 'label',
            },
          ]}
        />
        <p className={caption}>{highLatitudeFallback ? text.skyNoteHighLatitude : text.skyNote}</p>
      </ResultBlock>
    </>
  )
}

/** 「July 29」「29 de julio」；不在报告年的日期（跨年的水逆）补上年份 */
function dayFormatter(locale: YearlyForecastLocale) {
  const short = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric' })
  const long = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long', day: 'numeric' })
  return (ms: number) =>
    (new Date(ms).getFullYear() === YEARLY_FORECAST_YEAR ? short : long).format(ms)
}
