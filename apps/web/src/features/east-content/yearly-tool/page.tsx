import type {
  AnnualOutlook,
  AnnualRelation,
  BaziChart,
  BirthInput,
  Branch,
  MonthlyMonth,
  Stem,
} from '@xuanxue/bazi'
import type { Mutagen, PalaceKey, ZiweiYear } from '@xuanxue/bazi/ziwei'
import { FactTable } from '@xuanxue/ui/project'
import { m } from '../../../paraglide/messages.js'
import { EastEnArticle, eastEnFaq } from '../../east-en/article.tsx'
import { ProfileBar } from '../../profiles/profile-bar.tsx'
import { ReadingUnlock } from '../../readings/unlock-card.tsx'
import { birthUnlock } from '../../readings/unlock-requests.ts'
import { useAnnualUnlockKind } from '../../readings/use-annual-unlock-kind.ts'
import { BirthFields } from '../../tools/bazi/birth-fields.tsx'
import { KO_TRUE_SOLAR_DEFAULT, toShareInput } from '../../tools/bazi/birth-form-state.ts'
import {
  computeBaziChart,
  conceptHref,
  link,
  localPageHref,
  ReadingSlots,
  ResultFooter,
  ResultStatus,
  usePrefetch,
} from '../../tools/bazi/common.tsx'
import { loadBazi, loadZiwei } from '../../tools/bazi/engine.ts'
import {
  BRANCH_HANGUL,
  BRANCH_HANZI,
  ELEMENT_BG,
  STEM_HANGUL,
  STEM_HANZI,
} from '../../tools/bazi/glyphs.ts'
import { ELEMENT_LABEL, PILLAR_LABEL, TEN_GOD_LABEL } from '../../tools/bazi/labels.ts'
import { useBirthTool } from '../../tools/bazi/use-birth-tool.ts'
import { label, MUTAGEN_LABEL, PALACE_LABEL, STAR_LABEL } from '../../tools/bazi/ziwei-labels.ts'
import { Breadcrumb } from '../../tools/breadcrumb.tsx'
import { PillarsChart } from '../../tools/charts/pillars-chart.tsx'
import { SubmitButton, ToolForm } from '../../tools/form.tsx'
import { ResultBlock } from '../../tools/result-block.tsx'
import { ToolArticle } from '../../tools/tool-article.tsx'
import { toolHref } from '../../tools/tool-href.ts'
import type { ToolLink } from '../../tools/tool-links.tsx'
import { ToolPage } from '../../tools/tool-page.tsx'
import { useInitialViewerState } from '../../workspace/viewer-store.ts'
import { ZODIAC_HUB_PATHS, ZODIAC_HUB_TITLES } from '../zodiac/paths.ts'
import { AnnualSample, annualSampleLoader } from './annual-sample.tsx'
import { fill, type YearlyToolCopy } from './copy/types.ts'
import { natalRelations, pickKeyMonth } from './key-month.ts'
import { YEARLY_TOOL_YEAR, type YearlyToolLocale } from './paths.ts'

export interface YearlyToolResult {
  readonly chart: BaziChart
  readonly outlook: AnnualOutlook
  /** 紫微流年（annual-report-2027 决策 4）；没填时辰时为 null */
  readonly ziwei: ZiweiYear | null
  /** 关键月预告：与本命关系最强的流月；十二个月都与本命无关时为 null */
  readonly keyMonth: MonthlyMonth | null
}

/**
 * 先排盘，再用同一个引擎 chunk 算 2027 一年的流年数据（design 决策 6）。
 * 填了时辰时另载紫微 chunk 算流年命宫与四化；没填时辰不加载 iztro。
 */
