import type { BirthInput } from '@xuanxue/bazi'
import { holdReload } from '../../routing/chunk-reload.ts'
import type { YearlyToolResult } from './compute.ts'
import { pickKeyMonth } from './key-month.ts'
import { YEARLY_TOOL_YEAR } from './year.ts'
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

  async function run(input: BirthInput, signal?: AbortSignal): Promise<YearlyResponse | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel: (() => void) | undefined
    try {
      return await new Promise<YearlyResponse | null>((resolve) => {
        // 页面取消（再次提交、离开页面）时立即终止线程并结束等候。
        cancel = () => {
          close()
          resolve(null)
        }
        signal?.addEventListener('abort', cancel)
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
      if (cancel) signal?.removeEventListener('abort', cancel)
      clearTimeout(timer)
      close()
    }
  }
  return { run, close }
}

let prepared: ReturnType<typeof startWorker> | undefined
let warmed = false
let idleHandle: number | undefined

function stopIdleWarm() {
  if (idleHandle !== undefined) cancelIdleCallback(idleHandle)
  idleHandle = undefined
}

/** 预热一次：首次聚焦表单，或首屏之后浏览器空闲时，以先到者为准。不传出生信息。 */
export function warmYearlyWorker() {
  if (warmed || typeof Worker === 'undefined') return
  warmed = true
  stopIdleWarm()
  prepared = startWorker()
}

/**
 * 页面挂载时登记空闲预热：页面加载完成后等浏览器报告空闲。没有空闲回调的浏览器只在聚焦表单时预热。
 * 离开页面时释放尚未使用的线程。
 */
export function prepareYearlyWorker() {
  warmed = false
  const onLoad = () => {
    idleHandle = requestIdleCallback(warmYearlyWorker)
  }
  const idle = typeof requestIdleCallback === 'function'
  if (idle) {
    if (document.readyState === 'complete') onLoad()
    else window.addEventListener('load', onLoad, { once: true })
  }
  return () => {
    if (idle) window.removeEventListener('load', onLoad)
    stopIdleWarm()
    prepared?.close()
    prepared = undefined
  }
}

/** 页面取消时（signal）终止线程并放弃本次结果，不在页面补算。 */
export async function computeInWorker(
  input: BirthInput,
  signal?: AbortSignal,
): Promise<YearlyToolResult> {
  signal?.throwIfAborted()
  // 已开始计算就不再空闲预热，下次提交另起线程。
  warmed = true
  stopIdleWarm()
  const job = prepared ?? (typeof Worker !== 'undefined' ? startWorker() : null)
  prepared = undefined
  const response = await job?.run(input, signal)
  signal?.throwIfAborted()
  if (response && 'result' in response) {
    // 只从已算好的十二个月中选关键月，避免把展示组件带进线程。
    const { months, ...result } = response.result
    return { ...result, keyMonth: pickKeyMonth(months) }
  }
  if (response?.issues)
    throw Object.assign(new Error(), { name: 'BaziInputError', issues: response.issues })
  const { computeYearly } = await import('./compute.ts')
  // 回退模块下载期间页面已取消（重新提交、换分享链接、离开）时，不再补算旧请求。
  signal?.throwIfAborted()
  return computeYearly(input, YEARLY_TOOL_YEAR)
}
