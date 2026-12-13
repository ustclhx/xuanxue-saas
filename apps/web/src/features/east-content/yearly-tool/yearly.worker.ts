import type { BirthInput, InputIssue } from '@xuanxue/bazi'
import { inputIssuesOf } from '../../tools/bazi/engine.ts'
import { computeYearly, type YearlyToolResult } from './compute.ts'

export type YearlyResponse = { result: YearlyToolResult } | { issues: InputIssue[] | null }

self.onmessage = async ({ data }: MessageEvent<BirthInput>) => {
  let response: YearlyResponse
  try {
    response = { result: await computeYearly(data) }
  } catch (error) {
    // Error 跨线程复制会丢失自定义字段，单独传递字段校验结果。
    response = { issues: inputIssuesOf(error) }
  }
  self.postMessage(response)
}