export async function computeYearly(input: BirthInput): Promise<YearlyToolResult> {
  const [chart, engine, ziweiEngine] = await Promise.all([
    computeBaziChart(input),
    loadBazi(),
    input.time === null ? null : loadZiwei(),
  ])
  const horoscope = ziweiEngine?.ziweiHoroscope(input, { startYear: YEARLY_TOOL_YEAR, years: 1 })
  return {
    chart,
    outlook: engine.annualOutlook(chart, { startYear: YEARLY_TOOL_YEAR, years: 1 }),
    ziwei: horoscope?.status === 'ok' ? (horoscope.years[0] ?? null) : null,
    keyMonth: pickKeyMonth(engine.monthlyOutlook(chart, YEARLY_TOOL_YEAR).months),
  }
}

/** 干支字形：中文、日语与英文用汉字，韩语在汉字后附한글读音（与만세력一致） */
function stemGlyph(stem: Stem, locale: YearlyToolLocale) {
  return locale === 'ko' ? `${STEM_HANZI[stem]}(${STEM_HANGUL[stem]})` : STEM_HANZI[stem]
}
function branchGlyph(branch: Branch, locale: YearlyToolLocale) {
  return locale === 'ko'
    ? `${BRANCH_HANZI[branch]}(${BRANCH_HANGUL[branch]})`
    : BRANCH_HANZI[branch]
}

/** 命盘图的排列：英文页同八字计算器，按繁中排列、干支用汉字 */
const chartLocale = (locale: YearlyToolLocale) => (locale === 'en' ? 'zh-Hant' : locale)

/**
 * 正文内链（2–5 条，锚文本取术语表登记的写法；en 用第二种写法使 top1 ≤70%）：八字主工具、十神、大运与生肖枢纽。
 * ja 没有概念页与生肖枢纽，接四柱推命与紫微斗数两个工具。
 */
function relatedLinks(locale: YearlyToolLocale): ToolLink[] {
  if (locale === 'ja')
    return [
      ...link(localPageHref('bazi', 'ja'), m.bazi_link_home(), 'bazi'),
      ...link(localPageHref('ziwei', 'ja'), m.bazi_link_ziwei(), 'ziwei'),
    ]
  if (locale === 'en')
    return [
      ...link(localPageHref('bazi', 'en'), 'Four Pillars of Destiny calculator', 'bazi'),
      ...link(localPageHref('ziwei', 'en'), 'Purple Star Astrology chart', 'ziwei'),
    ]
  const hub =
    locale === 'zh-Hans' || locale === 'ko'
      ? link(toolHref(ZODIAC_HUB_PATHS[locale], locale), ZODIAC_HUB_TITLES[locale], 'zodiac')
      : []
  return [
    ...link(localPageHref('bazi', locale), m.bazi_link_home(), 'bazi'),
    ...link(conceptHref(locale, 'ten-gods'), m.bazi_link_ten_gods(), 'concept-ten-gods'),
    ...link(conceptHref(locale, 'luck'), m.bazi_link_luck(), 'concept-luck'),
    ...hub,
  ]
}

/**
 * 个人 2027 流年工具页（设计稿 content-growth-v2-tools/Liunian2027.dc.html）：
 * H1 + 导语 + 八字表单（含出生档案）→ 结果（四柱、流年干支、十神、合冲、太岁与喜忌、紫微流年、关键月）→ 详批 → 说明长文 → FAQ → 内链。
 * 结果由引擎在浏览器计算，不改变地址；分享链接沿用 `#r=` 片段。
 */
