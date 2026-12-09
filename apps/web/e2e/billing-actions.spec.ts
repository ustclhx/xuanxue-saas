import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import {
  applyBillingEvent,
  cancelSubscription,
  type NormalizedEvent,
  type PaymentProvider,
  prepareBillingEvents,
  type RefundInput,
  resumeSubscription,
  reviewRefundRequest,
  type SubscriptionSnapshot,
  submitRefundRequest,
} from '@xuanxue/billing'
import { getCreditBalance, grant } from '@xuanxue/credits'
import {
  creditGrant,
  payment,
  plan,
  planPrice,
  purchase,
  refundRequest,
  subscription,
  user,
} from '@xuanxue/db'
import { AppError } from '@xuanxue/shared'
import { eq } from 'drizzle-orm'
import templateConfig from '../../../template.config.ts'
import {
  actionDb,
  actor,
  fulfillWithProviderAvailable,
  offlineProviderTransport,
  reply,
  requestData,
} from './billing-actions-helper.ts'
import {
  adminMessage,
  message,
  openAdminTab,
  openRefundDetails,
  register,
  simulateClientIp,
} from './fixtures.ts'
import { chooseOption } from './select.ts'
import { stubTurnstile } from './turnstile.ts'

// offlineProviderTransport 拦截全部 _serverFn：测试结束时仍在途的 GET 会让 route.fetch 抛「Test ended」（2026-11-14 nightly），
// 结束前撤掉路由并忽略在途请求的错误
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

/** Server Function 路径段是 base64url 编码的 `{file, export}` */
function serverFnId(url: string): string {
  const segment = new URL(url).pathname.split('/').at(-1) ?? ''
  return Buffer.from(segment, 'base64url').toString('utf8')
}

async function catalog(db: ReturnType<typeof actionDb>, planId: string, subscriptionPlan = false) {
  const priceId = randomUUID()
  await db.insert(plan).values({
    id: planId,
    key: planId,
    name: 'Offline actions fixture',
    type: subscriptionPlan ? 'subscription' : 'credit_pack',
    credits: 100,
    features: {
      models: [],
      maxConcurrentTasks: 1,
      maxSeats: 1,
      storageGb: 1,
      publicApi: false,
      priorityQueue: false,
      watermark: true,
    },
  })
  await db.insert(planPrice).values({
    id: priceId,
    planId,
    provider: 'paypal',
    providerPriceId: `offline:${priceId}`,
    amount: 1000,
    currency: 'USD',
    interval: subscriptionPlan ? 'month' : null,
  })
  return { planId, priceId }
}

async function closeCatalog(db: ReturnType<typeof actionDb>, planId: string) {
  try {
    // 金融历史继续引用这些行；按本用例的 ID 撤下商品，不影响其他目录。
    await db.transaction(async (tx) => {
      await tx.update(planPrice).set({ active: false }).where(eq(planPrice.planId, planId))
      await tx.update(plan).set({ active: false }).where(eq(plan.id, planId))
    })
  } finally {
    await db.$client.end()
  }
}

