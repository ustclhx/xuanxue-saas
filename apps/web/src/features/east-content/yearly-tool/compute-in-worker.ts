import type { BirthInput } from '@xuanxue/bazi'
import type { YearlyToolResult } from './compute.ts'
import type { YearlyResponse } from './yearly.worker.ts'

/** 每次提交独立计算，结束即释放线程和出生信息；失败沿用表单的重试与字段提示。 */
export async function computeInWorker(input: BirthInput): Promise<YearlyToolResult> {
  const worker = new Worker(new URL('./yearly.worker.ts', import.meta.url), { type: 'module' })
  try {
    return await new Promise<YearlyToolResult>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<YearlyResponse>) => {
        if ('result' in data) resolve(data.result)
        else if (data.issues)
          reject(Object.assign(new Error(), { name: 'BaziInputError', issues: data.issues }))
        else reject(new Error('Yearly calculation failed'))
      }
      worker.onerror = worker.onmessageerror = () => reject(new Error('Yearly worker failed'))
      worker.postMessage(input)
    })
  } finally {
    worker.terminate()
  }
}
