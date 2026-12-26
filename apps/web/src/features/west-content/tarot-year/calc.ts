import { isValidMonthDay, isValidYear, type MonthDay } from '../personal-year/calc.ts'

/**
 * 塔罗年度牌的两种算法（纯函数，只在浏览器里算）。2026-12-26 核对的公开来源：
 * - 通行算法 `tarot`：月 + 日 + 完整年份，再逐位相加到 ≤22，22 为 The Fool。
 *   https://www.bustle.com/life/tarot-card-of-your-year-2026
 *   https://www.excelsior.com.mx/estilo-de-vida/arcano-personal-2027-como-calcularlo-y-que-significa-cada-arcano
 * - Destiny Matrix `matrix`：日、月、年份各位之和各自先化到 ≤22，再相加，超过 22 逐位相加。
 *   https://luminamur.com/destiny-matrix/year-arcana/
 * 牌号按韦特体系：8 Strength、11 Justice。
 */
export const YEAR_CARD_COUNT = 22

/** 一步加法：`operands` 之和为 `result` */
export interface SumStep {
  readonly operands: readonly number[]
  readonly result: number
}

export interface YearCardSum {
  /** 1–22 */
  readonly card: number
  readonly steps: readonly SumStep[]
}

export interface YearCardResult extends MonthDay {
  readonly year: number
  readonly tarot: YearCardSum
  readonly matrix: YearCardSum
}

const digitsOf = (value: number) => [...String(value)].map(Number)
const add = (operands: readonly number[]): SumStep => ({
  operands,
  result: operands.reduce((sum, value) => sum + value, 0),
})

/** 逐位相加直到 ≤22，返回每一步 */
function reduce(value: number): { readonly value: number; readonly steps: readonly SumStep[] } {
  const steps: SumStep[] = []
  let current = value
  while (current > YEAR_CARD_COUNT) {
    const step = add(digitsOf(current))
    steps.push(step)
    current = step.result
  }
  return { value: current, steps }
}

function sumOf(operands: readonly number[]): YearCardSum {
  const total = add(operands)
  const reduced = reduce(total.result)
  return { card: reduced.value, steps: [total, ...reduced.steps] }
}

/** 出生月日 + 年份 → 两种算法的牌；`dayFirst` 只影响算式里月、日的先后（西语先写日）。输入无效时返回 null */
export function yearCardOf(
  input: MonthDay & { readonly year: number },
  dayFirst = false,
): YearCardResult | null {
  if (!isValidMonthDay(input) || !isValidYear(input.year)) return null
  const { month, day, year } = input
  const order = (d: number) => (dayFirst ? [d, month] : [month, d])
  const reducedDay = reduce(day)
  // 年份总是先写成各位之和，再看是否仍大于 22（如 1999 → 28 → 10）
  const yearSum = add(digitsOf(year))
  const reducedYear = reduce(yearSum.result)
  const matrix = sumOf([...order(reducedDay.value), reducedYear.value])
  return {
    month,
    day,
    year,
    tarot: sumOf([...order(day), year]),
    matrix: {
      card: matrix.card,
      steps: [...reducedDay.steps, yearSum, ...reducedYear.steps, ...matrix.steps],
    },
  }
}

/** 表单里哪一项不对：缺月只标月；日按所选月份的天数判断（没选月时按 31 天），2 月 31 日只标日 */
export function wrongFields(input: MonthDay): { readonly month: boolean; readonly day: boolean } {
  const month = !isValidMonthDay({ month: input.month, day: 1 })
  return { month, day: !isValidMonthDay({ month: month ? 1 : input.month, day: input.day }) }
}

export function stepText({ operands, result }: SumStep): string {
  return `${operands.join(' + ')} = ${result}`
}

/** 上一张 / 下一张：1–22 首尾相接 */
export function neighborCard(card: number, offset: 1 | -1): number {
  return ((card - 1 + offset + YEAR_CARD_COUNT) % YEAR_CARD_COUNT) + 1
}

/** 年度牌编号 → 站内牌 id（22 为 The Fool，major-00） */
export function yearCardId(card: number): string {
  return `major-${String(card % YEAR_CARD_COUNT).padStart(2, '0')}`
}
