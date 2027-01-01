import { readFileSync } from 'node:fs'
import { afterEach, assert, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { inputs } from '../../../../test/fixtures/yearly-inputs.ts'
import { reloadBlocked } from '../../routing/chunk-reload.ts'
import { computeYearly } from './compute.ts'
import { computeInWorker, prepareYearlyWorker, warmYearlyWorker } from './compute-in-worker.ts'
import { YEARLY_TOOL_YEAR } from './year.ts'
import type { YearlyRequest, YearlyResponse } from './yearly.worker.ts'

// 期望值由第 1 轮的同步实现（页面直接计算 computeYearly）对同一组输入生成后固定下来，
// 不随当前的计算或线程代码变化（审查 #444 第 2 轮 B2）。
const expected: unknown[] = JSON.parse(
  readFileSync(new URL('../../../../test/fixtures/yearly-expected.json', import.meta.url), 'utf8'),
)

/** 线程里的全局对象：载入线程模块时由它登记真实的消息处理函数 */
const thread: {
  onmessage?: (event: { data: YearlyRequest }) => Promise<void>
  postMessage: (data: YearlyResponse) => void
} = { postMessage: () => {} }

beforeAll(async () => {
  vi.stubGlobal('importScripts', () => {})
  vi.stubGlobal('self', thread)
  await import('./yearly.worker.ts')
  vi.unstubAllGlobals()
  assert.isDefined(thread.onmessage, '线程模块没有登记消息处理函数')
})

// 命盘的「当前流年」取访客本地年份，固定到基准生成时的 2026 年。
beforeEach(() => {
  vi.setSystemTime(new Date('2026-06-15T00:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.doUnmock('./yearly.worker.ts')
})

it('56 组经客户端入口与真实线程消息处理函数，均由线程成功回复，结果与第 1 轮同步实现一致', async () => {
  expect(inputs).toHaveLength(56)
  expect(expected).toHaveLength(56)
  const replies: string[] = []
  class HandlerWorker {
    onmessage?: (event: { data: YearlyResponse }) => void
    onerror?: unknown
    onmessageerror?: unknown
    postMessage(request: YearlyRequest) {
      thread.postMessage = (data) => {
        replies.push('result' in data ? 'result' : 'issues')
        this.onmessage?.({ data: structuredClone(data) })
      }
      void thread.onmessage?.({ data: structuredClone(request) })
    }
    terminate() {}
  }
  vi.stubGlobal('self', thread)
  vi.stubGlobal('Worker', HandlerWorker)
  for (const [index, input] of inputs.entries()) {
    const result = await computeInWorker(input)
    // 每组都由线程回复了计算结果，而不是走页面回退
    expect(replies, JSON.stringify(input)).toEqual(Array(index + 1).fill('result'))
    expect(JSON.parse(JSON.stringify(result)), JSON.stringify(input)).toEqual(expected[index])
  }
}, 30_000)

it.each(['不支持', '构造失败', '触发 onerror', '消息无法解析', '超时'])(
  '线程%s时回退到页面计算',
  async (failure) => {
    const input = inputs[3]
    assert.isDefined(input)
    const terminate = vi.fn()
    class FailedWorker {
      constructor() {
        if (failure === '构造失败') throw new Error('Worker blocked')
      }
      onerror?: (event: Event) => void
      onmessageerror?: () => void
      terminate = terminate
      postMessage() {
        if (failure === '触发 onerror') this.onerror?.(new Event('error'))
        if (failure === '消息无法解析') this.onmessageerror?.()
      }
    }
    vi.stubGlobal('Worker', failure === '不支持' ? undefined : FailedWorker)
    if (failure === '超时') vi.useFakeTimers()
    const result = computeInWorker(input)
    if (failure === '超时') {
      await vi.dynamicImportSettled()
      await vi.advanceTimersByTimeAsync(5000)
    }
    expect(JSON.parse(JSON.stringify(await result))).toEqual(expected[3])
    if (failure !== '不支持' && failure !== '构造失败') expect(terminate).toHaveBeenCalledOnce()
  },
)

it('线程入口下载失败时回退到页面计算，下载期间不触发分块失效自动刷新', async () => {
  const input = inputs[3]
  assert.isDefined(input)
  const created = vi.fn()
  vi.stubGlobal('Worker', created)
  let blockedDuringLoad: boolean | undefined
  vi.doMock('./yearly.worker.ts', () => {
    blockedDuringLoad = reloadBlocked({ location: { pathname: '/zh-hans/2027流年' } as Location })
    throw new TypeError('Failed to fetch dynamically imported module: /assets/yearly.worker.js')
  })
  const result = await computeInWorker(input)
  expect(JSON.parse(JSON.stringify(result))).toEqual(expected[3])
  expect(created).not.toHaveBeenCalled()
  expect(blockedDuringLoad).toBe(true)
  expect(reloadBlocked({ location: { pathname: '/zh-hans/2027流年' } as Location })).toBe(false)
})

it('页面取消挂起的请求时立即终止线程，不在页面补算', async () => {
  const input = inputs[3]
  assert.isDefined(input)
  vi.useFakeTimers()
  const record = { posted: 0, terminated: 0 }
  vi.stubGlobal(
    'Worker',
    class {
      postMessage() {
        record.posted += 1
      }
      terminate() {
        record.terminated += 1
      }
    },
  )
  const controller = new AbortController()
  const result = computeInWorker(input, controller.signal)
  const settled = result.then(
    () => 'result',
    (error: Error) => error.name,
  )
  await vi.dynamicImportSettled()
  await vi.advanceTimersByTimeAsync(0)
  expect(record).toEqual({ posted: 1, terminated: 0 })
  controller.abort()
  expect(record.terminated).toBe(1)
  expect(await settled).toBe('AbortError')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(record.terminated).toBe(1)
})

it('线程出错后回退模块下载期间页面取消：放行下载后不在页面补算（审查 #444 第 3 轮 B1）', async () => {
  const input = inputs[3]
  assert.isDefined(input)
  const terminate = vi.fn()
  class ErroringWorker {
    onerror?: (event: Event) => void
    terminate = terminate
    postMessage() {
      this.onerror?.(new Event('error'))
    }
  }
  vi.stubGlobal('Worker', ErroringWorker)
  const computeCalls = vi.fn()
  let releaseDownload: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    releaseDownload = resolve
  })
  // 回退模块的下载挂起，直到测试放行
  vi.doMock('./compute.ts', async () => {
    await gate
    return { computeYearly: computeCalls }
  })
  const controller = new AbortController()
  const settled = computeInWorker(input, controller.signal).then(
    () => 'result',
    (error: Error) => error.name,
  )
  await vi.dynamicImportSettled()
  await new Promise((resolve) => setTimeout(resolve, 0))
  controller.abort()
  releaseDownload()
  expect(await settled).toBe('AbortError')
  expect(computeCalls).not.toHaveBeenCalled()
  vi.doUnmock('./compute.ts')
})

describe('预热时机', () => {
  function setup(readyState: 'loading' | 'complete', idle: boolean) {
    vi.useFakeTimers()
    const created = vi.fn()
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          created()
        }
        terminate() {}
      },
    )
    const listeners = new Map<string, () => void>()
    vi.stubGlobal('document', { readyState })
    vi.stubGlobal('window', {
      addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    })
    const idleCallbacks: (() => void)[] = []
    if (idle) {
      vi.stubGlobal('requestIdleCallback', (callback: () => void) => idleCallbacks.push(callback))
      vi.stubGlobal('cancelIdleCallback', (handle: number) => {
        idleCallbacks[handle - 1] = () => {}
      })
    }
    const release = prepareYearlyWorker()
    return { created, listeners, idleCallbacks, release }
  }
  const settle = async () => {
    await vi.dynamicImportSettled()
    await vi.advanceTimersByTimeAsync(0)
  }

  it('没有空闲回调的浏览器：不按时间预热，只在首次聚焦表单时预热一次', async () => {
    const { created, release } = setup('complete', false)
    await vi.advanceTimersByTimeAsync(30_000)
    await settle()
    expect(created).not.toHaveBeenCalled()
    warmYearlyWorker()
    warmYearlyWorker()
    await settle()
    expect(created).toHaveBeenCalledOnce()
    release()
  })

  it('页面加载完成后等浏览器空闲才预热，之后聚焦不再另起线程', async () => {
    const { created, listeners, idleCallbacks, release } = setup('loading', true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(idleCallbacks).toHaveLength(0)
    listeners.get('load')?.()
    expect(idleCallbacks).toHaveLength(1)
    await settle()
    expect(created).not.toHaveBeenCalled()
    idleCallbacks[0]?.()
    warmYearlyWorker()
    await settle()
    expect(created).toHaveBeenCalledOnce()
    release()
  })

  it('空闲前已聚焦：取消空闲预热，只起一个线程', async () => {
    const { created, idleCallbacks, release } = setup('complete', true)
    expect(idleCallbacks).toHaveLength(1)
    warmYearlyWorker()
    idleCallbacks[0]?.()
    await settle()
    expect(created).toHaveBeenCalledOnce()
    release()
  })
})

it('页面回退计算与第 1 轮同步实现一致', async () => {
  for (const index of [0, 13, 27, 55]) {
    const input = inputs[index]
    assert.isDefined(input)
    expect(JSON.parse(JSON.stringify(await computeYearly(input, YEARLY_TOOL_YEAR)))).toEqual(
      expected[index],
    )
  }
})
