import { cn, LinkCard } from '@xuanxue/ui'
import { type ReactNode, useId } from 'react'
import { RichContent } from '../../marketing/rich-content.tsx'
import type { PageLink } from '../../seo/page-links.ts'
import { Breadcrumb } from '../../tools/breadcrumb.tsx'
import { FieldError, fieldLabel, SelectField, TextField } from '../../tools/form.tsx'
import { toolHref } from '../../tools/tool-href.ts'
import { PERSONAL_YEAR_MAX, PERSONAL_YEAR_MIN } from './calc.ts'
import type { PersonalYearCopy } from './copy.ts'
import type { PersonalYearLocale } from './paths.ts'

/** personal year 页与塔罗年度牌计算器（../tarot-year）共用的页头、正文段与相关链接；生日字段用于 personal year 各页。 */

export const h2 = 'm-0 text-balance font-heading text-ink text-title'
export const h3 = 'm-0 font-heading text-ink text-subtitle'
export const muted = 'm-0 max-w-180 text-body text-ink-muted'
export const caption = 'm-0 text-caption text-ink-subtle'
export const inlineLink =
  'inline-flex min-h-11 items-center text-body text-brand-ink underline underline-offset-4 hover:decoration-2'

export const YEAR_OPTIONS = Array.from(
  { length: PERSONAL_YEAR_MAX - PERSONAL_YEAR_MIN + 1 },
  (_, i) => String(PERSONAL_YEAR_MIN + i),
)

/** 页头用到的页面数据 */
export interface ContentHeader {
  readonly locale: PersonalYearLocale
  readonly heading: string
  readonly lede: string
  readonly breadcrumb: readonly PageLink[]
}

/** 面包屑、H1 与导语 */
export function Header({
  payload,
  current,
  children,
}: {
  payload: ContentHeader
  current: string
  children?: ReactNode
}) {
  return (
    <header className="flex max-w-180 flex-col gap-2 pt-5 sm:gap-3 sm:pt-10">
      <Breadcrumb
        items={[
          ...payload.breadcrumb.map((item) => ({
            name: item.label,
            href: toolHref(item.href, payload.locale),
          })),
          { name: current },
        ]}
      />
      <h1 className="m-0 text-balance font-heading text-ink text-title">{payload.heading}</h1>
      <p className="m-0 text-body text-ink-muted">{payload.lede}</p>
      {children}
    </header>
  )
}

/** 正文的一个 H2 段 */
export function ProseSection({
  title,
  html,
  after,
}: {
  title: string
  html: string
  after?: ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className="flex max-w-180 flex-col gap-5">
      <h2 id={id} className={h2}>
        {title}
      </h2>
      <RichContent html={html} />
      {after}
    </section>
  )
}

export function Related({
  locale,
  title,
  items,
}: {
  locale: PersonalYearLocale
  title: string
  items: readonly PageLink[]
}) {
  const id = useId()
  if (items.length === 0) return null
  return (
    <nav data-link-zone="related" aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="m-0 font-heading text-body text-ink">
        {title}
      </h2>
      <ul className="m-0 grid list-none grid-cols-1 gap-2.5 p-0 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((item) => (
          <li key={item.href} className="flex min-w-0">
            <LinkCard href={toolHref(item.href, locale)} title={item.label} className="w-full" />
          </li>
        ))}
      </ul>
    </nav>
  )
}

export interface FormValues {
  readonly month: string
  readonly day: string
  readonly year: string
}

/** 生日与年份字段用到的文案 */
export type BirthdayYearCopy = Pick<
  PersonalYearCopy,
  | 'months'
  | 'monthDayLegend'
  | 'monthLabel'
  | 'dayLabel'
  | 'dayPlaceholder'
  | 'monthDayHint'
  | 'monthDayError'
  | 'yearLabel'
  | 'yearHint'
>

/** 出生月日（月份下拉 + 日）与目标年份（下拉，1900–2100）；无出生年 */
export function BirthdayYearFields({
  copy,
  values,
  invalid,
}: {
  copy: BirthdayYearCopy
  values: FormValues
  invalid: boolean
}) {
  const errorId = useId()
  const legendId = useId()
  return (
    <>
      <fieldset
        aria-labelledby={legendId}
        aria-describedby={invalid ? errorId : undefined}
        className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0"
      >
        <legend id={legendId} className={cn('mb-1.5 p-0', fieldLabel)}>
          {copy.monthDayLegend}
        </legend>
        <div className="grid grid-cols-5 gap-2">
          <SelectField
            key={`month-${values.month}`}
            className="col-span-3"
            label={copy.monthLabel}
            name="month"
            defaultValue={values.month}
            options={copy.months.map((label, i) => ({ value: String(i + 1), label }))}
          />
          <TextField
            key={`day-${values.day}`}
            className="col-span-2"
            label={copy.dayLabel}
            name="day"
            inputMode="numeric"
            autoComplete="off"
            maxLength={2}
            placeholder={copy.dayPlaceholder}
            defaultValue={values.day}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
          />
        </div>
        {invalid ? (
          <FieldError id={errorId} error={copy.monthDayError} alert />
        ) : (
          <p className={caption}>{copy.monthDayHint}</p>
        )}
      </fieldset>
      <div className="flex min-w-0 flex-col gap-1.5">
        <SelectField
          key={`year-${values.year}`}
          label={copy.yearLabel}
          name="year"
          defaultValue={values.year}
          options={YEAR_OPTIONS.map((year) => ({ value: year, label: year }))}
        />
        <p className={caption}>{copy.yearHint}</p>
      </div>
    </>
  )
}
