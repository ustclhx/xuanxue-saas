import { defineTemplateConfig, siteBrandName } from '@xuanxue/config'
import type { Database } from '@xuanxue/db'
import { expect, it, vi } from 'vitest'
import { legacyRefundAmountText, notifyRefundRequest } from './notifications.ts'
import type { RefundNotification } from './refunds.ts'

it.each(['east', 'west'] as const)(
  'uses the %s applicant site for refund mail despite a shared email and locale',
  async (site) => {
    const queue = { send: vi.fn() }
    const config = defineTemplateConfig({
      app: { name: 'Test', url: 'https://arcanumber.com', supportEmail: 'support@arcanumber.com' },
    })
    const where = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ site, locale: 'ko' }])
      .mockResolvedValueOnce([{ currency: 'KRW' }])
    const db = {
      select: () => ({ from: () => ({ where }) }),
      insert: () => ({ values: vi.fn() }),
    } as unknown as Database
    await notifyRefundRequest(
      {
        db,
        queue,
        appName: (locale, site) => siteBrandName(config, site, locale),
        supportEmail: (_locale, site) => config.sites[site].supportEmail,
      },
      {
        request: {
          id: 'refund',
          status: 'approved',
          contactEmail: 'shared@example.com',
          userId: site,
          workspaceId: 'workspace',
          approvedAmount: 100,
          reviewNote: null,
        },
      } as RefundNotification,
    )
    expect(queue.send).toHaveBeenCalledWith(
      expect.objectContaining({
        site,
        to: 'shared@example.com',
        locale: 'ko',
        appName: siteBrandName(config, site, 'ko'),
        // 金额按原订单币种格式化：KRW 无小数（100 最小单位 = ₩100，不是 1.00 USD）
        props: expect.objectContaining({
          supportEmail: config.sites[site].supportEmail,
          amount: '₩100',
        }),
      }),
    )
  },
)

it.each([
  ['KRW', 2800, 'ko', '₩2,800'],
  ['JPY', 1200, 'ja', '￥1,200'],
  ['TWD', 6500, 'zh-Hant', 'NT$65'],
  ['USD', 199, 'en', '$1.99'],
])('旧格式退款邮件按原订单币种换算：%s %i → %s', async (currency, amountMinor, locale, text) => {
  const where = vi.fn().mockResolvedValue([{ currency }])
  const db = {
    select: () => ({ from: () => ({ innerJoin: () => ({ where }) }) }),
  } as unknown as Database
  expect(
    await legacyRefundAmountText(db, {
      idempotencyKey: 'refund-notification:01900000-0000-7000-8000-000000000001:approved',
      amountMinor,
      locale,
    }),
  ).toBe(text)
})

it('旧格式退款邮件的键不是退款通知或查不到订单时返回 null', async () => {
  const where = vi.fn().mockResolvedValue([])
  const db = {
    select: () => ({ from: () => ({ innerJoin: () => ({ where }) }) }),
  } as unknown as Database
  expect(
    await legacyRefundAmountText(db, { idempotencyKey: 'other', amountMinor: 1, locale: 'en' }),
  ).toBeNull()
  expect(
    await legacyRefundAmountText(db, {
      idempotencyKey: 'refund-notification:01900000-0000-7000-8000-000000000001:approved',
      amountMinor: 1,
      locale: 'en',
    }),
  ).toBeNull()
})
