import { createFileRoute, notFound as featureNotFound } from '@tanstack/react-router'
import { Button } from '@xuanxue/ui'
import { useEffect, useState } from 'react'
import { SpacePage, SpacePanel } from '../../../features/app-shell/space-frame.tsx'
import { getCustomerUsage } from '../../../features/billing/customer.functions.ts'
import { formatBillingDate, formatBillingDateTime } from '../../../features/billing/format.ts'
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

// 批次来源、状态与流水类型是数据库枚举（packages/db/src/schema/credits.ts）；未知值原样显示
const sourceLabels: Record<string, () => string> = {
  subscription: m.billing_page_subscription,
  purchase: m.usage_page_source_purchase,
  signup: m.billing_page_signup,
  daily: m.daily_credits_source,
  admin: m.usage_page_source_admin,
  refund: m.usage_page_source_refund,
  promo: m.usage_page_source_promo,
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
const label = (labels: Record<string, () => string>, value: string) => labels[value]?.() ?? value

function UsagePage() {
  const initial = Route.useLoaderData()
  const { slug } = Route.useParams()
  const [page, setPage] = useState(initial)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => setReady(true), [])
  useEffect(() => setPage(initial), [initial])
  async function next(kind: 'ledger' | 'batches') {
    const cursor = kind === 'ledger' ? page.ledger.nextCursor : page.batches?.nextCursor
    if (!cursor) return
    setBusy(true)
    setMessage('')
    try {
      const result = await getCustomerUsage({ data: { slug, kind, cursor, limit: 25 } })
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
        page.balance
          ? m.billing_usage_balance({
              available: page.balance.available,
              held: page.balance.held,
              debt: page.balance.debt,
            })
          : m.billing_usage_own_activity()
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
                {page.batches.items.map((batch) => (
                  <tr key={batch.id}>
                    <td>{label(sourceLabels, batch.source)}</td>
                    <td>{batch.amount}</td>
                    <td>{batch.remaining}</td>
                    <td>{label(statusLabels, batch.status)}</td>
                    <td>
                      {batch.expiresAt
                        ? formatBillingDate(batch.expiresAt)
                        : m.billing_usage_no_expiry()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {page.batches.items.length === 0 && <p>{m.billing_usage_no_batches()}</p>}
          <Button
            disabled={!ready || busy || !page.batches.nextCursor}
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
                <th>{m.billing_usage_reference()}</th>
                <th>{m.billing_usage_batch()}</th>
              </tr>
            </thead>
            <tbody>
              {page.ledger.items.map((item) => (
                <tr key={item.id}>
                  <td className="whitespace-nowrap">{formatBillingDateTime(item.createdAt)}</td>
                  <td>{label(typeLabels, item.type)}</td>
                  <td className="text-right tabular-nums">
                    {item.delta > 0 ? '+' : ''}
                    {item.delta}
                  </td>
                  {/* 模板 0.13.0 表格规则：长引用用小号等宽字不折行，批次编号截断、完整值放在 title */}
                  <td className="whitespace-nowrap font-mono text-caption">
                    {item.refType === 'daily' ? m.daily_credits_source() : item.refType}
                    {item.refType !== 'daily' && item.refId ? ` · ${item.refId}` : ''}
                  </td>
                  <td
                    className="max-w-32 truncate font-mono text-caption"
                    title={item.grantId ?? undefined}
                  >
                    {item.grantId ?? '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {page.ledger.items.length === 0 && <p>{m.billing_usage_no_activity()}</p>}
        <Button
          disabled={!ready || busy || !page.ledger.nextCursor}
          onClick={() => void next('ledger')}
        >
          {m.billing_usage_older_activity()}
        </Button>
      </SpacePanel>
      {message && <p role="status">{message}</p>}
    </SpacePage>
  )
}
