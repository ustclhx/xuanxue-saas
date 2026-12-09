// Cloudflare 导出的 scheduled 入口：PayPal 未在 template.config 启用时（显式配置），每日「已扣款未入账」检查
// 在选择错误监控包装与装配运行环境之前结束。夹具开启错误监控（生产环境、无效监控地址）且缺数据库绑定：
// 一旦进入监控包装会记无效地址错误，一旦装配运行环境会报缺绑定；两者都不发生、也没有任何日志与外部请求。
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../../../template.config.ts', async (original) => {
  const { default: config } = await original<typeof import('../../../template.config.ts')>()
  return { default: { ...config, billing: { ...config.billing, providers: ['stripe'] } } }
})

import { PAYPAL_UNRECORDED_CRON } from '../src/cron/paypal-unrecorded.ts'
import worker from '../src/index.ts'

afterEach(() => vi.restoreAllMocks())

it('PayPal off: the daily unrecorded-payment trigger ends before error monitoring and bindings, without logs', async () => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  )
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'))
  const monitored = {
    ...env,
    HYPERDRIVE: undefined,
    SENTRY_DSN: 'not-a-valid-dsn',
    SENTRY_ENVIRONMENT: 'production',
  } as unknown as Cloudflare.Env
  const ctx = createExecutionContext()
  await expect(
    // cleanup-scope: unscoped-ok PayPal 关闭且去掉了数据库绑定，入口在访问数据库前返回（下方断言无日志、无网络）
    worker.scheduled(createScheduledController({ cron: PAYPAL_UNRECORDED_CRON }), monitored, ctx),
  ).resolves.toBeUndefined()
  await waitOnExecutionContext(ctx)
  for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  expect(network).not.toHaveBeenCalled()
})
