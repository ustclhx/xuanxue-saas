import type { BirthInput, InputIssue } from '@xuanxue/bazi'
import { inputIssuesOf, loadBazi } from '../../tools/bazi/engine.ts'
import { calculateYearly } from './calculate.ts'

export type YearlyRequest = { input: BirthInput; year: number }
export type YearlyResponse =
  | { result: Awaited<ReturnType<typeof calculateYearly>> }
  | { issues: InputIssue[] | null }

export const workerUrl = import.meta.url

// 页面加载该模块只读取地址，仅线程自己监听计算请求。
if ('importScripts' in globalThis) {
  // 预热只载入八字，未填时辰不下载紫微。加载失败时引擎会在提交时重试。
  void loadBazi().catch(() => {})
  self.onmessage = async ({ data }: MessageEvent<YearlyRequest>) => {
    let response: YearlyResponse
    try {
      response = { result: await calculateYearly(data.input, data.year) }
    } catch (error) {
      // Error 跨线程复制会丢失自定义字段，单独传递字段校验结果。
      response = { issues: inputIssuesOf(error) }
    }
    self.postMessage(response)
  }
}
