// 随仓库发布的付款方式配置验收：PayPal 因商户账户受限自 2026-12-07 关闭，只启用 Stripe。
// 关闭与启用时的行为由 paypal-disabled.test.ts 等用显式配置覆盖；恢复 PayPal 时把 'paypal' 加回
// template.config.ts 的 billing.providers，并同步修改本条。
import { expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'

it('ships with Stripe only (PayPal off)', () => {
  expect(templateConfig.billing.providers).toEqual(['stripe'])
})
