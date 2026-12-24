import { createFileRoute, notFound as featureNotFound } from '@tanstack/react-router'
import { Button } from '@xuanxue/ui'
import { useContext, useEffect, useState } from 'react'
import { SpacePage, SpacePanel } from '../../../features/app-shell/space-frame.tsx'
import { getCustomerUsage } from '../../../features/billing/customer.functions.ts'
import { batchExpiry } from '../../../features/billing/expiry-copy.ts'
import { formatBillingDate, formatBillingDateTime } from '../../../features/billing/format.ts'
import {
  type CreditSource,
  type LedgerDetail,
  usageLabel,
} from '../../../features/billing/ledger-detail.ts'
import { CreditsWaitingContext } from '../../../features/credits/arrival.ts'
import { m } from '../../../paraglide/messages.js'
import { templateConfig } from '../../../server/template-config.ts'

export const Route = createFileRoute('/app/$slug/usage')({
  beforeLoad: () => {
    if (!templateConfig.credits.enabled) throw featureNotFound()
  },
  loader: ({ params }) => getCustomerUsage({ data: { slug: params.slug } }),
  staleTime: 0,
  component: UsagePage,
})

// 批次来源、流水说明只接收接口收窄后的已知值（features/billing/ledger-detail.ts）；
// 状态与流水类型是数据库枚举。任何未登记、空值或与对象内建属性同名的值都显示「—」，不把内部值露给用户
const sourceLabels: Record<CreditSource, () => string> = {
  subscription: m.billing_page_subscription,
  purchase: m.usage_page_source_purchase,
  signup: m.billing_page_signup,
  daily: m.daily_credits_source,
  admin: m.usage_page_source_admin,
  refund: m.usage_page_source_refund,
  promo: m.usage_page_source_promo,
}
const detailLabels: Record<LedgerDetail, () => string> = {
  ...sourceLabels,
  ai_message: m.billing_usage_ref_ai_message,
  ai_task: m.billing_usage_ref_ai_task,
  agent_turn: m.billing_usage_ref_agent_turn,
}
const statusLabels: Record<string, () => string> = {
  active: m.billing_page_status_active,
  expired: m.usage_page_status_expired,
  revoked: m.usage_page_status_revoked,
}
const typeLabels: Record<string, () => string> = {
  grant: m.usage_page_type_grant,
  consume: m.usage_page_type_consume,
  expire: m.usage_page_type_expire,
  refund: m.usage_page_type_refund,
  revoke: m.usage_page_type_revoke,
  adjust: m.usage_page_type_adjust,
  debt: m.usage_page_type_debt,
  debt_repay: m.usage_page_type_debt_repay,
}

function UsagePage() {
  const initial = Route.useLoaderData()
  const { slug } = Route.useParams()
  const creditsWaiting = useContext(CreditsWaitingContext)
  const [page, setPage] = useState(initial)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => setReady(true), [])
  useEffect(() => setPage(initial), [initial])
  async function next(kind: 'ledger' | 'batches') {
    const offset = kind === 'ledger' ? page.ledger.next : page.batches?.next
    if (offset == null) return
    setBusy(true)
    setMessage('')
    try {
      const result = await getCustomerUsage({ data: { slug, kind, offset, limit: 25 } })
      setPage((old) =>
        kind === 'ledger'
          ? { ...old, ledger: result.ledger }
          : { ...old, batches: result.batches, balance: result.balance },
      )
    } catch {
      setMessage(m.billing_usage_error())
    } finally {
      setBusy(false)
    }
  }
  return (
    <SpacePage
      title={m.billing_usage_title()}
      description={
        !page.balance
          ? m.billing_usage_own_activity()
          : creditsWaiting
            ? m.billing_credits_arriving()
            : m.billing_usage_balance({
                available: page.balance.available,
                held: page.balance.held,
                debt: page.balance.debt,
              })
      }
    >
      {page.batches && (
        <SpacePanel title={m.billing_usage_batches()}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-body [&_td]:border-line [&_td]:border-b [&_td]:px-3 [&_td]:py-3 [&_th]:border-line [&_th]:border-b [&_th]:px-3 [&_th]:py-2 [&_th]:font-semibold [&_th]:text-ink-muted">
              <thead>
                <tr>
                  <th>{m.billing_usage_source()}</th>
                  <th>{m.billing_usage_granted()}</th>
                  <th>{m.billing_usage_remaining()}</th>
                  <th>{m.billing_status()}</th>
                  <th>{m.billing_usage_expiry()}</th>
                </tr>
              </thead>
              <tbody>
                {page.batches.items.map((batch, index) => (
                  // 接口不返回批次编号；列表只在翻页时整体追加，序号即可作为 key
                  // biome-ignore lint/suspicious/noArrayIndexKey: 行没有稳定的对外标识
                  <tr key={index}>
                    <td>{usageLabel(sourceLabels, batch.source)}</td>
                    <td>{batch.amount}</td>
                    <td>{batch.remaining}</td>
                    <td>{usageLabel(statusLabels, batch.status)}</td>
                    <td>{batchExpiry(batch.expiresAt, formatBillingDate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {page.batches.items.length === 0 && <p>{m.billing_usage_no_batches()}</p>}
          <Button
            disabled={!ready || busy || page.batches.next == null}
            onClick={() => void next('batches')}
          >
            {m.billing_usage_older_batches()}
          </Button>
        </SpacePanel>
      )}
      <SpacePanel title={m.billing_usage_ledger()}>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-body [&_td]:border-line [&_td]:border-b [&_td]:px-3 [&_td]:py-3 [&_th]:border-line [&_th]:border-b [&_th]:px-3 [&_th]:py-2 [&_th]:font-semibold [&_th]:text-ink-muted">
            <thead>
              <tr>
                <th>{m.billing_date()}</th>
                <th>{m.billing_usage_type()}</th>
                <th className="text-right">{m.billing_usage_credits()}</th>
                <th>{m.billing_usage_ledger_detail()}</th>
              </tr>
            </thead>
            <tbody>
              {page.ledger.items.map((item, index) => (
                // 接口不返回流水编号；每页整体替换，序号即可作为 key
                // biome-ignore lint/suspicious/noArrayIndexKey: 行没有对外的稳定标识
                <tr key={index}>
                  <td className="whitespace-nowrap">{formatBillingDateTime(item.createdAt)}</td>
                  <td>{usageLabel(typeLabels, item.type)}</td>
                  <td className="text-right tabular-nums">
                    {item.delta > 0 ? '+' : ''}
                    {item.delta}
                  </td>
                  <td>{usageLabel(detailLabels, item.detail)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {page.ledger.items.length === 0 && <p>{m.billing_usage_no_activity()}</p>}
        <Button
          disabled={!ready || busy || page.ledger.next == null}
          onClick={() => void next('ledger')}
        >
          {m.billing_usage_older_activity()}
        </Button>
      </SpacePanel>
      {message && <p role="status">{message}</p>}
    </SpacePage>
  )
}
