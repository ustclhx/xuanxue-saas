import { expect, test } from '@playwright/test'
import {
  capturePvuv,
  countFjs,
  expectCleanReports,
  expectNoDrops,
  expectNoLeak,
  expectSingleFjs,
  fakeValues,
  fjsTotal,
  flushPvuv,
  PVUV_SCENARIOS,
  reportedAddresses,
  silencePvuv,
} from '../pvuv-privacy.ts'

// 生产只读复测（上线后按站点各跑一次，PRODUCTION_URL=https://arcanumber.com / https://ganjiday.com）：
// 只用假值、不登录、不提交表单；发往 in.pvuv.ai 的请求全部在浏览器内拦截应答，不进入 pvuv 数据。
// 没有显式给出 PRODUCTION_URL 时不跑（被其他配置的 testMatch 误带进来时不碰线上）
const productionURL = process.env.PRODUCTION_URL
const origin = productionURL ? new URL(productionURL).origin : ''
test.skip(!productionURL, '生产只读用例只在设置 PRODUCTION_URL 时运行')

for (const scenario of PVUV_SCENARIOS)
  test(`pvuv 上报不含令牌与出生数据：${scenario.name}`, async ({ page }) => {
    const fake = fakeValues()
    const captured = await capturePvuv(page)
    const fjsRequests = await countFjs(page)
    try {
      await scenario.run(page, origin, fake, captured)
      await flushPvuv(page)
      await expectNoDrops(page)
      if (scenario.expectReports) {
        await expect.poll(() => reportedAddresses(captured).length).toBeGreaterThan(0)
        await expectSingleFjs(page, fjsRequests)
      } else {
        expect(fjsTotal(fjsRequests), 'f.js 请求次数').toBe(0)
        expect(captured).toEqual([])
      }
      expectNoLeak(captured, fake)
      expectCleanReports(captured, origin)
    } finally {
      await silencePvuv(page)
    }
  })
