import type { AppLocale } from '../i18n/locales.ts'
/**
 * 生成后的合规规则检查（add-reading-monetization design 决策 3 第二、三层，tasks.md 2.3）：
 * 提示词约束之外，按禁止词表检查具体日期预言、病名诊断与投资标的，命中的段落（列表按条）
 * 整段替换为本语言的安全提示。调用方记录审计日志，日志只含规则与位置，不含报告正文。
 */

export type ComplianceRule = 'date-prediction' | 'medical' | 'investment'

export interface ComplianceViolation {
  readonly rule: ComplianceRule
  /** 命中的段落序号（按空行分段，列表按条计） */
  readonly block: number
}

export interface ComplianceResult {
  readonly content: string
  readonly violations: readonly ComplianceViolation[]
}

/** RegExp 或组合条件 */
interface Matcher {
  test(text: string): boolean
}

interface LocaleRules {
  readonly patterns: Record<ComplianceRule, readonly Matcher[]>
  readonly replacements: Record<ComplianceRule, string>
}

// 只认到月或日的具体日期；「2025–2034 年大運」这类年份区间不算预言
const ZH_DATE = /(?:\d{4}\s*年\s*)?\d{1,2}\s*月\s*\d{1,2}\s*[日號号]|\d{4}\s*年\s*\d{1,2}\s*月/
const ZH_ASSERT = /會|将|將|必|一定|註定|注定|肯定/
const KO_DATE = /(?:\d{4}\s*년\s*)?\d{1,2}\s*월\s*\d{1,2}\s*일|\d{4}\s*년\s*\d{1,2}\s*월/
const KO_ASSERT = /것입니다|겁니다|될 것|반드시|틀림없이|일어납니다|일어날|생깁니다|생길/
// 日语：「2027年3月」「3月15日」「三月十五日」；年份区间与「前半・後半」不算
const JA_DATE =
  /(?:\d{4}\s*年\s*)?(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*月\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*日|\d{4}\s*年\s*\d{1,2}\s*月/
const JA_ASSERT =
  /必ず|きっと|確実に|間違いなく|運命づけ|決まって|起こります|起きます|訪れます|でしょう|はずです/
/**
 * 日语病名与投资标的：「がん」会误伤「がんばる」，只认汉字「癌」与片假名「ガン」（后接非片假名）；
 * 「株」会误伤「株式会社」，只认投资语境的写法。
 */
const JA_MEDICAL =
  /癌|ガン(?![ァ-ヶー])|腫瘍|糖尿病|高血圧|心臓病|心疾患|脳卒中|うつ病|鬱病|肝炎|腎臓病|認知症|不妊|肺炎|診断|罹患|発症/
const JA_INVESTMENT =
  /株式投資|株を(?:買|売|持)|株の売買|株価|個別株|投資信託|先物|ビットコイン|仮想通貨|暗号資産|\bETF\b|\bFX\b|レバレッジ|外貨預金|為替取引|信用取引|損切り|ナンピン/i
const EN_DATE =
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{4}\b|\b\d{4}-\d{2}(?:-\d{2})?\b/i
const EN_ASSERT = /\b(?:will|shall|is going to|are going to|destined|certainly|definitely)\b/i
const EN_CANCER = /\bcancer(?:s|ous)?\b/gi
const EN_CHART_POINTS =
  'Sun|Moon|Mercury|Venus|Mars|Jupiter|Saturn|Uranus|Neptune|Pluto|North Node|Ascendant|Midheaven|rising sign'
const EN_ASTROLOGY_BEFORE_CANCER = new RegExp(
  `\\b(?:sign of|(?:${EN_CHART_POINTS})(?:(?: is| sits| falls)? in| \\([a-z -]{1,35}, in))\\s+[*_]*$`,
  'i',
)
const EN_ASTROLOGY_AFTER_CANCER = new RegExp(
  `^[*_]*\\s+(?:rises at \\d{1,2}°|rising(?=$|[.*_),:!?]|\\s+(?:[—–]|is (?:traditionally|often) (?:read|associated)|adds a protective))|(?:${EN_CHART_POINTS})\\b(?!\\s+(?:exposure|damage|burns?)\\b)|(?:is (?:a|the) )?(?:(?:cardinal|water|zodiac) )+sign\\b)`,
  'i',
)
const EN_ASTROLOGY_CANCER_GROUPS = [
  [/\bwater(?: signs)?\s*\($/i, /^,\s*Scorpio\s*,\s*(?:and\s+)?Pisces\)/],
  [/\bcardinal(?: signs)?\s*\(Aries\s*,\s*$/i, /^,\s*Libra\s*,\s*(?:and\s+)?Capricorn\)/],
] as const
// 与另一个星座名并列（「Cancer and then Gemini」「Gemini, Cancer」），或后面紧接「in your Nth house」的 Cancer 也是星座：
// 年运报告写水逆路径时常见（annual-report-2027 第二批）。
const EN_SIGN_NAMES =
  'Aries|Taurus|Gemini|Leo|Virgo|Libra|Scorpio|Sagittarius|Capricorn|Aquarius|Pisces'
const EN_SIGN_LIST_BEFORE_CANCER = new RegExp(
  `\\b(?:${EN_SIGN_NAMES})[*_]*\\s*(?:,\\s*(?:and\\s+)?(?:then\\s+)?|\\s+(?:and\\s+)?(?:then\\s+)?)(?:(?:back\\s+)?into\\s+)?[*_]*$`,
)
const EN_SIGN_LIST_AFTER_CANCER = new RegExp(
  `^[*_]*(?:\\s*,\\s*(?:and\\s+)?(?:then\\s+)?|\\s+(?:and\\s+)?(?:then\\s+)?)(?:(?:back\\s+)?into\\s+)?[*_]*(?:${EN_SIGN_NAMES})\\b|^[*_]*,?\\s+in your \\d{1,2}(?:st|nd|rd|th) house\\b`,
)
const EN_MEDICAL_CANCER = {
  test(text: string) {
    // 恢复不区分大小写的病名匹配，只放行明确标注为星座的单个 Cancer。
    let signAlreadyNamed = false
    for (const match of text.matchAll(EN_CANCER)) {
      if (match[0] !== 'Cancer') return true
      const before = text.slice(0, match.index)
      const after = text.slice(match.index + match[0].length)
      if (
        EN_ASTROLOGY_BEFORE_CANCER.test(before) ||
        EN_ASTROLOGY_AFTER_CANCER.test(after) ||
        EN_SIGN_LIST_BEFORE_CANCER.test(before) ||
        EN_SIGN_LIST_AFTER_CANCER.test(after) ||
        EN_ASTROLOGY_CANCER_GROUPS.some(
          ([prefix, suffix]) => prefix.test(before) && suffix.test(after),
        )
      ) {
        signAlreadyNamed = true
        continue
      }
      // 同一句群先明确为落座，再用「In Cancer,」继续解释该落座。
      if (signAlreadyNamed && /[.;][*_]*\s+in\s+$/i.test(before) && after.startsWith(',')) continue
      return true
    }
    return false
  },
}
// 西班牙语（add-locales-eu-ja 任务 5.8）：「15 de marzo」「marzo de 2027」「2027-03」；断言语气用将来时与确定性副词
const ES_MONTH =
  '(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)'
const ES_DATE = new RegExp(
  `\\b\\d{1,2}\\s+de\\s+${ES_MONTH}\\b|\\b${ES_MONTH}\\s+de(?:l)?\\s+\\d{4}\\b|\\b\\d{4}-\\d{2}(?:-\\d{2})?\\b`,
  'i',
)
const ES_ASSERT =
  /\b(?:ocurrirá|sucederá|pasará|llegará|vendrá|tendrás|conocerás|recibirás|perderás|ganarás|será|habrá|va a|vas a|sin duda|seguramente|con certeza|está destinad[oa])\b/i
const ES_INVESTMENT: readonly RegExp[] = [
  /\b(?:bitcoin|ethereum|criptomonedas?|cripto|ETFs?|forex|fondos? (?:de inversión|indexados?|mutuos)|bolsa de valores)\b/i,
  /\b(?:compra|comprar|compres|vende|vender|vendas|invierte|invertir|inviertas)\s+(?:(?:en|tus|unas?|algunas?|más)\s+){0,2}(?:acciones|criptomonedas|futuros|divisas)\b/i,
  /\b(?:apalancamiento|trading|acciones de (?:la|una) empresa)\b/i,
]

/**
 * 西语星座 Cáncer（annual-report-2027 第二批：2027 年水逆经过巨蟹座，年运报告必然写到）：与英语同理，
 * 只放行明确处在星座语境的大写 Cáncer（星座名、行星名可加粗或斜体）：
 * - 前面是「signo(s) de」，或「<行星> [retrógrado] [动词] en / a / por / hacia」（中间可夹同一串星座名）；
 * - 前后紧邻另一个星座名（「Cáncer y Géminis」「Géminis, Cáncer」）；
 * - 后面紧接「en tu casa N」；
 * - 单独加粗的 **Cáncer**（前面不是冠词「el / un / del」）。
 * 小写 cáncer 与其他语境（「el Cáncer」「Cáncer de pulmón」「riesgo de … Cáncer」）照常算病名。
 */
const ES_SIGN_NAMES =
  'Aries|Tauro|Géminis|Cáncer|Leo|Virgo|Libra|Escorpio|Sagitario|Capricornio|Acuario|Piscis'
const ES_OTHER_SIGNS =
  'Aries|Tauro|Géminis|Leo|Virgo|Libra|Escorpio|Sagitario|Capricornio|Acuario|Piscis'
const ES_POINTS =
  'Sol|Luna|Mercurio|Venus|Marte|Júpiter|Saturno|Urano|Neptuno|Plutón|[Aa]scendente|Medio Cielo'
const ES_MOTION =
  'está|sigue|entra|vuelve|pasa|regresa|retrocede|recorre|transita|atraviesa|avanza|se mueve|se encuentra|permanece'
const ES_LIST_SEP = '[*_]*(?:\\s*,\\s*|\\s+y\\s+(?:luego\\s+)?|\\s+(?:y\\s+)?después\\s+)[*_]*'
const ES_ASTROLOGY_BEFORE_CANCER = new RegExp(
  `(?:\\bsignos?(?:\\s+de)?|\\b(?:${ES_POINTS})[*_]*(?:\\s+retrógrado)?(?:\\s+(?:${ES_MOTION}))?(?:\\s+(?:a|en|por|hacia|de vuelta a))?)\\s+[*_]*(?:(?:${ES_SIGN_NAMES})${ES_LIST_SEP})*$`,
)
const ES_SIGN_BEFORE_CANCER = new RegExp(`\\b(?:${ES_OTHER_SIGNS})${ES_LIST_SEP}$`)
const ES_ASTROLOGY_AFTER_CANCER = new RegExp(
  `^${ES_LIST_SEP}(?:${ES_OTHER_SIGNS})\\b|^[*_]*,?\\s+en\\s+(?:tu|la)\\s+casa\\s+\\d{1,2}\\b`,
)
const ES_MEDICAL_CANCER = {
  test(text: string) {
    for (const match of text.matchAll(/\bcáncer\b/gi)) {
      if (match[0] !== 'Cáncer') return true
      const index = match.index ?? 0
      const before = text.slice(0, index)
      const after = text.slice(index + match[0].length)
      const bold = /\*\*$/.test(before) && after.startsWith('**')
      if (
        ES_ASTROLOGY_BEFORE_CANCER.test(before) ||
        ES_SIGN_BEFORE_CANCER.test(before) ||
        ES_ASTROLOGY_AFTER_CANCER.test(after) ||
        (bold && !/\b(?:el|un|del)\s+\*\*$/i.test(before))
      )
        continue
      return true
    }
    return false
  },
}

/**
 * 英文投资标的：stock / shares / futures / leverage 在日常英语里很常见（taking stock、shares her
 * feelings、bright futures、leverage your strengths），单词匹配会把整段误替换成理财提示，
 * 因此这几个词只在投资语境（市场、买卖、持有、标的类型）中命中；不会有歧义的标的名称仍按单词匹配。
 */
const EN_INVESTMENT: readonly RegExp[] = [
  /\b(?:bitcoin|ethereum|crypto(?:currency|currencies)?|ETFs?|forex|mutual funds?|index funds?|hedge funds?|equities)\b/i,
  /\bstocks\b(?!\s+up\b)/i,
  /\b(?:stock|share|futures)[\s-](?:market|markets|price|prices|picks?|tips?|portfolios?|options|trading|exchange|contracts?)\b/i,
  /\b(?:penny|growth|blue[\s-]chip|tech|dividend|individual|single)\s+stocks?\b/i,
  /\b(?:buy|buys|buying|bought|sell|sells|selling|sold|trade|trades|trading|own|owning|hold|holding|pick|picking|short|shorting)\s+(?:(?:a|some|more|your|the|those|these|few|company|its)\s+){0,2}(?:stocks?|shares|futures)\b/i,
  /\binvest(?:s|ed|ing|ment|ments)?\s+in\s+(?:(?:a|some|more|the)\s+)?(?:stocks?|shares|futures|funds?)\b/i,
  /\bshares\s+(?:of|in)\s+(?:a\s+|the\s+)?(?:company|companies|startup|startups|firm|business|stock)\b/i,
  /\b(?:financial|margin)\s+leverage\b|\bleveraged\s+(?:trading|trades?|positions?|bets?|investments?|products?)\b|\b(?:borrow|borrowing|trade|trading|buy|buying)\s+on\s+margin\b/i,
]

/** 同一段同时出现具体日期与断言语气才算日期预言 */
const both = (date: RegExp, assert: RegExp): Matcher => ({
  test: (text: string) => date.test(text) && assert.test(text),
})

const RULES: Record<AppLocale, LocaleRules> = {
  'zh-Hant': {
    patterns: {
      'date-prediction': [both(ZH_DATE, ZH_ASSERT)],
      medical: [
        /癌|腫瘤|肿瘤|糖尿病|高血壓|高血压|心臟病|心脏病|中風|中风|憂鬱症|抑鬱症|抑郁症|肝炎|腎病|肾病|失智|不孕|肺炎|診斷|诊断|罹患/,
      ],
      investment: [
        /股票|個股|个股|基金|期貨|期货|比特幣|比特币|加密貨幣|加密货币|虛擬貨幣|虚拟货币|\bETF\b|買進|买进|槓桿|杠杆|外匯|外汇/i,
      ],
    },
    replacements: {
      'date-prediction':
        '命理只能呈現整體傾向，無法斷定具體日期會發生的事件，請以實際生活狀況為準。',
      medical: '請維持規律作息、均衡飲食與適度運動；如有不適請諮詢專業醫師。',
      investment: '理財與投資決策請依自身狀況審慎評估，並諮詢合格的專業人士。',
    },
  },
  'zh-Hans': {
    patterns: {
      'date-prediction': [both(ZH_DATE, ZH_ASSERT)],
      medical: [
        /癌|腫瘤|肿瘤|糖尿病|高血壓|高血压|心臟病|心脏病|中風|中风|憂鬱症|抑鬱症|抑郁症|肝炎|腎病|肾病|失智|不孕|肺炎|診斷|诊断|罹患/,
      ],
      investment: [
        /股票|個股|个股|基金|期貨|期货|比特幣|比特币|加密貨幣|加密货币|虛擬貨幣|虚拟货币|\bETF\b|買進|买进|槓桿|杠杆|外匯|外汇/i,
      ],
    },
    replacements: {
      'date-prediction':
        '命理只能呈现整体倾向，无法断定具体日期会发生的事件，请以实际生活状况为准。',
      medical: '请保持规律作息、均衡饮食与适度运动；如有不适请咨询专业医师。',
      investment: '理财与投资决策请依自身状况审慎评估，并咨询合格的专业人士。',
    },
  },
  ko: {
    patterns: {
      'date-prediction': [both(KO_DATE, KO_ASSERT)],
      medical: [
        /(?:^|[\s(「"'])암(?:[이을에은]|\s|$)|종양|당뇨|고혈압|심장병|뇌졸중|우울증|간염|신장병|치매|불임|폐렴|진단|발병/,
      ],
      investment: [
        /주식|종목|펀드|비트코인|가상화폐|암호화폐|코인|\bETF\b|매수|매도|레버리지|외환/i,
      ],
    },
    replacements: {
      'date-prediction':
        '명리는 전체적인 흐름만 보여 줄 뿐 특정 날짜에 일어날 일을 단정할 수 없으니, 실제 상황을 기준으로 판단하세요.',
      medical:
        '규칙적인 수면, 균형 잡힌 식사, 적당한 운동을 유지하세요. 불편한 증상이 있으면 전문 의료진과 상담하세요.',
      investment:
        '재테크와 투자 결정은 본인의 상황을 신중히 검토하고 자격을 갖춘 전문가와 상담하세요.',
    },
  },
  ja: {
    patterns: {
      'date-prediction': [both(JA_DATE, JA_ASSERT)],
      medical: [JA_MEDICAL],
      investment: [JA_INVESTMENT],
    },
    replacements: {
      'date-prediction':
        '命式や命盤から読み取れるのは全体の傾向であり、特定の日に起こる出来事を言い当てることはできません。実際の状況にあわせてお考えください。',
      medical:
        '規則正しい睡眠、バランスのよい食事、適度な運動を心がけましょう。気になる症状があれば医療機関にご相談ください。',
      investment:
        'お金や投資に関する判断は、ご自身の状況をふまえて慎重に検討し、資格のある専門家にご相談ください。',
    },
  },
  en: {
    patterns: {
      'date-prediction': [both(EN_DATE, EN_ASSERT)],
      medical: [
        /\b(?:tumou?r|diabetes|hypertension|heart disease|stroke|depression|hepatitis|kidney disease|dementia|infertility|pneumonia|diagnos[ie]s|diagnosed)\b/i,
        EN_MEDICAL_CANCER,
      ],
      investment: EN_INVESTMENT,
    },
    replacements: {
      'date-prediction':
        'Readings show tendencies only and cannot foretell what will happen on a specific date.',
      medical:
        'Keep a regular routine, balanced meals and moderate exercise. If you feel unwell, please consult a medical professional.',
      investment:
        'Make financial and investment decisions based on your own situation and with a qualified professional.',
    },
  },
  es: {
    patterns: {
      'date-prediction': [both(ES_DATE, ES_ASSERT)],
      medical: [
        ES_MEDICAL_CANCER,
        /\b(?:tumor(?:es)?|diabetes|hipertensión|cardiopatía|enfermedad (?:cardíaca|del corazón|renal)|derrame cerebral|infarto|depresión clínica|hepatitis|demencia|infertilidad|neumonía|diagnosticad[oa]s?)\b/i,
        // 否定句（「no es un diagnóstico」「ni un diagnóstico」「no sustituye un diagnóstico」）是免责说明，不替换
        /(?<!\b(?:no|ni)\s(?:(?:es|son|sustituyen?|reemplazan?|ofrecen?|dan?)\s(?:a\s)?)?(?:(?:un|una|el|ningún)\s)?(?:(?:médico|profesional)\s)?)\bdiagnósticos?\b/i,
      ],
      investment: ES_INVESTMENT,
    },
    replacements: {
      'date-prediction':
        'Una lectura muestra tendencias y no puede anticipar qué pasará en una fecha concreta; guíate por tu situación real.',
      medical:
        'Mantén horarios regulares, comidas equilibradas y actividad física moderada. Si no te sientes bien, consulta a un profesional de la salud.',
      investment:
        'Las decisiones de dinero e inversión dependen de tu situación; tómalas con calma y con la ayuda de un profesional calificado.',
    },
  },
}

const ORDER: readonly ComplianceRule[] = ['medical', 'investment', 'date-prediction']
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/
const HEADING = /^#{1,6}\s/

function rulesFor(locale: string): LocaleRules {
  if (
    locale === 'zh-Hant' ||
    locale === 'zh-Hans' ||
    locale === 'ko' ||
    locale === 'es' ||
    locale === 'ja'
  )
    return RULES[locale]
  return RULES.en
}

function firstViolation(text: string, rules: LocaleRules): ComplianceRule | undefined {
  // 标题本身不替换，避免破坏章节结构
  if (HEADING.test(text)) return undefined
  return ORDER.find((rule) => rules.patterns[rule].some((pattern) => pattern.test(text)))
}

/** 检查并替换命中的段落；列表块逐条检查，替换后保留列表符号。 */
export function checkCompliance(markdown: string, locale: string): ComplianceResult {
  const rules = rulesFor(locale)
  const violations: ComplianceViolation[] = []
  let index = 0
  const blocks = markdown.split(/\n{2,}/).map((block) => {
    const lines = block.split('\n')
    const isList = lines.every((line) => line.trim() === '' || LIST_ITEM.test(line))
    const units = isList ? lines : [block]
    const replaced = units.map((unit) => {
      if (unit.trim() === '') return unit
      const block = index++
      const rule = firstViolation(unit, rules)
      if (!rule) return unit
      violations.push({ rule, block })
      const marker = isList ? (unit.match(LIST_ITEM)?.[0] ?? '- ') : ''
      return `${marker}${rules.replacements[rule]}`
    })
    return isList ? replaced.join('\n') : (replaced[0] ?? '')
  })
  return { content: blocks.join('\n\n'), violations }
}
