// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../paraglide/runtime.js', () => ({ getLocale: () => 'en' }))

const guard = vi.hoisted(() => ({ active: false, throws: false }))
vi.mock('./pvuv-transport.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pvuv-transport.ts')>()),
  installPvuvTransportGuard: () => {
    if (guard.throws) throw new TypeError('frozen')
  },
  pvuvTransportGuardActive: () => guard.active,
}))

import { PVUV_SCRIPT_ID, startPvuv } from './pvuv.ts'
import { loadPvuvScript } from './pvuv-loader.ts'

const inserted = () => document.querySelectorAll(`script#${PVUV_SCRIPT_ID}`)

describe('loadPvuvScript', () => {
  afterEach(() => {
    document.getElementById(PVUV_SCRIPT_ID)?.remove()
    guard.active = false
    guard.throws = false
  })

  it('传输闸未确认装好时不插入 f.js', () => {
    expect(loadPvuvScript('site')).toBe(false)
    expect(inserted()).toHaveLength(0)
  })

  it('安装抛错时不插入；startPvuv 清空状态，下次路由变化时重试', async () => {
    ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(
      'https://arcanumber.com/pricing',
    )
    guard.throws = true
    expect(await startPvuv('/pricing')).toBe(false)
    expect(inserted()).toHaveLength(0)
    guard.throws = false
    guard.active = true
    expect(await startPvuv('/pricing')).toBe(true)
    expect(inserted()).toHaveLength(1)
  })
})