export function YearlyToolPage({
  locale,
  copy,
}: {
  locale: YearlyToolLocale
  copy: YearlyToolCopy
}) {
  const tool = useBirthTool({
    locale,
    compute: computeYearly,
    ...(locale === 'ko' && { initial: { trueSolar: KO_TRUE_SOLAR_DEFAULT } }),
  })
  usePrefetch(loadBazi)
  const done = tool.state.status === 'done'
  // 顶层挂载期即固定页面初始身份三态，避免年度判定异步完成后才挂载的解锁卡吞并中途登录的账号
  const initialViewer = useInitialViewerState()
  // 解锁卡挂年度详批还是终身详批由服务端判定（design 决策 4）；读取中不渲染，免得先出终身详批再换
  const kind = useAnnualUnlockKind()
  const sample = kind === 'annual-east' ? annualSampleLoader(locale) : null
  return (
    <ToolPage
      tool="yearly-tool"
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
      form={
        <ToolForm
          key={tool.formKey}
          label={m.bazi_form_label()}
          requiresJs={m.bazi_requires_js()}
          onSubmit={tool.onSubmit}
          onChange={tool.onChange}
        >
          <ProfileBar target={{ kind: 'birth', tool: 'bazi', onFill: tool.fill }} />
          <BirthFields
            values={tool.values}
            locale={locale}
            issues={tool.issues}
            trueSolarCallout={locale === 'ko'}
          />
          <SubmitButton>{copy.submit}</SubmitButton>
        </ToolForm>
      }
      result={
        tool.state.status === 'idle' || tool.state.status === 'invalid' ? null : (
          <ResultStatus state={tool.state}>
            {(result) => (
              <YearlyResult
                result={result}
                locale={locale}
                copy={copy}
                share={toShareInput(tool.submitted ?? tool.values)}
              />
            )}
          </ResultStatus>
        )
      }
      links={relatedLinks(locale)}
      linksTitle={copy.linksTitle}
      article={
        locale === 'en' ? (
          <EastEnArticle
            title={copy.article.title}
            sections={copy.article.sections.map((section) => ({
              heading: section.heading,
              paragraphs: section.body.split(/\n{2,}/),
            }))}
          />
        ) : (
          <ToolArticle title={copy.article.title} sections={copy.article.sections} />
        )
      }
      faq={
        locale === 'en'
          ? eastEnFaq(copy.faq.map((item) => ({ ...item, origin: 'adapted' as const })))
          : copy.faq.map((item) => ({ question: item.q, answer: item.a }))
      }
    >
      {/* 详批入口在免费结果之后（spec「详批入口」）：结果出现后才带请求，免费结果不被遮挡 */}
      <ReadingSlots tool="yearly-tool">
        {done && kind && (
          <p data-testid="yearly-unlock-lead" className="m-0 max-w-180 text-body text-ink-muted">
            {kind === 'annual-east' ? copy.result.unlockLeadAnnual : copy.result.unlockLead}
          </p>
        )}
        {kind && (
          <ReadingUnlock
            kind={kind}
            request={done ? birthUnlock(tool.submitted ?? tool.values) : null}
            initialViewer={initialViewer}
          />
        )}
        {done && sample && <AnnualSample load={sample} copy={copy.sample} />}
      </ReadingSlots>
    </ToolPage>
  )
}

const twoColumns = 'grid grid-cols-1 gap-6 md:grid-cols-2'

function ElementDot({ element }: { element: keyof typeof ELEMENT_BG }) {
  return (
    <i aria-hidden="true" className={`inline-block size-2 rounded-full ${ELEMENT_BG[element]}`} />
  )
}

/** 关系对象的名称：本命某柱加地支，或大运加干支 */
function relationRows(
  outlook: AnnualOutlook['years'][number],
  chart: BaziChart,
  locale: YearlyToolLocale,
  copy: YearlyToolCopy,
) {
  const keys = (['year', 'month', 'day', 'hour'] as const).filter((key) => chart.pillars[key])
  const describe = (relations: readonly AnnualRelation[]) =>
    relations.length === 0
      ? copy.result.relNone
      : relations
          .map((relation) => copy.result.relTypes[relation.type])
          .join(copy.result.relSeparator)
  const rows: { key: string; label: string; value: string }[] = keys.map((key) => {
    const pillar = chart.pillars[key]
    return {
      key,
      label: `${PILLAR_LABEL[key]()} ${pillar ? `${stemGlyph(pillar.stem, locale)}${branchGlyph(pillar.branch, locale)}` : ''}`,
      value: describe(outlook.relations.filter((relation) => relation.with === key)),
    }
  })
  const decade = outlook.decade
  rows.push({
    key: 'decade',
    label: decade
      ? fill(copy.result.decadeValue, {
          gz: `${stemGlyph(decade.stem, locale)}${branchGlyph(decade.branch, locale)}`,
        })
      : copy.result.decadeLabel,
    value: decade
      ? [
          describe(outlook.relations.filter((relation) => relation.with === 'decade')),
          ...(outlook.decadeStart ? [copy.result.decadeStart] : []),
        ].join(locale === 'en' || locale === 'ko' ? '. ' : locale === 'ja' ? '。' : '；')
      : copy.result.noDecade,
  })
  return rows
}

