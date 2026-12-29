import type { BaziChart, Stem } from '@xuanxue/bazi'
import { useId } from 'react'
import { m } from '../../../paraglide/messages.js'
import { getLocale } from '../../../paraglide/runtime.js'
import { Breadcrumb } from '../breadcrumb.tsx'
import { useTool } from '../context.tsx'
import { SubmitButton, ToolForm } from '../form.tsx'
import { ResultBlock } from '../result-block.tsx'
import { encodeShareInput, SHARE_PARAM } from '../share.ts'
import { ToolArticle } from '../tool-article.tsx'
import { toolHref } from '../tool-href.ts'
import { ToolPage } from '../tool-page.tsx'
import { BirthFields } from './birth-fields.tsx'
import { KO_TRUE_SOLAR_DEFAULT, toShareInput } from './birth-form-state.ts'
import { eastChineseLocale } from './chinese-locale.ts'
import {
  computeBaziChart,
  conceptHref,
  link,
  localPageHref,
  pageHref,
  ResultStatus,
  usePrefetch,
} from './common.tsx'
import { CONCEPT_SLUGS } from './eastern-routes.ts'
import { loadBazi } from './engine.ts'
import { ELEMENT_BG, ganzhi, ganzhiHangul, STEM_ELEMENT, STEM_HANZI } from './glyphs.ts'
import { useBirthTool } from './use-birth-tool.ts'

type Message = () => string

/** 十天干的名称与含义：显式列出每个文案函数，便于类型检查与按需打包 */
const STEM_COPY: Readonly<Record<Stem, { name: Message; meaning: Message }>> = {
  jia: { name: m.day_master_name_jia, meaning: m.day_master_meaning_jia },
  yi: { name: m.day_master_name_yi, meaning: m.day_master_meaning_yi },
  bing: { name: m.day_master_name_bing, meaning: m.day_master_meaning_bing },
  ding: { name: m.day_master_name_ding, meaning: m.day_master_meaning_ding },
  wu: { name: m.day_master_name_wu, meaning: m.day_master_meaning_wu },
  ji: { name: m.day_master_name_ji, meaning: m.day_master_meaning_ji },
  geng: { name: m.day_master_name_geng, meaning: m.day_master_meaning_geng },
  xin: { name: m.day_master_name_xin, meaning: m.day_master_meaning_xin },
  ren: { name: m.day_master_name_ren, meaning: m.day_master_meaning_ren },
  gui: { name: m.day_master_name_gui, meaning: m.day_master_meaning_gui },
}

/** 表单语言：韩语用만세력的默认（真太阳时开启、首尔），英文用东方站英文，中文与日语沿用八字排盤 */
function formLocale(locale: string): 'ko' | 'en' | 'zh-Hant' | 'zh-Hans' | 'ja' {
  return locale === 'ko' || locale === 'en' ? locale : eastChineseLocale()
}

/**
 * 日干（日主）查询入口页：`/ko/일간`、`/zh-hant/日主查詢`、`/ja/日干`、`/day-master-calculator`
 * （geo-chatgpt 补充 12-04 第二条）。沿用工具页外壳与排盘表单、同一个排盘引擎，不另写算法：
 * 首屏是表单与「免费、不用注册」，提交后只突出日干与一句含义，再带着同一组出生信息（`#r=` 片段）引到完整排盘页。
 * 不放解锁卡与详批入口：本页说的「免费」覆盖页面上的全部内容。
 */
export function DayMasterPage() {
  const locale = getLocale()
  const form = formLocale(locale)
  const ko = form === 'ko'
  const tool = useBirthTool({
    locale: form,
    compute: computeBaziChart,
    timeOptional: true,
    initial: ko ? { trueSolar: KO_TRUE_SOLAR_DEFAULT } : {},
  })
  usePrefetch(loadBazi)
  const fullChart = pageHref('bazi', locale)
  const dayPillar = CONCEPT_SLUGS.ko['day-pillar']
  return (
    <ToolPage
      tool="day-master"
      breadcrumb={
        <Breadcrumb
          items={[
            { name: m.marketing_nav_home(), href: toolHref('/', locale) },
            { name: m.bazi_link_home(), href: fullChart },
            { name: m.day_master_title() },
          ]}
        />
      }
      title={m.day_master_title()}
      intro={<p className="m-0">{m.day_master_intro()}</p>}
      form={
        <ToolForm
          key={tool.formKey}
          label={m.bazi_form_label()}
          requiresJs={m.bazi_requires_js()}
          onSubmit={tool.onSubmit}
          onChange={tool.onChange}
        >
          <BirthFields
            values={tool.values}
            locale={form}
            issues={tool.issues}
            trueSolarCallout={ko}
          />
          <SubmitButton>{m.day_master_submit()}</SubmitButton>
        </ToolForm>
      }
      succeeded={tool.state.status === 'done'}
      result={
        tool.state.status === 'idle' || tool.state.status === 'invalid' ? null : (
          <ResultStatus state={tool.state}>
            {(chart) => (
              <DayMasterResult
                chart={chart}
                ko={ko}
                fullChartHref={`${fullChart}#${SHARE_PARAM}=${encodeShareInput(
                  toShareInput(tool.submitted ?? tool.values),
                )}`}
              />
            )}
          </ResultStatus>
        )
      }
      article={
        <>
          <ToolArticle
            title={m.day_master_article_title()}
            sections={[
              { heading: m.day_master_how_heading(), body: m.day_master_how_body() },
              { heading: m.day_master_boundary_heading(), body: m.day_master_boundary_body() },
            ]}
          />
          <StemList />
        </>
      }
      faq={[
        { question: m.day_master_faq_q1(), answer: m.day_master_faq_a1() },
        { question: m.day_master_faq_q2(), answer: m.day_master_faq_a2() },
        { question: m.day_master_faq_q3(), answer: m.day_master_faq_a3() },
      ]}
      links={[
        ...link(fullChart, m.bazi_link_home(), ko ? 'manseryeok' : 'bazi'),
        ...link(conceptHref(locale, 'day-pillar'), dayPillar, 'concept-day-pillar'),
        ...link(conceptHref(locale, 'ten-gods'), m.bazi_link_ten_gods(), 'concept-ten-gods'),
        ...link(conceptHref(locale, 'strength'), m.bazi_link_strength(), 'concept-strength'),
        ...link(localPageHref('ziwei', locale), m.bazi_link_ziwei(), 'ziwei'),
        ...link(localPageHref('gunghap', locale), m.compat_title(), 'saju-gunghap'),
      ].slice(0, 5)}
    />
  )
}

