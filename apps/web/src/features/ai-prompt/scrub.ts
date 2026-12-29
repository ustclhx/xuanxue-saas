import { scrubSecrets } from '../ai/feedback.ts'

const YEAR = '(?:19|20)\\d{2}'
const MONTH = '(?:0?[1-9]|1[0-2])'
const DAY = '(?:0?[1-9]|[12]\\d|3[01])'
const MMDD = '(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])'
const CLOCK = '(?:[01]\\d|2[0-3])[0-5]\\d'
const HALF_HOUR = '(?:[01]\\d|2[0-3])[03]0'
/** 前面不是 0 开头的区号；日期、时刻、时区里的两位数（14:05、GMT+08）不算区号 */
const NO_AREA = '(?<!(?<![\\d:/.+-])0[1-9]\\d?[ .-]?)'

/** 三段日期，两处分隔符相同 */
const dated = (parts: [string, string, string]) =>
  `(?:${['-', '\\.', '/', ' '].map((separator) => parts.join(separator)).join('|')})`

/** 认得的完整出生日期写法：识别日期与判断号码在哪里收尾都用这一份 */
const CLEAR_DATES = [
  // 1990-05-15、1990/5/15 14、1990.05.15 1430
  `${dated([YEAR, MONTH, DAY])}(?: \\d{1,4}(?![\\d -]))?`,
  // 19900515、199005151430、1990 0515 1430
  `${YEAR}[- ]?${MMDD}(?: ?${CLOCK})?`,
  // 05-15-1990、15.05.1990
  dated(['\\d{1,2}', '\\d{1,2}', YEAR]),
  // 0515 1990 1430
  `${MMDD} ?${YEAR}(?: ?${CLOCK})?`,
]
/** 25051990、2505 1990 1430：与八位号码同形 */
const DDMM_YEAR = `(?:0[1-9]|[12]\\d|3[01])(?:0[1-9]|1[0-2]) ?${YEAR}(?: ?${CLOCK})?`
const FULL_DATE = `(?:${[...CLEAR_DATES, DDMM_YEAR].join('|')})(?!\\d)`

/**
 * 号码里的数字，中间可以有空格、横线、点和括号。够最短位数后，下一段是完整日期就收尾：
 * 日期至少 6 位，加上最短位数已超过号码的最长位数，不会是号码中段。
 */
const digits = (min: number, max = min) =>
  `(?:[ ().-]{0,3}\\d){${min}}(?:(?![ ().-]{1,3}${FULL_DATE})[ ().-]{0,3}\\d){0,${max - min}}(?!\\d)`

/**
 * 国际号码：`+` 与 `00` 前缀走同一个判断，先于日期识别，号码中间像年份或日期的一段不会漏出来。
 * 常见国家码按当地号码位数收尾，不吃掉后面的出生日期；`00` 后面直接接日期的是时刻（14:00 2024-2025、0030 1990-05-15）。
 */
const INTERNATIONAL = new RegExp(
  `(?:(?<!\\d)\\+|(?<![\\d:])00(?!(?:[0-5]\\d)? +(?:${YEAR}|${MMDD} ?${YEAR}|${DAY}[-./]${DAY}[-./]\\d)))[ ().-]{0,3}(?:${[
    `(?:85[23]|65)${digits(8)}`,
    `886${digits(8, 10)}`,
    `82${digits(8, 11)}`,
    `81${digits(9, 11)}`,
    `86${digits(10, 12)}`,
    `60${digits(8, 11)}`,
    `44${digits(9, 11)}`,
    `7(?! *${FULL_DATE})${digits(10)}`,
    `1(?:[ ().-]{1,3}|(?=\\d{3}))[2-9]${digits(9)}`,
    // 其他国家码
    `[2-9]\\d${digits(7, 12)}`,
  ].join('|')})`,
)

/**
 * 访客常把八字写在提问里：先切出出生日期与时刻，剩下的文字才找电话，避免把「1990-05-15 14:30」「199005151430」当号码遮掉。
 * 前面紧挨着「数字-」或带括号区号的是号码的一部分（如 010-2001-0515、(02) 2012-2013），不算日期。
 * 港澳号码与八位日期、年份区间、天使数字写法重叠，这些写法一律当命理内容保留。
 */
const DATES = new RegExp(
  `((?<!\\d)(?<!\\d-)(?<!\\(0\\d{1,2}\\) ?)(?:${[
    ...CLEAR_DATES,
    // 以下几种与八位号码同形，前面有区号时算号码（02 2012 2013、010 2222 3333）
    `${NO_AREA}${DDMM_YEAR}`,
    // 2024-2025、2026 2027
    `${NO_AREA}${YEAR} ?[-~]? ?${YEAR}`,
    // 时辰区间 2300-0100：只认整点与半点
    `${NO_AREA}${HALF_HOUR} ?[-~] ?${HALF_HOUR}`,
    // 天使数字 222 333、2222 3333
    `${NO_AREA}(?:(\\d)\\2{2,3} )+(\\d)\\3{2,3}`,
  ].join('|')})(?!\\d))`,
)

/** 常见电话写法；宁可漏掉少见格式，也不误伤日期与命理数字 */
const PHONES = [
  // 带国家码但位数不合常见写法的（合的由 INTERNATIONAL 先识别）
  /(?<!\d)(?:\+|00)\d[\d ().-]{6,17}\d/g,
  // 0 开头的手机与市话：0912-345-678、010-1234-5678、03-1234-5678、02-1234-5678
  /(?<!\d)\(?0\d{1,3}\)?[ .-]?\d{3,4}[ .-]?\d{3,4}(?!\d)/g,
  // 中国大陆手机
  /(?<!\d)1[3-9]\d[ -]?\d{4}[ -]?\d{4}(?!\d)/g,
  // 北美：(415) 555-2671、415-555-2671
  /(?<!\d)\(?[2-9]\d{2}\)?[ .-]?\d{3}[ .-]\d{4}(?!\d)/g,
  // 港澳新八位号码（2、3 开头是香港固网）
  /(?<!\d)[235-9]\d{3}[ -]?\d{4}(?!\d)/g,
]

function maskPhones(text: string): string {
  let result = ''
  let rest = text
  for (;;) {
    const phone = INTERNATIONAL.exec(rest)
    const date = DATES.exec(rest)
    const next = phone && (!date || phone.index <= date.index) ? phone : date
    const before = next ? rest.slice(0, next.index) : rest
    result += PHONES.reduce((value, pattern) => value.replace(pattern, '[phone]'), before)
    if (!next) return result
    result += next === phone ? '[phone]' : next[0]
    rest = rest.slice(next.index + next[0].length)
  }
}

const EMAIL = /[\w.%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi

/** 全角 ASCII 与全角空格转成半角：中日韩输入法常打出全角数字与符号 */
const toHalfWidth = (text: string) =>
  text
    .replace(/[！-～]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')

/** 入库前清洗：先统一成半角（存的也是半角），再遮密钥（与对话反馈同一套）、邮箱、电话 */
export function scrubPrompt(text: string): string {
  return maskPhones(scrubSecrets(toHalfWidth(text)).replace(EMAIL, '[email]'))
}
