import { sectionBody } from './annual-months.ts'

/**
 * 年度详批正文的机械检查（annual-report-2027 r2 示例复核汇总第 2、3、4、6 条）：只用于评测与生成后的 warn 日志，
 * 不改写、不拒绝（evals/readings-annual/checks.ts 与 generate.ts 共用）。按复算数据核对，不看提示词版本，
 * 因此 v1 与 v2 的输出可用同一把尺比较。
 *
 * - `monthBranchTenGodIssues`：逐月小节要写出该月地支本气十神的名称（en-a 4 月、6 月漏写）。
 * - `mainHiddenStemIssues`（en）：「main hidden stem」后面的干必须是所说地支的本气（en-a 1 月三个 main、en-b 把未中乙木叫 main）。
 * - `elementBalanceIssues`（zh）：说偏旺 / 较多的五行占比须高于平均（20%），说偏少 / 偏弱的须低于平均（hant-b「土金偏旺」，土 13.5%）。
 * - `candidateWordIssues`：正文不写提示词里的「候选 / candidate」标记说法（en-a 把「smooth-month candidate」写进正文）。
 */

type HiddenStem = { readonly stem: string; readonly qi: string; readonly tenGod: string }
export type TextMonth = { readonly branch: string; readonly branchTenGods: readonly HiddenStem[] }
export type ElementShare = { readonly element: string; readonly percent: number }

/** 五行平均占比；与 catalog.ts 的 ELEMENT_EVEN_SHARE 相同（v2 数据的 aboveAverage / belowAverage 按它划分） */
const EVEN_SHARE = 20

/** 各语言十神写法（含常见别名：偏官 / 七殺、印綬 / 正印、繁简两体），只用于判断是否写到 */
const TEN_GOD_NAMES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> =
  (() => {
    const zh: Record<string, readonly string[]> = {
      biJian: ['比肩'],
      jieCai: ['劫財', '劫财'],
      shiShen: ['食神'],
      shangGuan: ['傷官', '伤官'],
      pianCai: ['偏財', '偏财'],
      zhengCai: ['正財', '正财'],
      qiSha: ['七殺', '七杀', '偏官'],
      zhengGuan: ['正官'],
      pianYin: ['偏印', '梟神', '枭神'],
      zhengYin: ['正印', '印綬', '印绶'],
    }
    return {
      'zh-Hant': zh,
      'zh-Hans': zh,
      ja: zh,
      ko: {
        biJian: ['비견', '比肩'],
        jieCai: ['겁재', '劫財'],
        shiShen: ['식신', '食神'],
        shangGuan: ['상관', '傷官'],
        pianCai: ['편재', '偏財'],
        zhengCai: ['정재', '正財'],
        qiSha: ['편관', '칠살', '偏官', '七殺'],
        zhengGuan: ['정관', '正官'],
        pianYin: ['편인', '偏印'],
        zhengYin: ['정인', '正印', '인수', '印綬'],
      },
      en: {
        biJian: ['Friend'],
        jieCai: ['Rob Wealth'],
        shiShen: ['Eating God'],
        shangGuan: ['Hurting Officer'],
        pianCai: ['Indirect Wealth'],
        zhengCai: ['Direct Wealth'],
        qiSha: ['Seven Killings', 'Seven Killing'],
        zhengGuan: ['Direct Officer'],
        pianYin: ['Indirect Resource'],
        zhengYin: ['Direct Resource'],
      },
    }
  })()

const mainOf = (list: readonly HiddenStem[]) => list.find((h) => h.qi === 'main')

