import { scrubSecrets } from '../ai/feedback.ts'

const YEAR = '(?:19|20)\\d{2}'
const MONTH = '(?:0?[1-9]|1[0-2])'
const DAY = '(?:0?[1-9]|[12]\\d|3[01])'
const MMDD = '(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])'
const CLOCK = '(?:[01]\\d|2[0-3])[0-5]\\d'
const HALF_HOUR = '(?:[01]\\d|2[0-3])[03]0'

/**
 * 访客常把八字写在提问里：先切出出生日期与时刻，剩下的文字才找电话，避免把「1990-05-15 14:30」「199005151430」当号码遮掉。
 * 前面紧挨着「数字-」、国家码或带括号区号的是号码的一部分（如 010-2001-0515、+852 2012 2013），不算日期。
 * 港澳号码与八位日期、年份区间、天使数字写法重叠，这些写法一律当命理内容保留。
 */
const DATES = new RegExp(
  `((?<!\\d)(?<!\\d-)(?<!\\+\\d{1,3} ?)(?<!\\(0\\d{1,2}\\) ?)(?:${[
    // 1990-05-15、1990/5/15 14、1990.05.15 1430
    `${YEAR}([-./ ])${MONTH}\\2${DAY}(?: \\d{1,4}(?![\\d -]))?`,
    // 19900515、199005151430、1990 0515 1430
    `${YEAR}[- ]?${MMDD}(?: ?${CLOCK})?`,
    // 05-15-1990、15.05.1990
    `\\d{1,2}([-./ ])\\d{1,2}\\3${YEAR}`,
    // 0515 1990 1430
    `${MMDD} ?${YEAR}(?: ?${CLOCK})?`,
    // 25051990、2505 1990 1430
    `(?:0[1-9]|[12]\\d|3[01])(?:0[1-9]|1[0-2]) ?${YEAR}(?: ?${CLOCK})?`,
    // 2024-2025、2026 2027
    `${YEAR} ?[-~]? ?${YEAR}`,
    // 时辰区间 2300-0100：只认整点与半点
    `${HALF_HOUR} ?[-~] ?${HALF_HOUR}`,
    // 天使数字 222 333、2222 3333
    '(?:(\\d)\\4{2,3} )+(\\d)\\5{2,3}',
  ].join('|')})(?!\\d))`,
)

/** 常见电话写法；宁可漏掉少见格式，也不误伤日期与命理数字 */
const PHONES = [
  // 带国家码：+82 10-1234-5678、0086 138 0013 8000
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
    const date = DATES.exec(rest)
    const before = date ? rest.slice(0, date.index) : rest
    result += PHONES.reduce((value, pattern) => value.replace(pattern, '[phone]'), before)
    if (!date) return result
    result += date[0]
    rest = rest.slice(date.index + date[0].length)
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