for (const realSubmission of [true, false])
  test(
    realSubmission
      ? 'customer refund closes without providers; submission saves contact and rejects duplicates'
      : 'offline partial admin approval preserves money until callback',
    async ({ page }) => {
      const db = actionDb()
      const planId = randomUUID()
      try {
        const email = `refund-actions-${randomUUID()}@example.com`
        await simulateClientIp(page)
        await stubTurnstile(page)
        await register(page, email)
        await page.waitForLoadState('networkidle')
        const owner = await actor(email)
        const { priceId } = await catalog(db, planId)
        const purchaseId = randomUUID()
        const paymentId = randomUUID()
        await db.insert(purchase).values({
          id: purchaseId,
          workspaceId: owner.workspaceId,
          userId: owner.userId,
          planId,
          planPriceId: priceId,
          provider: 'paypal',
          providerOrderId: purchaseId,
          status: 'paid',
          amount: 1000,
          currency: 'USD',
        })
        await db.insert(payment).values({
          id: paymentId,
          workspaceId: owner.workspaceId,
          provider: 'paypal',
          providerPaymentId: paymentId,
          purchaseId,
          planPriceId: priceId,
          kind: 'one_time',
          amount: 1000,
          currency: 'USD',
          paidAt: new Date(),
        })
        await grant(db, {
          workspaceId: owner.workspaceId,
          source: 'purchase',
          sourceRef: paymentId,
          paymentId,
          amount: 100,
        })
        if (realSubmission) {
          // 本地没有任何支付凭据：真实服务端按收款关闭处理（模板 #666，v0.16.0 同步），
          // 退款区不出表单，只给本站客服邮箱；提交同样按 503 拒绝（payment-entrypoints.test.ts）
          const supportEmail = templateConfig.sites.west.supportEmail
          await page
            .locator('aside')
            .getByRole('link', { name: message('app_billing'), exact: true })
            .click()
          await expect(
            page.getByRole('main').getByRole('link', { name: supportEmail }),
          ).toHaveAttribute('href', `mailto:${supportEmail}`)
          await expect(page.getByRole('form', { name: message('refund_title') })).toHaveCount(0)
          // 渠道可用时：只把页面数据里的渠道状态改为可用；退款提交这一个入口交给真实的退款服务（离线渠道），
          // 按处理器同样的方式把业务错误转成 { ok: false, error }，其余请求照常发往服务端
          const submissions: Record<string, unknown>[] = []
          await page.route('**/_serverFn/**', async (route) => {
            const request = route.request()
            if (request.method() !== 'POST') return fulfillWithProviderAvailable(route, 'paypal')
            if (!serverFnId(request.url()).includes('requestCustomerRefund'))
              return route.continue()
            const data = requestData(route)
            submissions.push(data)
            try {
              const saved = await submitRefundRequest(
                { db, providers: {}, config: { refundWindowDays: 30 }, notify: async () => {} },
                {
                  ...owner,
                  paymentId: String(data.paymentId),
                  reason: String(data.reason),
                  contactEmail: String(data.contactEmail),
                },
              )
              await reply(route, { ok: true, id: saved.id })
            } catch (error) {
              if (!(error instanceof AppError)) throw error
              await reply(route, { ok: false, error: error.code })
            }
          })
          await page
            .locator('aside')
            .getByRole('link', { name: message('app_usage'), exact: true })
            .click()
          await page
            .locator('aside')
            .getByRole('link', { name: message('app_billing'), exact: true })
            .click()
          const form = page.getByRole('form', { name: message('refund_title') })
          await chooseOption(form.getByRole('combobox', { name: 'Payment', exact: true }), {
            value: paymentId,
          })
          await form
            .getByLabel('Reason', { exact: true })
            .fill('Please return part of this payment')
          await form.getByLabel('Contact email').fill('retained-contact@example.com')
          const submission = page.waitForRequest(
            (request) =>
              request.method() === 'POST' &&
              serverFnId(request.url()).includes('requestCustomerRefund'),
          )
          await form.getByRole('button', { name: message('refund_submit') }).click()
          const submitted = await submission
          await expect(page.getByText(message('refund_submitted'))).toBeVisible()
          // 已有待审申请的付款不再出现在可退款列表里
          await expect(page.getByText(message('refund_no_eligible_payments'))).toBeVisible()
          expect(submissions).toEqual([
            expect.objectContaining({
              paymentId,
              reason: 'Please return part of this payment',
              contactEmail: 'retained-contact@example.com',
            }),
          ])
          const requests = await db
            .select()
            .from(refundRequest)
            .where(eq(refundRequest.paymentId, paymentId))
          expect(requests).toHaveLength(1)
          expect(requests[0]).toMatchObject({
            status: 'pending',
            contactEmail: 'retained-contact@example.com',
            reason: 'Please return part of this payment',
            userId: owner.userId,
          })
          // 在页面里原样重放这次提交：已有待审申请时拒绝重复提交
          const duplicate = await page.evaluate(
            ({ url, headers, body }) =>
              fetch(url, { method: 'POST', headers, body }).then((response) => response.text()),
            {
              url: submitted.url(),
              headers: submitted.headers(),
              body: submitted.postData() ?? '',
            },
          )
          expect(duplicate).toContain('REFUND_ALREADY_PENDING')
          expect(
            await db.select().from(refundRequest).where(eq(refundRequest.paymentId, paymentId)),
          ).toHaveLength(1)
          return
        }
        const request = await submitRefundRequest(
          { db, providers: {}, config: { refundWindowDays: 30 }, notify: async () => {} },
          {
            ...owner,
            paymentId,
            reason: 'Offline partial review',
            contactEmail: 'retained-contact@example.com',
          },
        )
        await db.update(user).set({ role: 'admin' }).where(eq(user.id, owner.userId))
        await page.goto('/admin/billing')
        await page.waitForLoadState('networkidle')
        const calls: RefundInput[] = []
        const provider = {
          id: 'paypal',
          capabilities: { refundsViaApi: true },
          refund: async (input: RefundInput) => {
            calls.push(input)
            return { providerRefundId: `offline-refund:${request.id}` }
          },
        } as unknown as PaymentProvider
        const options = {
          db,
          providers: { paypal: provider },
          config: { refundWindowDays: 30 },
          notify: async () => {},
        }
        await offlineProviderTransport(page, async (data) => {
          expect(data).toEqual({
            requestId: request.id,
            decision: 'approve',
            approvedAmount: 400,
            reviewNote: 'Partial review offline',
          })
          const saved = await reviewRefundRequest(options, {
            userId: owner.userId,
            requestId: String(data.requestId),
            decision: 'approve',
            approvedAmount: Number(data.approvedAmount),
            reviewNote: String(data.reviewNote),
          })
          return { ok: true, status: saved.status }
        })
        await openAdminTab(page, 'admin_nav_orders', 'admin_refund_reviews')
        const panel = await openRefundDetails(page, email)
        const article = panel.getByRole('article', { name: `Refund ${request.id}`, exact: true })
        await article.getByLabel('Review note').fill('Partial review offline')
        // 部分退款金额按币种主单位输入、提交前换算为最小单位（#147）
        await article.getByLabel('Partial amount (USD)').fill('4.00')
        await article.getByRole('button', { name: 'Approve partial refund' }).click()
        // 结果提示与卡片上的状态都显示文字，不显示状态值 approved
        await expect(article.getByRole('status')).toHaveText(
          adminMessage('admin_refund_action_done').replace(
            '{status}',
            adminMessage('admin_refund_status_approved'),
          ),
        )
        // 详情里的状态一项正好是「Approved」文字（区分大小写，不是状态值 approved）
        await expect(
          panel
            .getByRole('definition')
            .filter({ hasText: adminMessage('admin_refund_status_approved') }),
        ).toHaveText([adminMessage('admin_refund_status_approved')])
        expect(calls).toEqual([
          {
            providerPaymentId: paymentId,
            kind: 'one_time',
            currency: 'USD',
            amount: 400,
            idempotencyKey: `refund:${request.id}`,
          },
        ])
        await article.getByRole('button', { name: 'Retry approved refund API' }).click()
        await expect(
          article.getByRole('button', { name: 'Retry approved refund API' }),
        ).toBeEnabled()
        expect(calls).toHaveLength(1)
        expect((await db.select().from(payment).where(eq(payment.id, paymentId)))[0]).toMatchObject(
          {
            status: 'succeeded',
            refundedAmount: 0,
          },
        )
        expect(
          (await db.select().from(creditGrant).where(eq(creditGrant.paymentId, paymentId)))[0]
            ?.remaining,
        ).toBe(100)
        const callback: NormalizedEvent = {
          provider: 'paypal',
          type: 'payment.refunded',
          occurredAt: new Date(),
          raw: {},
          providerPaymentId: paymentId,
          providerRefundId: `offline-refund:${request.id}`,
          amount: 400,
          currency: 'USD',
          refundedAmount: 400,
        }
        const prepared = await prepareBillingEvents([callback], db, options.providers)
        await db.transaction((tx) => applyBillingEvent(tx, callback, prepared))
        await db.transaction((tx) => applyBillingEvent(tx, callback, prepared))
        expect((await db.select().from(payment).where(eq(payment.id, paymentId)))[0]).toMatchObject(
          {
            status: 'partially_refunded',
            refundedAmount: 400,
          },
        )
        expect(
          (await db.select().from(refundRequest).where(eq(refundRequest.id, request.id)))[0]
            ?.status,
        ).toBe('refunded')
        // 部分退款按比例回收（refund-requests「退款后收回积分」）：退款 400/1000，
        // 批次保留 floor(100 × 600 / 1000) = 60，其余收回；回调重放不重复收回。
        expect(
          (await db.select().from(creditGrant).where(eq(creditGrant.paymentId, paymentId)))[0],
        ).toMatchObject({ remaining: 60, status: 'active' }) // 部分退款 40%：按现有 Q6 规则保留未退款份额，回调重放不重复扣减。
      } finally {
        await closeCatalog(db, planId)
      }
    },
  )