export function YearlyResult({
  result,
  locale,
  copy,
  share,
}: {
  result: YearlyToolResult
  locale: YearlyToolLocale
  copy: YearlyToolCopy
  share: Readonly<Record<string, unknown>>
}) {
  const { chart, outlook } = result
  const year = outlook.years[0]
  if (!year) return null
  const text = copy.result
  // 中文与日语连写、用全角括号；韩、英文以空格分隔
  const zh = locale === 'zh-Hans' || locale === 'zh-Hant' || locale === 'ja'
  const role = (value: 'favorable' | 'unfavorable') =>
    value === 'favorable' ? text.favorable : text.unfavorable
  const dm = stemGlyph(chart.dayMaster, locale)
  const main = year.branchTenGods.find((item) => item.qi === 'main')
  const others = year.branchTenGods.filter((item) => item.qi !== 'main')
  const tenGodRows = [
    {
      key: 'stem',
      label: fill(text.stemRow, { gz: stemGlyph(year.stem, locale) }),
      tenGod: TEN_GOD_LABEL[year.stemTenGod](),
      element: year.elements.stem,
      role: role(year.favorable.stem),
    },
    {
      key: 'branch',
      label: fill(text.branchRow, { gz: branchGlyph(year.branch, locale) }),
      tenGod: main ? TEN_GOD_LABEL[main.tenGod]() : '',
      element: year.elements.branch,
      role: role(year.favorable.branch),
    },
  ]
  const natalYear = chart.pillars.year.branch
  const taiSui = fill(
    year.taiSui === 'zhi'
      ? text.taiSuiZhi
      : year.taiSui === 'chong'
        ? text.taiSuiChong
        : text.taiSuiNone,
    { branch: branchGlyph(year.branch, locale), natal: branchGlyph(natalYear, locale) },
  )
  const gap = zh ? '' : ' '
  const favor = fill(text.favorText, {
    stemEl: `${stemGlyph(year.stem, locale)}${gap}${ELEMENT_LABEL[year.elements.stem]()}`,
    stemRole: role(year.favorable.stem),
    branchEl: `${branchGlyph(year.branch, locale)}${gap}${ELEMENT_LABEL[year.elements.branch]()}`,
    branchRole: role(year.favorable.branch),
  })
  return (
    <>
      {outlook.approximate && (
        <p
          role="note"
          data-testid="yearly-approximate"
          className="m-0 rounded-object bg-surface-2 px-5 py-4 text-body text-ink"
        >
          {text.approximate}
        </p>
      )}
      <div className={twoColumns}>
        <ResultBlock id="pillars" index={1} title={text.natalTitle}>
          <PillarsChart pillars={chart.pillars} locale={chartLocale(locale)} />
        </ResultBlock>
        <ResultBlock id="annual" index={2} title={text.yearTitle} aside={text.yearSpan}>
          <div className="flex items-start gap-8" data-testid="yearly-ganzhi">
            {[
              {
                glyph: stemGlyph(year.stem, locale),
                element: year.elements.stem,
                god: year.stemTenGod,
              },
              {
                glyph: branchGlyph(year.branch, locale),
                element: year.elements.branch,
                god: main?.tenGod ?? year.stemTenGod,
              },
            ].map((item) => (
              <div key={item.glyph} className="flex flex-col gap-1">
                <span className="font-bold font-heading text-display text-ink">{item.glyph}</span>
                <span className="inline-flex items-center gap-1.5 text-caption text-ink-muted">
                  <ElementDot element={item.element} />
                  {ELEMENT_LABEL[item.element]()} · {TEN_GOD_LABEL[item.god]()}
                </span>
              </div>
            ))}
          </div>
        </ResultBlock>
      </div>
      <ResultBlock
        id="ten-gods"
        index={3}
        title={text.tenGodTitle}
        description={fill(text.tenGodLead, { dm })}
      >
        <FactTable
          caption={text.tenGodTitle}
          narrow
          stack
          rows={tenGodRows}
          rowKey={(row) => row.key}
          columns={[
            { key: 'label', header: text.tenGodCols[0], cell: (row) => row.label, kind: 'key' },
            { key: 'god', header: text.tenGodCols[1], cell: (row) => row.tenGod, stacked: 'label' },
            {
              key: 'element',
              header: text.tenGodCols[2],
              stacked: 'label',
              cell: (row) => (
                <span className="inline-flex items-center gap-1.5">
                  <ElementDot element={row.element} />
                  {ELEMENT_LABEL[row.element]()}
                </span>
              ),
            },
            { key: 'role', header: text.tenGodCols[3], cell: (row) => row.role, stacked: 'label' },
          ]}
        />
        {others.length > 0 && (
          <p className="m-0 text-caption text-ink-subtle">
            {fill(text.hiddenNote, {
              list: others
                .map((item) =>
                  zh
                    ? `${stemGlyph(item.stem, locale)}（${TEN_GOD_LABEL[item.tenGod]()}）`
                    : `${stemGlyph(item.stem, locale)} (${TEN_GOD_LABEL[item.tenGod]()})`,
                )
                .join(text.relSeparator),
            })}
          </p>
        )}
      </ResultBlock>
      <ResultBlock id="relations" index={4} title={text.relTitle} description={text.relLead}>
        <FactTable
          caption={text.relTitle}
          narrow
          stack
          rows={relationRows(year, chart, locale, copy)}
          rowKey={(row) => row.key}
          columns={[
            { key: 'label', header: text.relCols[0], cell: (row) => row.label, kind: 'key' },
            { key: 'value', header: text.relCols[1], cell: (row) => row.value, stacked: 'full' },
          ]}
        />
        <p className="m-0 text-caption text-ink-subtle">{text.ruleNote}</p>
      </ResultBlock>
      <div className={twoColumns}>
        <ResultBlock id="tai-sui" index={5} title={text.taiSuiTitle}>
          <p className="m-0 text-body text-ink-muted" data-testid="yearly-tai-sui">
            {taiSui}
          </p>
        </ResultBlock>
        <ResultBlock
          id="favorable"
          index={6}
          title={text.favorTitle}
          aside={m.bazi_useful_reference()}
        >
          <p className="m-0 text-body text-ink-muted">{favor}</p>
        </ResultBlock>
      </div>
      <ZiweiBlock ziwei={result.ziwei} locale={locale} copy={copy} />
      {result.keyMonth && (
        <KeyMonthBlock
          month={result.keyMonth}
          locale={locale}
          copy={copy}
          index={result.ziwei ? 8 : 7}
        />
      )}
      <ResultFooter share={share} engineVersion={chart.engineVersion} />
    </>
  )
}

