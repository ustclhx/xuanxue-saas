import { createFileRoute } from '@tanstack/react-router'
import { Button, Input, Label } from '@xuanxue/ui'
import { type FormEvent, useEffect, useState } from 'react'
import { adminListSearch } from '../../features/admin/list.ts'
import { getAdminMetrics } from '../../features/admin/metrics.functions.ts'
import { siteLabel } from '../../features/admin/site-ui.tsx'
import { AdminPage } from '../../features/admin/ui.tsx'
import { m } from '../../paraglide-admin/messages.js'

// 项目（xuanxue）：模板把旧指标页并入概况并跳转到 /admin；本项目保留按站点的用户与付费数，
// 作为概况栏目的第二个标签（split-site-accounts 决策 7），全站汇总看概况页。
export const Route = createFileRoute('/admin/metrics')({
  validateSearch: (search: Record<string, unknown>) => adminListSearch(['from', 'to'])(search),
  loaderDeps: ({ search }) => ({ from: search.from, to: search.to }),
  loader: ({ deps }) => getAdminMetrics({ data: deps }),
  component: Metrics,
})
const percent = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`)
function Metrics() {
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  const data = Route.useLoaderData()
  const navigate = Route.useNavigate()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    void navigate({
      search: { offset: 0, from: String(values.get('from')), to: String(values.get('to')) },
    })
  }
  return (
    <AdminPage
      title={m.admin_metrics_by_site()}
      description={m.admin_metrics_by_site_description()}
    >
      <fieldset disabled={!ready} className="min-w-0">
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <div className="grid gap-2">
            <Label htmlFor="metrics-from">{m.admin_from_utc()}</Label>
            <Input
              key={data.from}
              id="metrics-from"
              name="from"
              type="date"
              defaultValue={data.from}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="metrics-to">{m.admin_to_utc()}</Label>
            <Input
              key={data.to}
              id="metrics-to"
              name="to"
              type="date"
              defaultValue={data.to}
              required
            />
          </div>
          <Button type="submit">{m.admin_apply()}</Button>
        </form>
      </fieldset>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-left text-body">
          <thead className="bg-muted/50">
            <tr className="border-b">
              {[
                m.admin_site(),
                m.admin_registrations(),
                m.admin_total_users(),
                m.admin_total_workspaces(),
                m.admin_paid_workspaces(),
                m.admin_paid_conversion(),
              ].map((label) => (
                <th key={label} className="h-10 px-3 font-medium text-muted-foreground">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.bySite.map((row) => (
              <tr key={row.site} className="border-b last:border-0">
                <td className="px-3 py-2">{siteLabel(row.site)}</td>
                <td className="px-3 py-2">{row.registrations}</td>
                <td className="px-3 py-2">{row.totalUsers}</td>
                <td className="px-3 py-2">{row.totalWorkspaces}</td>
                <td className="px-3 py-2">{row.paidWorkspaces}</td>
                <td className="px-3 py-2">{percent(row.paidConversion)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminPage>
  )
}