test('offline browser cancel and resume call real services without minting credits', async ({
  page,
}) => {
  const db = actionDb()
  const planId = randomUUID()
  try {
    const email = `subscription-actions-${randomUUID()}@example.com`
    await simulateClientIp(page)
    await stubTurnstile(page)
    await register(page, email)
    await page.waitForLoadState('networkidle')
    const owner = await actor(email)
    const { priceId } = await catalog(db, planId, true)
    const id = randomUUID()
    const start = new Date()
    const end = new Date(start.getTime() + 86400000 * 20)
    await db.insert(subscription).values({
      id,
      workspaceId: owner.workspaceId,
      planId,
      planPriceId: priceId,
      provider: 'paypal',
      providerSubscriptionId: id,
      status: 'active',
      currentPeriodStart: start,
      currentPeriodEnd: end,
      lastEventAt: start,
    })
    let snapshot: SubscriptionSnapshot = {
      providerSubscriptionId: id,
      providerCustomerId: null,
      providerPriceId: `offline:${priceId}`,
      status: 'active',
      remoteStatus: 'active',
      currentPeriodStart: start,
      currentPeriodEnd: end,
      cancelAtPeriodEnd: false,
      canceledAt: null,
      trialEnd: null,
      pastDueSince: null,
      metadata: null,
      raw: {},
    }
    const actions: string[] = []
    const provider = {
      id: 'paypal',
      cancelSubscription: async (remoteId: string, opts: { atPeriodEnd: boolean }) => {
        expect(remoteId).toBe(id)
        expect(opts).toEqual({ atPeriodEnd: true })
        snapshot = { ...snapshot, status: 'canceled', cancelAtPeriodEnd: true }
      },
      resumeSubscription: async (remoteId: string) => {
        expect(remoteId).toBe(id)
        snapshot = { ...snapshot, status: 'active', cancelAtPeriodEnd: false }
      },
      getSubscription: async () => snapshot,
    } as unknown as PaymentProvider
    const ctx = { db, providers: { paypal: provider }, enabledProviders: ['paypal'] as const }
    const before = await getCreditBalance(db, owner.workspaceId)
    const grants = await db
      .select()
      .from(creditGrant)
      .where(eq(creditGrant.workspaceId, owner.workspaceId))
    await offlineProviderTransport(page, async (data) => {
      expect(data.slug).toBe(owner.slug)
      expect(data.subscriptionId).toBe(id)
      actions.push(String(data.action))
      const input = { ...owner, subscriptionId: String(data.subscriptionId) }
      if (data.action === 'cancel') await cancelSubscription(ctx, input)
      else {
        expect(data.action).toBe('resume')
        await resumeSubscription(ctx, input)
      }
      return { ok: true, result: { status: 'updated' } }
    })
    await page.locator('aside').getByRole('link', { name: 'Billing', exact: true }).click()
    await page.getByRole('button', { name: message('billing_cancel_at_period_end') }).click()
    await expect(page.getByRole('button', { name: 'Resume subscription' })).toBeEnabled()
    expect((await db.select().from(subscription).where(eq(subscription.id, id)))[0]).toMatchObject({
      status: 'canceled',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: end,
    })
    await page.getByRole('button', { name: 'Resume subscription' }).click()
    await expect(
      page.getByRole('button', { name: message('billing_cancel_at_period_end') }),
    ).toBeEnabled()
    expect((await db.select().from(subscription).where(eq(subscription.id, id)))[0]).toMatchObject({
      status: 'active',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: end,
    })
    expect(actions).toEqual(['cancel', 'resume'])
    expect(await getCreditBalance(db, owner.workspaceId)).toEqual(before)
    expect(
      await db.select().from(creditGrant).where(eq(creditGrant.workspaceId, owner.workspaceId)),
    ).toEqual(grants)
  } finally {
    await closeCatalog(db, planId)
  }
})