const MUTAGEN_ORDER: readonly Mutagen[] = ['lu', 'quan', 'ke', 'ji']

/**
 * 紫微流年块（annual-report-2027 决策 4、spec「没有时辰」）：流年命宫落入的本命宫位、所在大限，
 * 以及丁年四化各星在本命盘的宫位。没填时辰不排紫微，只提示补时辰。
 */
function ZiweiBlock({
  ziwei,
  locale,
  copy,
}: {
  ziwei: ZiweiYear | null
  locale: YearlyToolLocale
  copy: YearlyToolCopy
}) {
  const text = copy.result
  if (!ziwei)
    return (
      <p
        role="note"
        data-testid="yearly-ziwei-needs-hour"
        className="m-0 rounded-object bg-surface-2 px-6 py-4 text-body text-ink-muted"
      >
        {text.ziweiNeedsHour}
      </p>
    )
  const terms = copy.ziweiTerms
  const cjk = locale !== 'ko' && locale !== 'en'
  const decadePalace = (ziwei.decadePalace as PalaceKey | undefined) ?? null
  const palace = (key: ZiweiYear['soulPalace']) => terms?.palaces?.[key] ?? PALACE_LABEL[key]()
  const star = (key: string) =>
    terms?.stars?.[key as keyof NonNullable<typeof terms.stars>] ?? label(STAR_LABEL, key)
  const mutagen = (key: Mutagen) => terms?.mutagens?.[key] ?? MUTAGEN_LABEL[key]()
  const rows = MUTAGEN_ORDER.flatMap((key) => {
    const item = ziwei.mutagens.find((entry) => entry.mutagen === key)
    return item
      ? [{ key, mutagen: mutagen(key), star: star(item.star), palace: palace(item.palace) }]
      : []
  })
  return (
    <ResultBlock
      id="ziwei-year"
      index={7}
      title={text.ziweiTitle}
      description={[
        fill(text.ziweiLead, { palace: palace(ziwei.soulPalace) }),
        // 年龄超出命盘大限范围时（如 1900 年生）引擎给不出大限宫位，省略这一句
        ...(decadePalace ? [fill(text.ziweiDecade, { decade: palace(decadePalace) })] : []),
        text.ziweiTable,
      ].join(cjk ? '' : ' ')}
    >
      <FactTable
        caption={text.ziweiTitle}
        narrow
        stack
        rows={rows}
        rowKey={(row) => row.key}
        columns={[
          { key: 'mutagen', header: text.ziweiCols[0], cell: (row) => row.mutagen, kind: 'key' },
          { key: 'star', header: text.ziweiCols[1], cell: (row) => row.star, stacked: 'label' },
          { key: 'palace', header: text.ziweiCols[2], cell: (row) => row.palace, stacked: 'label' },
        ]}
      />
    </ResultBlock>
  )
}

