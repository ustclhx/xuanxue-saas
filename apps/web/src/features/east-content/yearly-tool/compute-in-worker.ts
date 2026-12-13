import type { BirthInput } from '@xuanxue/bazi'
import { holdReload } from '../../routing/chunk-reload.ts'
import type { YearlyToolResult } from './compute.ts'
import { pickKeyMonth } from './key-month.ts'
import { YEARLY_TOOL_YEAR } from './paths.ts'
import type { YearlyRequest, YearlyResponse } from './yearly.worker.ts'

// 按普通模块取得地址，与页面共用引擎分包。直接用 new URL 创建 Worker 会触发 Vite 的独立构建。
function startWorker() {
  let worker: Worker | undefined
  // 预热入口失效时有本地计算路径，避免全站分包恢复逻辑刷新表单。
  const release = holdReload()
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    release()
    worker?.terminate()
  }
  const ready = import('./yearly.worker.ts')
    .then(({ workerUrl }) => {
      if (closed) return
      worker = new Worker(workerUrl, { type: 'module' })
      // 预热期间脚本加载失败，提交时直接在页面计算。
      worker.onerror = (event) => {
        event.preventDefault()
        close()
      }
    })
    .catch(close)
    .finally(release)

  async function run(input: BirthInput): Promise<YearlyResponse | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<YearlyResponse | null>((resolve) => {
        // 连同入口下载一起限时，脚本请求挂起或线程无响应时也能出结果。
        timer = setTimeout(() => resolve(null), 5000)
        void ready
          .then(() => {
            if (closed || !worker) return resolve(null)
            worker.onmessage = ({ data }: MessageEvent<YearlyResponse>) => resolve(data)
            worker.onerror = (event) => {
              event.preventDefault()
              resolve(null)
            }
            worker.onmessageerror = () => resolve(null)
            worker.postMessage({ input, year: YEARLY_TOOL_YEAR } satisfies YearlyRequest)
          })
          .catch(() => resolve(null))
      })
    } finally {
      clearTimeout(timer)
      close()
    }
  }
  return { run, close }
}

let preheatTimer: ReturnType<typeof setTimeout> | undefined
let prepared: ReturnType<typeof startWorker> | undefined

/** 沿用排盘工具的首屏后预取时机。预热不传出生信息，离开页面时释放尚未使用的线程。 */
export function prepareYearlyWorker() {
  if (typeof Worker === 'undefined') return
  preheatTimer = setTimeout(() => {
    prepared = startWorker()
  }, 1200)
  return () => {
    clearTimeout(preheatTimer)
    prepared?.close()
    prepared = undefined
  }
}

export async function computeInWorker(input: BirthInput): Promise<YearlyToolResult> {
  clearTimeout(preheatTimer)
  const job = prepared ?? (typeof Worker !== 'undefined' ? startWorker() : null)
  prepared = undefined
  const response = await job?.run(input)
  if (response && 'result' in response) {
    // 只从已算好的十二个月中选关键月，避免把展示组件带进线程。
    const { months, ...result } = response.result
    return { ...result, keyMonth: pickKeyMonth(months) }
  }
  if (response?.issues)
    throw Object.assign(new Error(), { name: 'BaziInputError', issues: response.issues })
  return (await import('./compute.ts')).computeYearly(input)
}
