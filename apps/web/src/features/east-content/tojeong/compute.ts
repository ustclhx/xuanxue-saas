import type { TojeongResult } from '@xuanxue/bazi/tojeong'
import { TOJEONG_DEFAULT_YEAR } from './paths.ts'

export type Calendar = 'solar' | 'lunar'
export type FormError = 'date' | 'leap' | 'target'

/** 结果：自己计算（带出生资料换算与中间数）或经分享链接打开（只有괘 번호与年份） */
export type Outcome =
  | { kind: 'computed'; calendar: Calendar; result: TojeongResult }
  | { kind: 'shared'; gwae: number; year: number }

const toInt = (value: FormDataEntryValue | null) => {
  const text = String(value ?? '').trim()
  return /^\d{1,4}$/.test(text) ? Number(text) : Number.NaN
}

/** 表单值 → 引擎计算；引擎在提交时按需加载（个人工具，首屏不加载 tyme4ts） */
export async function computeTojeong(
  data: FormData,
): Promise<{ ok: true; outcome: Outcome } | { ok: false; error: FormError }> {
  const calendar: Calendar = data.get('calendar') === 'lunar' ? 'lunar' : 'solar'
  const birth = {
    year: toInt(data.get('year')),
    month: toInt(data.get('month')),
    day: toInt(data.get('day')),
  }
  const target = Number(data.get('target') ?? TOJEONG_DEFAULT_YEAR)
  if (!Object.values(birth).every(Number.isInteger)) return { ok: false, error: 'date' }
  const { tojeongGwae } = await import('@xuanxue/bazi/tojeong')
  try {
    const result = tojeongGwae(
      { birth, calendar, leapMonth: calendar === 'lunar' && data.get('leap') === 'on' },
      target,
    )
    return { ok: true, outcome: { kind: 'computed', calendar, result } }
  } catch (error) {
    if (error instanceof RangeError) return { ok: false, error: 'target' }
    const issues = (error as { issues?: readonly { field: string }[] }).issues
    if (issues?.some((issue) => issue.field === 'leapMonth')) return { ok: false, error: 'leap' }
    return { ok: false, error: 'date' }
  }
}
