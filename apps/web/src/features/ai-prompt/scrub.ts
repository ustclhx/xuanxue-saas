import { scrubSecrets } from '../ai/feedback.ts'

const YEAR = '(?:19|20)\\d{2}'
const MONTH = '(?:0?[1-9]|1[0-2])'
const DAY = '(?:0?[1-9]|[12]\\d|3[01])'
const MMDD = '(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])'
const CLOCK = '(?:[01]\\d|2[0-3])[0-5]\\d'

/**
 * 访客常把八字写在提问里：先切出出生日期与时刻，剩下的文字才找电话，避免把「1990-05-15 14:30」「199005151430」当号码遮掉。
 * 年份前面紧挨着「数字-」的是号码中段（如 010-2001-0515），不算日期。
 */
const DATES = new RegExp(
  `((?<!\\d)(?<!\\d-)(?:${[
    // 1990-05-15、1990/5/15 14、1990.05.15 1430
    `${YEAR}([-./ ])${MONTH}\\2${DAY}(?: \\d{1,4}(?![\\d -]))?`,
    // 19900515、199005151430、1990 0515 1430
    `${YEAR}[- ]?${MMDD}(?: ?${CLOCK})?`,
    // 05-15-1990、15.05.1990
    `\\d{1,2}([-./ ])\\d{1,2}\\3${YEAR}`,
    // 0515 1990 1430
    `${MMDD} ?${YEAR}(?: ?${CLOCK})?`,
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
  // 港澳新八位号码
  /(?<!\d)[5-9]\d{3}[ -]?\d{4}(?!\d)/g,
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

const EMAIL = /[\w.%+-]+[@＠][a-z0-9-]+(?:\.[a-z0-9-]+)+/gi

/** 入库前清洗：密钥（与对话反馈同一套）、邮箱、电话 */
export function scrubPrompt(text: string): string {
  return maskPhones(scrubSecrets(text).replace(EMAIL, '[email]'))
}
