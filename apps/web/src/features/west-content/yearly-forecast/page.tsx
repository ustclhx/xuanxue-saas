import { PlaceCombobox } from '@xuanxue/ui/project'
import { useState } from 'react'
import { m } from '../../../paraglide/messages.js'
import { AnnualSample, annualSampleLoader } from '../../east-content/yearly-tool/annual-sample.tsx'
import { fill } from '../../east-content/yearly-tool/copy/types.ts'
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
import { useShareFragment } from '../../tools/use-share-fragment.ts'
import { NATAL_PATHS } from '../natal-chart/paths.ts'
import { type LabeledPlace, placeFromShare, usePlaceField } from '../natal-chart/place-field.tsx'
import { PERSONAL_YEAR_COPY } from '../personal-year/copy.ts'
import { PERSONAL_YEAR_PATHS, personalYearNumberPath } from '../personal-year/paths.ts'
import { RETROGRADE_PATH } from '../retrograde-calendar/paths.ts'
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
 * 延伸阅读（2–5 条，锚文本为各页主词）：personal year 计算器、Life Path；en 另有逆行日历与出生星盘（es 尚无这两页）。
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
  const [errors, setErrors] = useState<FormErrors>({})
  const [values, setValues] = useState({ date: '', time: '' })
  // 分享片段恢复时重新挂载分段输入（非受控），带入默认值
  const [formKey, setFormKey] = useState(0)
  const place = usePlaceField(locale)
  const kind = useAnnualUnlockKind('west')
  const sample = kind === 'annual-west' ? annualSampleLoader(locale, 'annual-west') : null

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
    return true
  }

  const submit = (data: FormData) => {
    const date = String(data.get('date') ?? '')
    const time = String(data.get('time') ?? '')
    setValues({ date, time })
    if (run(date, time, place.place))
      requestAnimationFrame(() =>
        document.getElementById('result')?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
      )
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
      form={formEl}
      result={
        done ? (
          <ForecastResult numbers={done.numbers} birth={done.birth} locale={locale} copy={copy} />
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
        {kind && <ReadingUnlock kind={kind} request={request} />}
        {done && sample && <AnnualSample load={sample} copy={copy.sample} />}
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

export function ForecastResult({
  numbers,
  birth,
  locale,
  copy,
}: {
  numbers: YearlyNumbers
  birth: BirthData
  locale: YearlyForecastLocale
  copy: YearlyForecastCopy
}) {
  const py = PERSONAL_YEAR_COPY[locale]
  const value = numbers.year.value
  // 显示引擎原值（主数 11、22、33 照原样），主题与年份数页按数字根
  const shown = numbers.year.engine.value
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
            aria-label={fill(text.yearRing, { value: String(shown) })}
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
            {shown !== value && <p className={muted}>{py.masterNote(shown, value)}</p>}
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
            return (
              <li
                key={cell.month}
                aria-label={fill(text.monthCell, { month, value: String(cell.engine), keyword })}
                className="flex min-h-18 min-w-0 flex-col items-center justify-center rounded-field bg-surface-2 px-1 py-2 text-center"
              >
                <span aria-hidden="true" className="text-caption text-ink-muted">
                  {month}
                </span>
                <span aria-hidden="true" className="font-bold font-heading text-body text-ink">
                  {cell.engine}
                </span>
                <span aria-hidden="true" className="text-caption text-ink-muted">
                  {keyword}
                </span>
              </li>
            )
          })}
        </ol>
      </ResultBlock>
      {birth.time && birth.place ? null : (
        <p
          role="note"
          data-testid="yearly-forecast-needs-birth"
          className="m-0 rounded-object bg-surface-2 px-6 py-4 text-body text-ink-muted"
        >
          {text.skyNeedsBirth}
        </p>
      )}
    </>
  )
}
