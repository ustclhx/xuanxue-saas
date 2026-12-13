import { afterEach, assert, expect, it, vi } from 'vitest'
import { inputs } from '../../../../test/fixtures/yearly-inputs.ts'
import { calculateYearly } from './calculate.ts'
import { computeYearly } from './compute.ts'
import { computeInWorker } from './compute-in-worker.ts'
import { pickKeyMonth } from './key-month.ts'
import { YEARLY_TOOL_YEAR } from './paths.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('线程计算经结构化复制后与直接计算一致，覆盖闰月、子时、跨年、男女和未知时辰', async () => {
  expect(inputs).toHaveLength(56)
  for (const input of inputs) {
    const { months, ...result } = structuredClone(await calculateYearly(input, YEARLY_TOOL_YEAR))
    expect({ ...result, keyMonth: pickKeyMonth(months) }, JSON.stringify(input)).toEqual(
      await computeYearly(input),
    )
  }
}, 30_000)

it.each(['不支持', '构造失败', '加载失败', '消息无法解析', '超时'])(
  '线程%s时回退到页面计算',
  async (failure) => {
    const input = inputs[3]
    assert.isDefined(input)
    const expected = await computeYearly(input)
    const terminate = vi.fn()
    class FailedWorker {
      constructor() {
        if (failure === '构造失败') throw new Error('Worker blocked')
      }
      onerror?: (event: Event) => void
      onmessageerror?: () => void
      terminate = terminate
      postMessage() {
        if (failure === '加载失败') this.onerror?.(new Event('error'))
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
    expect(await result).toEqual(expected)
    if (failure !== '不支持' && failure !== '构造失败') expect(terminate).toHaveBeenCalledOnce()
  },
)
