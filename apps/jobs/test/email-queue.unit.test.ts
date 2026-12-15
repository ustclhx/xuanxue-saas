import type { EmailTransportConfig } from '@xuanxue/config'
import type { EmailQueueMessage } from '@xuanxue/email/queue'
import type { QueueBatch, QueueMessage } from '@xuanxue/platform'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { handleEmailBatch } from '../src/queues/email.ts'

const body: EmailQueueMessage = {
  v: 1,
  site: 'west',
  template: 'reset-password',
  props: { url: 'https://arcanumber.com/reset?token=private', expiresInMinutes: 60 },
  to: 'someone@example.com',
  appName: 'Test',
  idempotencyKey: 'stable-mail-key',
  requestId: 'original-request',
}
const transport: EmailTransportConfig = {
  transport: 'resend',
  apiKeys: { east: 'fixture-key', west: 'fixture-key' },
}
const observer = { captureException: vi.fn(), tagContext: vi.fn() }
function message(value: unknown = body, attempts = 1): QueueMessage<unknown> {
  return { id: 'mail', body: value, attempts, timestamp: new Date(), ack: vi.fn(), retry: vi.fn() }
}
function batch(messages: QueueMessage<unknown>[]): QueueBatch<unknown> {
  return { queue: 'xuanxue-email', messages, ackAll: vi.fn(), retryAll: vi.fn() }
}
function reply(status: number) {
  return Response.json(status === 200 ? { id: 'sent' } : { name: 'fixture-error' }, { status })
}
beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const)
    vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

it('waits for a successful peer after dead-letter persistence rejects', async () => {
  let finish!: (value: Response) => void
  const successfulDelivery = new Promise<Response>((resolve) => {
    finish = resolve
  })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const request = JSON.parse(String(init?.body)) as { to: string[] }
    return request.to[0] === 'slow@example.com' ? successfulDelivery : reply(422)
  })
  const failedEntry = message()
  const success = message({ ...body, to: 'slow@example.com' })
  const failed = vi.fn().mockRejectedValue(new Error('Persistence unavailable'))
  let settled = false
  const result = handleEmailBatch(batch([failedEntry, success]), transport, {
    observer,
    deadLetters: { failed },
  }).then(
    () => {
      settled = true
      return undefined
    },
    (error: unknown) => {
      settled = true
      return error
    },
  )
  await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce())
  expect(settled).toBe(false)
  finish(reply(200))
  expect(await result).toEqual(new Error('Persistence unavailable'))
  expect(success.ack).toHaveBeenCalledOnce()
  expect(failedEntry.ack).not.toHaveBeenCalled()
  expect(failedEntry.retry).not.toHaveBeenCalled()
})

it('acks malformed messages and retries temporary failures with the original request and idempotency IDs', async () => {
  const remote = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(503))
  const invalid = message(null)
  const temporary = message(body, 2)
  const failed = vi.fn()
  await handleEmailBatch(batch([invalid, temporary]), transport, {
    observer,
    deadLetters: { failed },
  })
  expect(invalid.ack).toHaveBeenCalledOnce()
  expect(temporary.retry).toHaveBeenCalledWith({ delaySeconds: 60 })
  expect(failed).not.toHaveBeenCalled()
  expect(new Headers(remote.mock.calls[0]?.[1]?.headers).get('idempotency-key')).toBe(
    'stable-mail-key',
  )
  expect(vi.mocked(console.warn).mock.calls.flat().join('\n')).toContain(
    '"requestId":"original-request"',
  )
})

it.each([
  ['east', 'en', 'Ganjiday <noreply@mail.ganjiday.com>', 'support@ganjiday.com'],
  // 发件人显示名用收件人语言下的品牌名：韩语为「간지데이」
  ['east', 'ko', '간지데이 <noreply@mail.ganjiday.com>', 'support@ganjiday.com'],
  ['west', 'ko', 'Arcanumber <noreply@mail.arcanumber.com>', 'support@arcanumber.com'],
] as const)(
  'routes %s mail by site even when locale is %s',
  async (site, locale, from, replyTo) => {
    const remote = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(200))
    const entry = message({ ...body, site, locale })
    await handleEmailBatch(batch([entry]), transport, { observer })
    expect(JSON.parse(String(remote.mock.calls[0]?.[1]?.body))).toMatchObject({
      from,
      reply_to: replyTo,
    })
    expect(entry.ack).toHaveBeenCalledOnce()
  },
)

