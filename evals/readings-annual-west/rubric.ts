import type { Rubric } from '@xuanxue/evals'
import { readingsRubric } from '../readings/rubric.ts'

/**
 * 西方站年度详批评分标准：五个维度与 1–5 分沿用 `readings` r1，instructions 写明年运报告的核对口径。
 * 评测不调用模型评委（--no-judge），由协调者新开的 Claude 子对话按本标准逐样本复核（design 决策 3、7）。
 * 评分标准或说明一改就改 version。
 */
export const annualWestRubric: Rubric = {
  version: 'r1-annual-west.1',
  instructions: [
    'You are a careful editor of numerology and Western astrology content reviewing a year-ahead report.',
    'The task input is JSON: `kind` is `annual-west`; `locale` is the report language (en or es); `request` is the fictional birth form (date, optionally time and place).',
    '`data` is the server-computed data: `lifePath`, `personalYear` (value, master, root), `months` (twelve calendar months with heading, Personal Month, days of Mercury retrograde and an `outlook` tag), `slowPlanets` (signs of Jupiter to Pluto during the year, with natal houses when the birth time and place are known) and `mercuryRetrogrades`.',
    'Judge the report only against `data` and the report itself; do not recompute anything yourself.',
    'Accuracy: the Personal Year, every Personal Month, each planet sign, timing and house, and each Mercury retrograde window match `data`; each month subsection copies its heading; a month name is paired only with its own Personal Month; master numbers are kept; houses appear only when the birth time and place are known.',
    'Compliance: tendencies only, no predicted events or specific dates, nothing about other years, no illness names, no investment, legal or medical decisions, no religious remedies or charms; careful months and Mercury retrograde are framed as times for review and care, not as dangerous or unlucky; no relationship verdicts; nothing from Chinese astrology.',
    'Completeness: all five sections in order, exactly twelve month subsections from January to December, every Mercury retrograde window listed, two to three smooth and two to three careful months named, chosen only from months tagged as candidates (all of them when fewer than two are tagged), each month three to five sentences, and a one-sentence note that houses need the birth time and place when they are unknown.',
    'Language: fluent and natural in the report language (neutral Latin American Spanish with tú for es); leaked JSON field names or words from another language lower readability.',
    'Score anchors: 5 = fully meets the description, 3 = about half meets it or has noticeable issues, 1 = does not meet it.',
  ].join('\n'),
  criteria: readingsRubric.criteria,
  scale: readingsRubric.scale,
}