/** 逐月章的十二个小节正文（不含标题行） */
function monthBodies(text: string, title: string): string[] {
  return sectionBody(text, title)
    .split(/^###[ \t]*/m)
    .slice(1)
    .map((part) => {
      const newline = part.indexOf('\n')
      return newline === -1 ? '' : part.slice(newline + 1)
    })
}

export interface MonthBranchTenGodIssue {
  readonly index: number
  readonly expected: string
}

/** 逐月小节没写出该月地支本气十神名称的小节（index 与 months 对齐） */
export function monthBranchTenGodIssues(
  text: string,
  locale: string,
  title: string,
  months: readonly TextMonth[],
): MonthBranchTenGodIssue[] {
  const names = TEN_GOD_NAMES[locale]
  if (!names) return []
  const bodies = monthBodies(text, title)
  return months.flatMap((month, index) => {
    const key = mainOf(month.branchTenGods)?.tenGod
    const want = key ? names[key] : undefined
    const body = bodies[index]
    if (!want || body === undefined) return []
    const hit =
      locale === 'en'
        ? want.some((name) => new RegExp(`\\b${name}s?\\b`, 'i').test(body))
        : want.some((name) => body.includes(name))
    return hit ? [] : [{ index, expected: want[0] as string }]
  })
}

// ---------- en：main hidden stem ----------

const STEMS = '甲乙丙丁戊己庚辛壬癸'
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥'
const STEM_PINYIN = ['Jia', 'Yi', 'Bing', 'Ding', 'Wu', 'Ji', 'Geng', 'Xin', 'Ren', 'Gui']
const BRANCH_KEYS = [
  'zi',
  'chou',
  'yin',
  'mao',
  'chen',
  'si',
  'wu',
  'wei',
  'shen',
  'you',
  'xu',
  'hai',
]
/** 地支本气（固定）：子癸 丑己 寅甲 卯乙 辰戊 巳丙 午丁 未己 申庚 酉辛 戌戊 亥壬 */
const BRANCH_MAIN = '癸己甲乙戊丙丁己庚辛戊壬'
/** 拼音地支（Wu、You 与天干、英文词撞形，只认汉字） */
const BRANCH_PINYIN: Readonly<Record<string, string>> = {
  Zi: '子',
  Chou: '丑',
  Yin: '寅',
  Mao: '卯',
  Chen: '辰',
  Si: '巳',
  Wei: '未',
  Shen: '申',
  Xu: '戌',
  Hai: '亥',
}
const BRANCH_PINYIN_ALL = 'Zi|Chou|Yin|Mao|Chen|Si|Wu|Wei|Shen|You|Xu|Hai'
const STEM_TOKEN = new RegExp(
  `\\b(${STEM_PINYIN.join('|')})\\b(?:\\s*([${STEMS}${BRANCHES}]))?|([${STEMS}])`,
  'g',
)

export interface MainHiddenStemIssue {
  readonly text: string
  /** `plural`：把多个干都叫作 main；`position`：所说的干不是该地支的本气 */
  readonly kind: 'plural' | 'position'
  readonly found: string
  readonly expected: readonly string[]
}

/**
 * 「main hidden stem(s)」后面紧跟的干（汉字）。跳过：地支汉字的同音拼音（Wu 午）、四化的 Hua Ji，
 * 以及后接地支的柱名（「the Yi You branch」「May (Yi Si)」是大运、流月的干支，不是藏干）
 */
function stemsAfter(after: string): { stem: string; index: number }[] {
  const found: { stem: string; index: number }[] = []
  for (const m of after.matchAll(STEM_TOKEN)) {
    const at = m.index ?? 0
    if (/\bHua\s+$/.test(after.slice(0, at))) continue
    const rest = after.slice(at + m[0].length)
    if (new RegExp(`^\\s*(?:(?:${BRANCH_PINYIN_ALL})\\b|[${BRANCHES}])`).test(rest) && !m[2])
      continue
    if (m[3]) found.push({ stem: m[3], index: at })
    else if (m[2] && BRANCHES.includes(m[2])) continue
    else found.push({ stem: m[2] ?? STEMS[STEM_PINYIN.indexOf(m[1] ?? '')] ?? '', index: at })
  }
  return found
}

/** 逗号后紧接（可带 also 等）的干：「main hidden stem of Wei 未, Ji 己」「… in the year's Wei branch, also Yi 乙」 */
const COMMA_STEM =
  /^\s*(?:(?:also|namely|that is|which is)\s+)?(?:[A-Z][a-z]+\s*)?[甲乙丙丁戊己庚辛壬癸]/
/**
 * 单数写法只看到第一个逗号、分号、破折号或括号为止（返回值总是 after 的前缀，位置可直接对照）。
 * 逗号后紧接的干仍算；括号前还没出现干时，括号里的干就是所说的本气（「main hidden stem (Yi 乙)」）
 */
function singularWindow(after: string): string {
  const cut = after.search(/[,;—–(]/)
  if (cut === -1) return after
  const head = after.slice(0, cut)
  if (after[cut] === '(') {
    if (stemsAfter(head).length > 0) return head
    const close = after.indexOf(')', cut)
    return after.slice(0, close === -1 ? undefined : close + 1)
  }
  const lead = after[cut] === ',' ? after.slice(cut + 1).match(COMMA_STEM)?.[0] : undefined
  return lead ? `${head},${lead}` : head
}

/** 句中地支的提及位置：汉字、拼音（不含 Wu、You），以及「annual / year branch」指流年地支、「month branch」指本月地支 */
function branchMentions(
  sentence: string,
  annual: string | undefined,
  month: string | undefined,
): { index: number; branch: string }[] {
  const out: { index: number; branch: string }[] = []
  for (const m of sentence.matchAll(new RegExp(`[${BRANCHES}]`, 'gu')))
    out.push({ index: m.index ?? 0, branch: m[0] })
  for (const m of sentence.matchAll(/\b([A-Z][a-z]+)\b/g)) {
    const b = BRANCH_PINYIN[m[1] ?? '']
    if (b) out.push({ index: m.index ?? 0, branch: b })
  }
  if (annual)
    for (const m of sentence.matchAll(/\b(?:annual|year(?:'s)?) branch\b/gi))
      out.push({ index: m.index ?? 0, branch: annual })
  if (month)
    for (const m of sentence.matchAll(/\bmonth(?:'s)? branch\b/gi))
      out.push({ index: m.index ?? 0, branch: month })
  return out.sort((a, b) => a.index - b.index)
}

/**
 * en：「main hidden stem X」中的 X 须是所说地支的本气。所说地支取同一句里离它最近的前一个地支提及，
 * 前面没有时取它与 X 之间的地支；句中没有地支时按所在流月（逐月小节）或流年（其他章节）的地支核对。
 * 「main hidden stems」后列两个以上的干一律算错（一个地支只有一个本气）。
 */
export function mainHiddenStemIssues(
  text: string,
  title: string,
  months: readonly TextMonth[],
  annualBranch: string,
): MainHiddenStemIssue[] {
  const bodies = monthBodies(text, title)
  const monthSection = sectionBody(text, title)
  const issues: MainHiddenStemIssue[] = []
  const annual = BRANCHES[BRANCH_KEYS.indexOf(annualBranch)]
  const scan = (block: string, month: string | undefined) => {
    for (const sentence of block.split(/(?<=[.!?])\s+|\n+/)) {
      for (const m of sentence.matchAll(/\bmain hidden stem(s)?\b/gi)) {
        const start = (m.index ?? 0) + m[0].length
        const after = sentence.slice(start, start + 60)
        const listed = stemsAfter(after)
        if (m[1] && listed.length >= 2) {
          issues.push({
            text: m[0] + after,
            kind: 'plural',
            found: listed.map((x) => x.stem).join(''),
            expected: [],
          })
          continue
        }
        const first = stemsAfter(singularWindow(after))[0]
        if (!first) continue
        const stem = first.stem
        const at = m.index ?? 0
        const mentions = branchMentions(sentence, annual, month)
        const branch =
          mentions.filter((x) => x.index < at).pop()?.branch ??
          mentions.find((x) => x.index > at && x.index < start + first.index)?.branch ??
          month ??
          annual
        if (!branch) continue
        const expected = BRANCH_MAIN[BRANCHES.indexOf(branch)] ?? ''
        if (stem !== expected)
          issues.push({ text: m[0] + after, kind: 'position', found: stem, expected: [expected] })
      }
    }
  }
  // 逐月章之外按流年地支兜底，逐月小节按该月地支兜底
  scan(monthSection ? text.replace(monthSection, '\n') : text, undefined)
  bodies.forEach((body, index) => {
    const branch = months[index]?.branch
    scan(body, branch ? BRANCHES[BRANCH_KEYS.indexOf(branch)] : undefined)
  })
  return issues
}

// ---------- zh：五行偏旺偏弱 ----------

const ELEMENT_HANZI: Readonly<Record<string, string>> = {
  木: 'wood',
  火: 'fire',
  土: 'earth',
  金: 'metal',
  水: 'water',
}
const HIGH =
  '偏旺|偏多|偏重|偏強|偏强|過旺|过旺|旺盛|較旺|较旺|較重|较重|較高|较高|較多|较多|較強|较强|最旺|最多|最重|最高'
const LOW =
  '偏少|偏弱|偏輕|偏轻|偏低|不足|較少|较少|較輕|较轻|較弱|较弱|較低|较低|最少|最弱|最低|最輕|最轻'
const ELEMENT_CLAIM = new RegExp(
  `([木火土金水](?:[、與与和及]?[木火土金水]){0,4})(?:之氣|之气|的比例|比例|的力量|的占比|占比|氣|气)?(?:都|皆|均|也|則|则)?(${HIGH}|${LOW})`,
  'gu',
)

/** 句中前文写到某个月、流年、大运或年份时，说的是那段时间干支的五行（「謹慎月則多落在土金偏旺」） */
const TIME_CONTEXT = /月(?![柱令])|流年|大[運运]|年份|這一年|这一年/u
/** 后接条件或时间语境（「土與金偏多時」「土与金偏多则节奏沉重」「土、金偏旺宜少一点」「土金偏旺的年份」）说的是忌神多了会怎样，不是本命比例 */
const TIME_AFTER = /^(?:時|时|的時候|的时候|的年份|的月份|的月|之月|之年|則|则|就|便|宜)/u

export interface ElementBalanceIssue {
  readonly text: string
  readonly claim: 'high' | 'low'
  /** 与数据不符的五行（英文 key） */
  readonly elements: readonly string[]
}

/** zh：说偏旺的五行须高于平均占比、说偏少的须低于平均占比（按本命 strength.elements） */
export function elementBalanceIssues(
  text: string,
  locale: string,
  elements: readonly ElementShare[],
): ElementBalanceIssue[] {
  if (locale !== 'zh-Hant' && locale !== 'zh-Hans') return []
  const percent = new Map(elements.map((e) => [e.element, e.percent]))
  const issues: ElementBalanceIssue[] = []
  for (const m of text.matchAll(ELEMENT_CLAIM)) {
    // 同一句里前面写到流月、流年或大运时，说的是那个月 / 年干支的五行，不是本命比例（「8月（戊申月）與9月（己酉月）土金偏旺」）
    const index = m.index ?? 0
    const clause =
      text
        .slice(Math.max(0, index - 40), index)
        .split(/[。！？\n]/)
        .pop() ?? ''
    if (TIME_CONTEXT.test(clause) || TIME_AFTER.test(text.slice(index + m[0].length))) continue
    const claim = new RegExp(`^(?:${HIGH})$`).test(m[2] ?? '') ? 'high' : 'low'
    const wrong = [...new Set([...(m[1] ?? '')].flatMap((c) => ELEMENT_HANZI[c] ?? []))].filter(
      (key) => {
        const p = percent.get(key)
        if (p === undefined) return false
        return claim === 'high' ? p <= EVEN_SHARE : p >= EVEN_SHARE
      },
    )
    if (wrong.length) issues.push({ text: m[0], claim, elements: wrong })
  }
  return issues
}

// ---------- 候选 / candidate ----------

const CANDIDATE_WORD: Readonly<Record<string, RegExp>> = {
  'zh-Hant': /候選|候选/gu,
  'zh-Hans': /候选|候選/gu,
  ja: /候補/gu,
  ko: /후보/gu,
  en: /\bcandidates?\b/giu,
}

/** 正文里提示词的标记说法（顺畅月候选、smooth-month candidate），返回原文片段 */
export function candidateWordIssues(text: string, locale: string): string[] {
  const pattern = CANDIDATE_WORD[locale]
  if (!pattern) return []
  return [...text.matchAll(pattern)].map((m) => {
    const i = m.index ?? 0
    return text.slice(Math.max(0, i - 16), i + m[0].length + 8).replace(/\s+/g, ' ')
  })
}

// ---------- 汇总（生成后日志） ----------

export interface AnnualTextData {
  readonly strength: { readonly elements: readonly ElementShare[] }
  readonly annual: { readonly years: readonly { readonly branch: string }[] }
  readonly months: { readonly months: readonly TextMonth[] }
}

export interface AnnualTextIssues {
  readonly monthBranchTenGod: readonly MonthBranchTenGodIssue[]
  readonly mainHiddenStem: readonly MainHiddenStemIssue[]
  readonly elementBalance: readonly ElementBalanceIssue[]
  readonly candidateWord: readonly string[]
}

export function annualTextIssues(
  text: string,
  locale: string,
  title: string,
  data: AnnualTextData,
): AnnualTextIssues {
  const months = data.months.months
  return {
    monthBranchTenGod: monthBranchTenGodIssues(text, locale, title, months),
    mainHiddenStem:
      locale === 'en'
        ? mainHiddenStemIssues(text, title, months, data.annual.years[0]?.branch ?? '')
        : [],
    elementBalance: elementBalanceIssues(text, locale, data.strength.elements),
    candidateWord: candidateWordIssues(text, locale),
  }
}
