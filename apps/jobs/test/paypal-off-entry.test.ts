// Cloudflare scheduled 入口：PayPal 未在 template.config 启用时（显式配置），每日「已扣款未入账」检查
// 在装配运行环境之前结束。用缺少数据库绑定的环境调用：一旦装配就会报缺绑定，结束则说明没有取任何运行环境。
import { createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../../../template.config.ts', async (original) => {
  const { default: config } = await original<typeof import('../../../template.config.ts')>()
  return { default: { ...config, billing: { ...config.billing, providers: ['stripe'] } } }
})

import { PAYPAL_UNRECORDED_CRON } from '../src/cron/paypal-unrecorded.ts'
import worker from '../src/index.ts'

afterEach(() => vi.restoreAllMocks())

it('PayPal off: the daily unrecorded-payment trigger ends before reading bindings, without logs', async () => {
  const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  )
  const broken = { ...env, HYPERDRIVE: undefined } as unknown as Cloudflare.Env
  await expect(
    worker.scheduled(createScheduledController({ cron: PAYPAL_UNRECORDED_CRON }), broken),
  ).resolves.toBeUndefined()
  for (const spy of spies) expect(spy).not.toHaveBeenCalled()
})
