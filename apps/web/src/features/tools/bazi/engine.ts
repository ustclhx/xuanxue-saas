import type { BirthInput, InputIssue } from '@xuanxue/bazi'

/**
 * 排盘引擎按需加载（决策 6）：表单与说明文字先渲染，提交或聚焦表单时才 import()。
 * 八字与紫微分两个 chunk，八字页面不加载 iztro。
 */
let bazi: Promise<typeof import('@xuanxue/bazi')> | undefined
let ziwei: Promise<typeof import('@xuanxue/bazi/ziwei')> | undefined

export function loadBazi() {
  bazi ??= import('@xuanxue/bazi').catch((error: unknown) => {
    // 网络失败后允许重试
    bazi = undefined
    throw error
  })
  return bazi
}

export function loadZiwei() {
  ziwei ??= import('@xuanxue/bazi/ziwei').catch((error: unknown) => {
    ziwei = undefined
    throw error
  })
  return ziwei
}

/** 「当前流年」取访客本地的当前年份；分享链接复算时可能跨年，属预期 */
export async function computeBaziChart(input: BirthInput) {
  const engine = await loadBazi()
  return engine.computeChart(input, { referenceYear: new Date().getFullYear() })
}

/** 引擎的 BaziInputError；按形状判断，八字与紫微两个 chunk 各自加载也能识别 */
export function inputIssuesOf(error: unknown): InputIssue[] | null {
  if (
    error instanceof Error &&
    error.name === 'BaziInputError' &&
    Array.isArray((error as { issues?: unknown }).issues)
  )
    return (error as Error & { issues: InputIssue[] }).issues
  return null
}