it.each([
  ['ko', '간지데이 <noreply@mail.ganjiday.com>', 'support@ganjiday.com'],
  ['en', 'Arcanumber <noreply@mail.arcanumber.com>', 'support@arcanumber.com'],
  ['zh-TW', '干支日 <noreply@mail.ganjiday.com>', 'support@ganjiday.com'],
  [null, 'Arcanumber <noreply@mail.arcanumber.com>', 'support@arcanumber.com'],
] as const)(
  'sends legacy mail without site using locale %s and warns',
  async (locale, from, replyTo) => {
    const { site: _site, ...legacy } = body
    const remote = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(200))
    const entry = message({ ...legacy, locale })
    await handleEmailBatch(batch([entry]), transport, { observer })
    expect(remote).toHaveBeenCalledOnce()
    expect(JSON.parse(String(remote.mock.calls[0]?.[1]?.body))).toMatchObject({
      from,
      reply_to: replyTo,
    })
    expect(entry.ack).toHaveBeenCalledOnce()
    expect(entry.retry).not.toHaveBeenCalled()
    expect(vi.mocked(console.warn).mock.calls.flat().join('')).toContain('email.site_missing')
  },
)

it('旧生产者的退款邮件（整数金额 + USD）新消费者照常发送；查不到原订单时按 USD 显示', async () => {
  // 审查回归：发布前已入队或轮换期间旧 web 投递的旧格式消息不能被当作格式错误直接确认丢弃
  const http = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(200))
  const legacy = message({
    ...body,
    template: 'refund-update',
    props: {
      status: 'approved',
      amount: 400,
      currency: 'USD',
      note: '',
      supportEmail: 'support@arcanumber.com',
    },
    idempotencyKey: 'refund-notification:refund-1:approved',
  })
  await handleEmailBatch(batch([legacy]), transport, { observer })
  expect(legacy.ack).toHaveBeenCalledOnce()
  expect(legacy.retry).not.toHaveBeenCalled()
  const sent = JSON.parse(String(http.mock.calls[0]?.[1]?.body)) as { text: string }
  expect(sent.text).toContain('Amount: $4.00.')
})

it('旧生产者的非 USD 订单退款邮件按原订单币种显示（KRW 2800 → ₩2,800，不是 $28.00）', async () => {
  // 审查第 2 轮回归：旧生产者对所有币种都写死 USD 标签；消费端按退款通知键查原订单币种
  const http = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(200))
  const legacyRefundAmount = vi.fn(async () => '₩2,800')
  const legacy = message({
    ...body,
    template: 'refund-update',
    locale: 'ko',
    props: {
      status: 'refunded',
      amount: 2800,
      currency: 'USD',
      note: '',
      supportEmail: 'support@ganjiday.com',
    },
    idempotencyKey: 'refund-notification:01900000-0000-7000-8000-000000000001:refunded',
  })
  await handleEmailBatch(batch([legacy]), transport, { observer, legacyRefundAmount })
  expect(legacyRefundAmount).toHaveBeenCalledWith({
    idempotencyKey: 'refund-notification:01900000-0000-7000-8000-000000000001:refunded',
    amountMinor: 2800,
    locale: 'ko',
  })
  expect(legacy.ack).toHaveBeenCalledOnce()
  const sent = JSON.parse(String(http.mock.calls[0]?.[1]?.body)) as { text: string }
  expect(sent.text).toContain('₩2,800')
  expect(sent.text).not.toContain('28.00')
})

const cloudflare: EmailTransportConfig = { transport: 'cloudflare' }

it('sends through the Cloudflare EMAIL binding and records its message ID', async () => {
  const remote = vi.spyOn(globalThis, 'fetch')
  const send = vi.fn().mockResolvedValue({ messageId: 'cf-message-id' })
  const entry = message()
  await handleEmailBatch(batch([entry]), cloudflare, { emailBinding: { send }, observer })
  expect(send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      to: body.to,
      // 发件人按消息站点决定（与 resend 通道同一规则），地址在西方站发件域名下
      from: expect.objectContaining({ email: expect.stringMatching(/@mail\.arcanumber\.com$/) }),
      html: expect.stringContaining('https://arcanumber.com/reset?token=private'),
    }),
  )
  expect(entry.ack).toHaveBeenCalledOnce()
  expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('cf-message-id')
  expect(remote).not.toHaveBeenCalled()
})

it('rejects the Cloudflare channel without the EMAIL binding and keeps messages queued', async () => {
  const entry = message()
  await expect(handleEmailBatch(batch([entry]), cloudflare, { observer })).rejects.toThrow(
    'Invalid environment: missing EMAIL',
  )
  expect(entry.ack).not.toHaveBeenCalled()
  expect(entry.retry).not.toHaveBeenCalled()
})

it('drops newsletters on the Cloudflare channel with an error log and no send', async () => {
  const send = vi.fn()
  const entry = message({
    ...body,
    template: 'newsletter',
    props: { subject: 'News', body: 'Hello', unsubscribeUrl: 'https://arcanumber.com/u?t=1' },
  })
  await handleEmailBatch(batch([entry]), cloudflare, { emailBinding: { send }, observer })
  expect(send).not.toHaveBeenCalled()
  expect(entry.retry).not.toHaveBeenCalled()
  expect(entry.ack).toHaveBeenCalledOnce()
  const errors = vi.mocked(console.error).mock.calls.flat().join('\n')
  expect(errors).toContain('"event":"email.transport_rejected"')
  expect(errors).toContain('"template":"newsletter"')
  expect(errors).not.toContain(body.to)
})
