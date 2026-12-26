import { cn, Select, SelectContent, SelectItem, SelectTrigger } from '@xuanxue/ui'
import { PageWidth } from '@xuanxue/ui/project'
import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react'
import { MarketingShell } from '../../marketing/marketing-shell.tsx'
import { secondaryButton } from '../../readings/buttons.ts'
import { ToolContext, useTool } from '../../tools/context.tsx'
import { Disclaimer } from '../../tools/disclaimer.tsx'
import { ToolFaq } from '../../tools/faq.tsx'
import { FieldError, fieldControl, fieldLabel, SubmitButton, ToolForm } from '../../tools/form.tsx'
import { useToolEvents } from '../../tools/use-tool-events.ts'
import { PERSONAL_YEAR_COPY } from '../personal-year/copy.ts'
import {
  caption,
  Header,
  h2,
  h3,
  ProseSection,
  Related,
  YEAR_OPTIONS,
} from '../personal-year/parts.tsx'
import { YearlyForecastLead } from '../yearly-forecast/lead.tsx'
import { neighborCard, stepText, wrongFields, type YearCardResult, yearCardOf } from './calc.ts'
import { TAROT_YEAR_COPY } from './copy.ts'
import type { TarotYearPayload, YearCard } from './page.functions.ts'

/**
 * 塔罗年度牌计算器（设计稿 docs/design/prototypes/tarot-year-card）。
 * 结果只给通行算法的一张主牌，Destiny Matrix 算出的牌不同时另有一行，点开跳到下方查牌区的对应解读。
 * 查牌区 22 段解读全部由服务端输出，未选中的用 `hidden` 收起；切牌只改页内状态，不改网址，也不改主结果。
 * 生日只在浏览器本地计算（calc.ts），不发往服务器。
 */

/** 查牌区初次显示的牌：The Lovers */
const FIRST_CARD = 6
const MATRIX_NAME = 'Destiny Matrix'

const cardTitle = (card: YearCard) => `${card.n} · ${card.name}`

const textButton =
  'inline-flex min-h-11 items-center self-start text-left text-body text-brand-ink underline underline-offset-4 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2'

/** 年份快捷键与查牌区翻页键：站内次按钮，左右留白收窄以便与下拉同排 */
const sideButton = cn(secondaryButton, 'gap-1.5 px-4')

interface Option {
  readonly value: string
  readonly label: string
}

