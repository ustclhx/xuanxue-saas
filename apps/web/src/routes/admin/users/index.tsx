import { createFileRoute, Link } from '@tanstack/react-router'
import { Badge, DataTable, DataTableCard, dataTableCardAction } from '@xuanxue/ui'
import { AdminExportButton } from '../../../features/admin/export-button.tsx'
import { userRoleLabel } from '../../../features/admin/labels.ts'
import {
  adminListPage,
  adminListSearch,
  adminTableSort,
  isTestAccountFilter,
  offsetOfPage,
  sortOfTable,
} from '../../../features/admin/list.ts'
import { IdCell } from '../../../features/admin/list-cells.tsx'
import { AllSitesNotice, siteFilter, siteLabel } from '../../../features/admin/site-ui.tsx'
import {
  AdminLabelBadge,
  AdminPage,
  adminTableLabels,
  formatDateTime,
} from '../../../features/admin/ui.tsx'
import { getAdminUsers } from '../../../features/admin/users.functions.ts'
import { m } from '../../../paraglide-admin/messages.js'

/** 地址参数：搜索、排序、站点与测试账号筛选，不认识的 test 值丢弃 */
function usersSearch(search: Record<string, unknown>) {
  const { test, ...rest } = adminListSearch(['q', 'sort', 'site', 'test'])(search)
  return { ...rest, ...(isTestAccountFilter(test) && { test }) }
}

export const Route = createFileRoute('/admin/users/')({
  validateSearch: usersSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) =>
    getAdminUsers({ data: { ...deps, site: deps.site === 'all' ? 'all' : undefined } }),
  component: Users,
})
function TestBadge() {
  return (
    <Badge size="compact" color="gray">
      {m.admin_test_account_badge()}
    </Badge>
  )
}
function Users() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const { admin } = Route.useRouteContext()
  return (
    <AdminPage title={m.admin_users()}>
      <AllSitesNotice site={search.site} />
      <DataTable
        labels={adminTableLabels()}
        label={m.admin_users()}
        rows={data.rows}
        getRowId={(row) => row.id}
        columns={[
          {
            id: 'email',
            header: m.admin_email(),
            cell: (row) => (
              <Link to="/admin/users/$id" params={{ id: row.id }} className="underline">
                {row.email}
              </Link>
            ),
          },
          {
            id: 'time',
            header: m.admin_registered(),
            sortKey: 'time',
            className: 'whitespace-nowrap',
            cell: (row) => formatDateTime(row.createdAt),
          },
          { id: 'name', header: m.admin_name(), cell: (row) => row.name },
          {
            id: 'role',
            header: m.admin_role(),
            cell: (row) => <AdminLabelBadge label={userRoleLabel(row.role)} />,
          },
          {
            id: 'ban',
            header: m.admin_status(),
            cell: (row) => (
              <span className="flex flex-wrap items-center gap-1">
                <AdminLabelBadge
                  label={
                    row.banned
                      ? { text: m.admin_banned(), color: 'red' }
                      : { text: m.admin_active(), color: 'green' }
                  }
                />
                {row.testAccount ? <TestBadge /> : null}
              </span>
            ),
          },
          {
            id: 'id',
            header: m.admin_id(),
            hideOnMobile: true,
            cell: (row) => <IdCell ids={[row.id]} />,
          },
          { id: 'site', header: m.admin_site(), cell: (row) => siteLabel(row.site) },
        ]}
        // 手机上每个用户一张两行卡片，整张点进用户详情（设计师 2026-12-09）
        mobileCard={(row) => (
          <Link to="/admin/users/$id" params={{ id: row.id }} className={dataTableCardAction}>
            <DataTableCard
              primary={row.email}
              trailing={<AdminLabelBadge label={userRoleLabel(row.role)} />}
              secondary={
                <>
                  {formatDateTime(row.createdAt)}
                  {row.banned ? (
                    <AdminLabelBadge label={{ text: m.admin_banned(), color: 'red' }} />
                  ) : null}
                  {row.testAccount ? <TestBadge /> : null}
                </>
              }
            />
          </Link>
        )}
        page={adminListPage(search.offset, data)}
        sort={adminTableSort(search.sort)}
        onSortChange={(sort) =>
          void navigate({ search: { ...search, sort: sortOfTable(sort), offset: 0 } })
        }
        toolbarActions={<AdminExportButton table="users" search={search} />}
        filters={[
          { id: 'q', label: m.admin_search_users(), placeholder: m.admin_email_name_or_id() },
          {
            id: 'test',
            label: m.admin_test_accounts(),
            type: 'select',
            options: [
              { value: '', label: m.admin_all() },
              { value: 'only', label: m.admin_test_accounts_only() },
              { value: 'exclude', label: m.admin_test_accounts_exclude() },
            ],
          },
          siteFilter(admin.site),
        ]}
        filterValues={{ q: search.q, test: search.test, site: search.site }}
        onPageChange={(page) =>
          void navigate({ search: { ...search, offset: offsetOfPage(page) } })
        }
        onFiltersChange={(values) =>
          void navigate({
            search: usersSearch({ ...values, sort: search.sort }),
          })
        }
      />
    </AdminPage>
  )
}