const MONTH_TIME_ZONE = 'Asia/Shanghai'

/**
 * 节的时刻按北京时间取公历日期（与流月的 gregorianMonth 同一口径），按页面语言写出「3月6日」「March 6」。
 * 流年最后一个月（丑月）在次年 1 月交节，落在次年时写出完整年份，免得读成 2027 年 1 月。
 */
export function monthDate(startsAt: string, locale: YearlyToolLocale) {
  const date = new Date(startsAt)
  const year = Number(
    new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: MONTH_TIME_ZONE }).format(date),
  )
  return new Intl.DateTimeFormat(locale, {
    ...(year !== YEARLY_TOOL_YEAR && { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
    timeZone: MONTH_TIME_ZONE,
  }).format(date)
}

/** 关键月预告：只给一个月的起始日期、干支和与本命各柱的关系，其余月份不在免费区展开 */
function KeyMonthBlock({
  month,
  locale,
  copy,
  index,
}: {
  month: MonthlyMonth
  locale: YearlyToolLocale
  copy: YearlyToolCopy
  index: number
}) {
  const text = copy.result
  const relations = natalRelations(month)
    .map((relation) =>
      fill(text.keyMonthRelation, {
        pillar: PILLAR_LABEL[relation.with](),
        type: text.relTypes[relation.type],
      }),
    )
    .join(text.relSeparator)
  return (
    <ResultBlock id="key-month" index={index} title={text.keyMonthTitle}>
      <p className="m-0 text-body text-ink-muted" data-testid="yearly-key-month">
        {fill(text.keyMonthText, {
          date: monthDate(month.startsAt, locale),
          gz: `${stemGlyph(month.stem, locale)}${branchGlyph(month.branch, locale)}`,
          relations,
        })}
      </p>
    </ResultBlock>
  )
}