/** 受控下拉：换值时不重新挂载，键盘焦点留在原处 */
function Picker({
  options,
  value,
  onChange,
  placeholder,
  triggerRef,
  ...trigger
}: {
  options: readonly Option[]
  value: string
  onChange: (value: string) => void
  placeholder: string
  triggerRef?: RefObject<HTMLButtonElement | null>
  id?: string
  'aria-label'?: string
  'aria-invalid'?: true | undefined
  'aria-describedby'?: string | undefined
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        ref={triggerRef}
        placeholder={placeholder}
        valueLabel={options.find((option) => option.value === value)?.label}
        className={cn(fieldControl, 'justify-between')}
        {...trigger}
      />
      <SelectContent>
        {options.map((option, index) => (
          <SelectItem key={option.value} index={index} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const YEARS: readonly Option[] = YEAR_OPTIONS.map((year) => ({ value: year, label: year }))
const NO_ERROR = { month: false, day: false }

/** 生日与年份表单；报错只标出错的那一项，焦点移到第一个出错的控件 */
function YearCardForm({
  payload,
  onResult,
}: {
  payload: TarotYearPayload
  onResult: (result: YearCardResult | null) => void
}) {
  const { locale } = payload
  const copy = TAROT_YEAR_COPY[locale]
  const fields = PERSONAL_YEAR_COPY[locale]
  const monthRef = useRef<HTMLButtonElement>(null)
  const dayRef = useRef<HTMLInputElement>(null)
  const [month, setMonth] = useState('')
  const [year, setYear] = useState(String(payload.year))
  const [wrong, setWrong] = useState(NO_ERROR)
  const ids = { month: useId(), year: useId(), help: useId(), date: useId(), target: useId() }
  const invalid = wrong.month || wrong.day
  // 快捷按钮在构建期目标年份与前一年之间来回切换
  const quickYear = String(year === String(payload.year) ? payload.year - 1 : payload.year)

  const submit = () => {
    const raw = dayRef.current?.value.trim() ?? ''
    const input = { month: Number(month), day: /^\d{1,2}$/.test(raw) ? Number(raw) : Number.NaN }
    const next = wrongFields(input)
    setWrong(next)
    onResult(yearCardOf({ ...input, year: Number(year) }, locale === 'es'))
    if (next.month) monthRef.current?.focus()
    else if (next.day) dayRef.current?.focus()
  }

  return (
    <ToolForm label={fields.formLabel} onSubmit={submit}>
      <fieldset
        aria-labelledby={ids.date}
        className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0"
      >
        <legend id={ids.date} className={cn('mb-1.5 p-0 font-bold', fieldLabel)}>
          {copy.dateLegend}
        </legend>
        <div className="grid grid-cols-5 gap-2">
          <div className="col-span-3 flex min-w-0 flex-col gap-1.5">
            <label htmlFor={ids.month} className={fieldLabel}>
              {fields.monthLabel}
            </label>
            <Picker
              id={ids.month}
              triggerRef={monthRef}
              placeholder={fields.monthLabel}
              options={fields.months.map((label, i) => ({ value: String(i + 1), label }))}
              value={month}
              onChange={setMonth}
              aria-invalid={wrong.month || undefined}
              aria-describedby={ids.help}
            />
          </div>
          <label className={cn('col-span-2 flex min-w-0 flex-col gap-1.5', fieldLabel)}>
            {fields.dayLabel}
            <input
              ref={dayRef}
              name="day"
              inputMode="numeric"
              autoComplete="off"
              maxLength={2}
              placeholder={copy.dayPlaceholder}
              className={fieldControl}
              aria-invalid={wrong.day || undefined}
              aria-describedby={ids.help}
            />
          </label>
        </div>
        <div id={ids.help}>
          {invalid ? (
            <FieldError error={copy.dateError} alert />
          ) : (
            <p className={caption}>{fields.monthDayHint}</p>
          )}
        </div>
      </fieldset>
      <fieldset
        aria-labelledby={ids.target}
        className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0"
      >
        <legend id={ids.target} className={cn('mb-1.5 p-0 font-bold', fieldLabel)}>
          {copy.yearLegend}
        </legend>
        <label htmlFor={ids.year} className={fieldLabel}>
          {fields.yearLabel}
        </label>
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <Picker
              id={ids.year}
              placeholder={fields.yearLabel}
              options={YEARS}
              value={year}
              onChange={setYear}
            />
          </div>
          <button type="button" className={sideButton} onClick={() => setYear(quickYear)}>
            {quickYear}
          </button>
        </div>
        <p className={caption}>{copy.yearHint}</p>
      </fieldset>
      <div className="col-span-full flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className={caption}>{copy.privacyHint}</p>
        <SubmitButton className="sm:min-w-0">{copy.calculate}</SubmitButton>
      </div>
    </ToolForm>
  )
}

function Result({
  result,
  payload,
  onMatrix,
}: {
  result: YearCardResult
  payload: TarotYearPayload
  onMatrix: (card: number) => void
}) {
  const { locale, cards } = payload
  const headingId = useId()
  const section = useRef<HTMLElement>(null)
  // 每次算出结果都滚到看得见的位置；已在视口内时不动
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在结果变化时滚动
  useEffect(() => {
    // 用花括号，不返回 scrollIntoView 的结果：新版浏览器返回 Promise，React 会当成清理函数去调用而报错
    section.current?.scrollIntoView({ block: 'nearest' })
  }, [result])
  const card = cards[result.tarot.card - 1]
  const matrix = cards[result.matrix.card - 1]
  if (!card || !matrix) return null
  return (
    <section ref={section} aria-labelledby={headingId} className="flex min-w-0 flex-col gap-6">
      {/* 手机：左牌图、右标题，算式与解读在下方通栏；桌面：全部排在牌图右侧（同一份内容，只用浮动换位置） */}
      <div className="flow-root max-w-190 rounded-object bg-surface p-6 sm:p-8">
        <img
          src={card.image.small}
          srcSet={`${card.image.small} 240w, ${card.image.large} 480w`}
          sizes="(min-width: 640px) 128px, 80px"
          alt={card.name}
          width={240}
          height={416}
          decoding="async"
          className="float-left mr-4 h-auto w-20 rounded-field sm:mr-6 sm:w-32"
        />
        {/* 手机上与 80px 宽的牌图等高（牌图 240 × 416），标题竖直居中 */}
        <div className="flex min-h-35 flex-col justify-center sm:min-h-0">
          <p className="m-0 text-body text-ink-muted tabular-nums">
            {TAROT_YEAR_COPY[locale].resultLine(result.year, card.n)}
          </p>
          <h2 id={headingId} className={h2}>
            {card.name}
          </h2>
        </div>
        <div className="clear-left flex flex-col gap-3 pt-4 sm:clear-none">
          <ol className="m-0 flex list-none flex-col divide-y divide-line p-0 text-body text-ink tabular-nums">
            {result.tarot.steps.map((step) => (
              <li key={stepText(step)} className="py-1.5">
                {stepText(step)}
              </li>
            ))}
          </ol>
          <p className="m-0 text-body text-ink">{card.summary}</p>
          {matrix.n !== card.n && (
            <button type="button" onClick={() => onMatrix(matrix.n)} className={textButton}>
              <span>
                {`${MATRIX_NAME} · ${matrix.n} ${matrix.name}`}
                <span aria-hidden="true">&nbsp;→</span>
              </span>
            </button>
          )}
        </div>
      </div>
      <YearlyForecastLead from="tarot-year-card" locale={locale} />
    </section>
  )
}

/** 查牌区：选择器加上一张、下一张；22 段解读都在网页里 */
function CardBrowser({
  payload,
  picked,
  mine,
  onPick,
  headingRef,
}: {
  payload: TarotYearPayload
  picked: number
  /** 个人结果的牌号；没有结果时为 undefined */
  mine: number | undefined
  onPick: (card: number) => void
  headingRef: RefObject<HTMLHeadingElement | null>
}) {
  const { cards, locale } = payload
  const copy = TAROT_YEAR_COPY[locale]
  const headingId = useId()
  const picker = useRef<HTMLButtonElement>(null)
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 max-w-190 flex-col gap-4">
      <h2
        ref={headingRef}
        id={headingId}
        tabIndex={-1}
        className={cn(h2, 'scroll-mt-6 focus-visible:outline-none')}
      >
        {copy.cardsTitle}
      </h2>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="min-w-0 flex-1">
          <Picker
            triggerRef={picker}
            aria-label={copy.cardsLabel}
            placeholder={copy.cardsLabel}
            options={cards.map((card) => ({ value: String(card.n), label: cardTitle(card) }))}
            value={String(picked)}
            onChange={(value) => onPick(Number(value))}
          />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button
            type="button"
            className={sideButton}
            onClick={() => onPick(neighborCard(picked, -1))}
          >
            <span aria-hidden="true">←</span>
            {copy.previous}
          </button>
          <button
            type="button"
            className={sideButton}
            onClick={() => onPick(neighborCard(picked, 1))}
          >
            {copy.next}
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </div>
      <div aria-live="polite">
        {cards.map((card) => (
          <article key={card.n} data-year-card={card.n} hidden={card.n !== picked}>
            <h3 className={h3}>{cardTitle(card)}</h3>
            <p className="m-0 mt-1 max-w-180 text-body text-ink-muted">
              <strong className="font-medium text-ink">{card.theme}.</strong> {card.reading}
            </p>
          </article>
        ))}
      </div>
      {mine !== undefined && mine !== picked && (
        <button
          type="button"
          className={textButton}
          onClick={() => {
            onPick(mine)
            // 按钮随即消失，焦点交给选择器
            picker.current?.focus()
          }}
        >
          {copy.backToMine}
        </button>
      )}
    </section>
  )
}

function Body({ payload }: { payload: TarotYearPayload }) {
  const { locale } = payload
  const fields = PERSONAL_YEAR_COPY[locale]
  const { track } = useTool()
  const browse = useRef<HTMLHeadingElement>(null)
  const [result, setResult] = useState<YearCardResult | null>(null)
  const [picked, setPicked] = useState(FIRST_CARD)
  const [lovers, ...sections] = payload.sections

  const show = (found: YearCardResult | null) => {
    setResult(found)
    if (!found) return
    setPicked(found.tarot.card)
    track('result_view')
  }

  const openReading = (card: number) => {
    setPicked(card)
    browse.current?.focus({ preventScroll: true })
    browse.current?.scrollIntoView({ block: 'start' })
  }

  return (
    <>
      <Header payload={payload} current={payload.heading} />
      <YearCardForm payload={payload} onResult={show} />
      <div aria-live="polite" className="min-w-0 empty:hidden">
        {result && <Result result={result} payload={payload} onMatrix={openReading} />}
      </div>
      <CardBrowser
        payload={payload}
        picked={picked}
        mine={result?.tarot.card}
        onPick={setPicked}
        headingRef={browse}
      />
      {lovers && (
        <ProseSection
          title={lovers.title}
          html={lovers.html}
          after={<YearlyForecastLead from="tarot-year-lovers" locale={locale} />}
        />
      )}
      {sections.map((section) => (
        <ProseSection key={section.title} title={section.title} html={section.html} />
      ))}
      <ToolFaq
        title={fields.faqTitle}
        items={payload.faq.map(({ q, a }) => ({ question: q, answer: a }))}
      />
      <Related locale={locale} title={fields.relatedTitle} items={payload.related} />
      <Disclaimer />
    </>
  )
}

export function TarotYearPage({ payload }: { payload: TarotYearPayload }) {
  const track = useToolEvents('tarot-year-card')
  const context = useMemo(() => ({ tool: 'tarot-year-card', track }), [track])
  return (
    <MarketingShell>
      <ToolContext value={context}>
        <PageWidth className="flex flex-col gap-8 pb-16 sm:gap-12 sm:pb-24">
          <Body payload={payload} />
        </PageWidth>
      </ToolContext>
    </MarketingShell>
  )
}