/**
 * 结果：日干大字（干字用五行色点辅助，旁边始终有文字）、阴阳五行名、一句含义与日柱，
 * 下面是带着同一组出生信息打开完整排盘的转化按钮。
 */
function DayMasterResult({
  chart,
  ko,
  fullChartHref,
}: {
  chart: BaziChart
  ko: boolean
  fullChartHref: string
}) {
  const { track } = useTool()
  const stem = chart.dayMaster
  const copy = STEM_COPY[stem]
  const day = chart.pillars.day
  const pillar = ko
    ? `${ganzhiHangul(day.stem, day.branch)}(${ganzhi(day.stem, day.branch)})`
    : ganzhi(day.stem, day.branch)
  return (
    <ResultBlock id="day-master" title={m.day_master_result_title()} className="max-w-190">
      <div className="flex items-center gap-4">
        <span
          lang="zh-Hant"
          className="flex size-20 shrink-0 items-center justify-center rounded-object bg-surface-2 font-heading text-display text-ink"
        >
          {STEM_HANZI[stem]}
        </span>
        <div className="flex flex-col gap-1">
          <p className="m-0 flex items-center gap-2 font-heading text-ink text-subtitle">
            <span
              aria-hidden="true"
              className={`size-2.5 shrink-0 rounded-full ${ELEMENT_BG[STEM_ELEMENT[stem]]}`}
            />
            <StemName name={copy.name()} />
          </p>
          <p className="m-0 text-caption text-ink-muted">
            {m.day_master_result_pillar({ pillar })}
          </p>
        </div>
      </div>
      <p className="m-0 max-w-180 text-body text-ink">{copy.meaning()}</p>
      <div data-link-zone="action" className="flex flex-col gap-4">
        <p className="m-0 text-caption text-ink-muted">
          {/* 没填时间时完整排盘只多出年柱与月柱 */}
          {chart.pillars.hour ? m.day_master_full_note() : m.day_master_full_note_no_time()}
        </p>
        <a
          href={fullChartHref}
          onClick={() => track('tool_link_click', { target: 'day-master-full-chart' })}
          className="inline-flex min-h-12 items-center self-start rounded-full bg-primary px-8 font-medium text-body text-primary-foreground no-underline transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
        >
          {m.day_master_full_cta()}
        </a>
      </div>
    </ResultBlock>
  )
}

/** 天干名称：间隔号后的阴阳五行（「陰の金」「Yin Metal」）放不下时整体换行，不从中间断开 */
function StemName({ name }: { name: string }) {
  const start = Math.max(name.lastIndexOf('・') + 1, name.lastIndexOf('· ') + 2)
  return (
    <span>
      {name.slice(0, start)}
      <span className="inline-block">{name.slice(start)}</span>
    </span>
  )
}

/** 十种日主一览：服务端输出，未提交时也可阅读与抓取 */
function StemList() {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex max-w-180 flex-col gap-4">
      <h2 id={headingId} className="m-0 text-balance font-heading text-ink text-title">
        {m.day_master_list_heading()}
      </h2>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {(Object.keys(STEM_COPY) as Stem[]).map((stem) => (
          <li key={stem} className="flex flex-col gap-0.5 rounded-field bg-surface px-4 py-3">
            <span className="flex items-center gap-2 font-heading text-body text-ink">
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${ELEMENT_BG[STEM_ELEMENT[stem]]}`}
              />
              <StemName name={STEM_COPY[stem].name()} />
            </span>
            <span className="text-caption text-ink-muted">{STEM_COPY[stem].meaning()}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
