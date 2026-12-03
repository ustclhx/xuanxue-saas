import { expect, test } from '@playwright/test'
import {
  capturePvuv,
  countFjs,
  expectNoDrops,
  expectNoLeak,
  expectSingleFjs,
  fakeValues,
  flushPvuv,
  PVUV_SCENARIOS,
  reportedAddresses,
  silencePvuv,
} from '../pvuv-privacy.ts'

// 生产只读复测（上线后按站点各跑一次，PRODUCTION_URL=https://arcanumber.com / https://ganjiday.com）：
// 只用假值、不登录、不提交表单；发往 in.pvuv.ai 的请求全部在浏览器内拦截应答，不进入 pvuv 数据。
const origin = new URL(process.env.PRODUCTION_URL ?? 'https://arcanumber.com').origin

for (const scenario of PVUV_SCENARIOS)
  test(`pvuv 上报不含令牌与出生数据：${scenario.name}`, async ({ page }) => {
    const fake = fakeValues()
    const captured = await capturePvuv(page)
    const fjsRequests = countFjs(page)
    try {
      await scenario.run(page, origin, fake, captured)
      await flushPvuv(page)
      await expectNoDrops(page)
      if (scenario.expectReports) {
        await expect.poll(() => reportedAddresses(captured).length).toBeGreaterThan(0)
        await expectSingleFjs(page, fjsRequests)
      } else {
        expect(fjsRequests(), 'f.js 请求次数').toBe(0)
        expect(captured).toEqual([])
      }
      expectNoLeak(captured, fake)
    } finally {
      await silencePvuv(page)
    }
  })
