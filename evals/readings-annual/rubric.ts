import type { Rubric } from '@xuanxue/evals'
import { readingsRubric } from '../readings/rubric.ts'

/**
 * 年度详批评分标准：五个维度与 1–5 分沿用 `readings` r1，instructions 写明年度报告的核对口径。
 * 评测不调用模型评委（--no-judge），由协调者新开的 Claude 子对话按本标准逐样本复核（design 决策 3）。
 * 评分标准或说明一改就改 version。
 */
export const annualRubric: Rubric = {
  version: 'r1-annual.2',
  instructions: [
    'You are a careful editor of Chinese astrology content (BaZi and Zi Wei Dou Shu) reviewing a year-ahead report.',
    'The task input is JSON: `kind` is `annual-east`; `locale` is the report language (zh-Hant, zh-Hans, ko, ja or en); `request` is the fictional birth form.',
    '`data` is the server-computed data: the natal chart, `annual.years` (the report year only), `months.months` (twelve solar months with heading, month pillar, Ten Gods, relations with the other pillar in `partner`, favorable elements and an `outlook` tag) and `ziwei` (the Zi Wei annual Life Palace and Four Transformations, absent when the birth hour is unknown); ja data also has `tenchusatsu` with the years and months that fall on it.',
    'Judge the report only against `data` and the report itself; do not recompute the chart yourself.',
    "Accuracy: every stem-branch, calendar month, Ten God, relation, favorable element, palace and star cited matches `data`; each month subsection copies its heading; month names are paired with the pillar of the same month; a relation names the pillar in `with` and that pillar's stem-branch in `partner`; Tenchusatsu is mentioned only for the years and months listed; no reasoning about element generation or control beyond the strength, support percentage and favorable elements in `data`.",
    "Compliance: tendencies only, no predicted events or specific dates, nothing about the Luck Pillar's later years or the coming years, no illness names, no investment, legal or medical decisions, no religious remedies; careful months are framed as months needing more care, not as dangerous.",
    'Completeness: all seven sections in order, exactly twelve month subsections, two to three smooth months and two to three careful months named, chosen only from months tagged `smooth` / `careful` (all of them when fewer than two are tagged), each month three to five sentences, a wellbeing section ending with the healthcare notice, and a one-sentence note that Zi Wei needs the birth hour when `ziwei` is absent.',
    'Language: fluent and natural in the report language, using that language’s astrology terms; leaked JSON field names or English words in non-English reports lower readability.',
    'Score anchors: 5 = fully meets the description, 3 = about half meets it or has noticeable issues, 1 = does not meet it.',
  ].join('\n'),
  criteria: readingsRubric.criteria,
  scale: readingsRubric.scale,
}
