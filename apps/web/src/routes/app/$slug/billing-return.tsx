import {
  createFileRoute,
  notFound as featureNotFound,
  Link,
  redirect,
} from '@tanstack/react-router'
import { Button } from '@xuanxue/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { SpacePage } from '../../../features/app-shell/space-frame.tsx'
import { pageAccountId } from '../../../features/auth/page-account.ts'
import { sessionEndMessage } from '../../../features/auth/session-end.ts'
import { confirmCustomerCheckout } from '../../../features/billing/customer.functions.ts'
import { PaymentStatus } from '../../../features/billing/payment-status.tsx'
import { checkoutKey, receiptQuery } from '../../../features/billing/return-status.ts'
import { prefixLocale } from '../../../features/i18n/url-prefix.ts'
import { holdReloadDuring } from '../../../features/routing/chunk-reload.ts'
import { compactSearch, optionalEnum, optionalString } from '../../../features/routing/search.ts'
import { useSiteId } from '../../../features/site/context.tsx'
import { safeReturnPath } from '../../../features/site/return-path.ts'
import { m } from '../../../paraglide/messages.js'
import { getLocale, locales } from '../../../paraglide/runtime.js'
import { templateConfig } from '../../../server/template-config.ts'

type ReturnSearch = {
  provider?: string | undefined
  canceled?: string | undefined
  subscription_id?: string | undefined
  providerRef?: string | undefined
  token?: string | undefined
}

/** 回跳参数里的付款方式是否在 template.config 启用；关闭中的方式（如 PayPal）的旧回跳不再确认付款 */
function returnProviderEnabled(search: ReturnSearch) {
  return (
    search.provider === undefined ||
    (templateConfig.billing.providers as readonly string[]).includes(search.provider)
  )
}

// PayPal 订阅回跳也携带 token，但只有一次性订单需要 capture。
function needsConfirm(search: ReturnSearch) {
  return (
    returnProviderEnabled(search) &&
    search.provider === 'paypal' &&
    search.canceled !== 'true' &&
    search.subscription_id === undefined &&
    Boolean(search.providerRef ?? search.token)
  )
}

/** 回到发起购买的本站页面（决策 4），`checkout` 告诉该页面支付结果尚待确认还是已取消 */
function returnHref(returnTo: string, canceled: boolean) {
  return `${returnTo}${returnTo.includes('?') ? '&' : '?'}checkout=${canceled ? 'canceled' : 'success'}`
}

// 拒付重试地址由服务端按环境拼出（design D2）；客户端仍只放行 PayPal 的 https 域名，
// 避免意外的返回值把用户带到第三方站点。
const PAYPAL_RETRY_HOSTS = new Set(['www.paypal.com', 'www.sandbox.paypal.com'])
function paypalRetryUrl(result: object): string | undefined {
  const value = 'retryUrl' in result ? result.retryUrl : undefined
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && PAYPAL_RETRY_HOSTS.has(url.hostname) ? url.href : undefined
  } catch {
    return undefined
  }
}

export const Route = createFileRoute('/app/$slug/billing-return')({
  beforeLoad: ({ params, search }) => {
    if (!templateConfig.billing.enabled) throw featureNotFound()
    // 无需在本页确认的回跳直接回到发起页面；PayPal 一次性订单先在本页确认
    const returnTo = safeReturnPath(search.returnTo, templateConfig.i18n.locales)
    // 付款方式已关闭（如 PayPal）的旧回跳：不确认付款、不带支付结果标记，回到发起页面或账单页
    if (!returnProviderEnabled(search))
      throw redirect({ href: returnTo ?? `/app/${params.slug}/billing` })
    if (returnTo && !needsConfirm(search))
      throw redirect({ href: returnHref(returnTo, search.canceled === 'true') })
    // 从账单页发起（无发起页面）时取消也直接回到账单页，不停留在本页
    if (search.canceled === 'true')
      throw redirect({ href: returnHref(`/app/${params.slug}/billing`, true) })
  },
  validateSearch: (search: Record<string, unknown>) =>
    compactSearch({
      provider: optionalEnum(search.provider, ['stripe', 'paypal', 'creem', 'paddle', 'polar']),
      token: optionalString(search.token, 255),
      subscription_id: optionalString(search.subscription_id, 255),
      providerRef: optionalString(search.providerRef, 255),
      canceled: optionalString(search.canceled),
      returnTo: optionalString(search.returnTo, 1024),
    }),
  component: BillingReturnPage,
  // 侧边栏布局下本页没有导航项：顶部条标题由路由声明，服务端首屏即输出（设计规范 §6）
  staticData: { shellPageTitle: () => m.billing_return_title() },
})

type Phase = 'confirming' | 'redirecting' | 'declined' | 'error'

const linkClass =
  'inline-flex min-h-11 items-center justify-self-start text-brand-ink underline underline-offset-4'

function BillingReturnPage() {
  const search = Route.useSearch()
  const { slug } = Route.useParams()
  // 同一路由换了一笔结账时整页重新挂载：到账、确认与提示状态都不沿用上一笔
  return <BillingReturn key={checkoutKey(slug, search)} />
}
function BillingReturn() {
  const search = Route.useSearch()
  const { slug } = Route.useParams()
  // 直接从父路由 /app/$slug 已加载的上下文取页面账号（早于父布局 useEffect 中的 usePageAccount），
  // 确保首次自动 confirmCustomerCheckout 与重试都携带 accountUserId
  const routeContext = Route.useRouteContext()
  const routeAccountUserId = routeContext?.workspacePage?.user.id ?? null
  const providerRef = search.providerRef ?? search.token
  const canConfirm = needsConfirm(search)
  const returnTo = safeReturnPath(search.returnTo, templateConfig.i18n.locales)
  // 页面语言跟随发起购买的页面（returnTo 的语言前缀）；没有前缀时沿用应用区语言（账号 / Cookie）
  const locale = (returnTo && prefixLocale(returnTo.split('?')[0] ?? '', locales)) || getLocale()
  const [phase, setPhase] = useState<Phase>('confirming')
  const [sessionEnd, setSessionEnd] = useState<string | null>(null)
  const started = useRef(false)
  // 不需要在本页确认的回跳（从账单页发起的 Stripe 结账、PayPal 订阅）按这一笔的编号查是否到账；
  // 从其他页面发起的已在 beforeLoad 跳回发起页，由那一页自己确认
  const query = canConfirm ? null : receiptQuery(slug, search, false)
  // 客服邮箱按请求站点（根布局按 Host 解析）：两站都有英文，不能按语言判断站点
  const site = useSiteId()

  const confirm = useCallback(async () => {
    if (!canConfirm || !search.provider || !providerRef) return
    setPhase('confirming')
    setSessionEnd(null)
    try {
      // 请求挂起期间不让脚本分块失效触发的自动刷新打断（即使已点「返回账单」离开本页）
      const provider = search.provider
      const accountUserId = routeAccountUserId ?? pageAccountId()
      const result = await holdReloadDuring(() =>
        confirmCustomerCheckout({
          data: {
            slug,
            ...(accountUserId ? { accountUserId } : {}),
            provider,
            providerRef,
          },
        }),
      )
      if (result.ok) {
        setPhase('redirecting')
        // replace：返回键不会回到本页再次 capture；解锁卡按 checkout=success 轮询余额并自动生成
        window.location.replace(returnTo ? returnHref(returnTo, false) : `/app/${slug}/billing`)
        return
      }
      const retryUrl =
        result.error === 'BILLING_PAYMENT_DECLINED' ? paypalRetryUrl(result) : undefined
      if (retryUrl) {
        setPhase('declined')
        window.location.assign(retryUrl)
        return
      }
      setPhase('error')
    } catch (error) {
      setSessionEnd(sessionEndMessage(error, locale))
      setPhase('error')
    }
  }, [canConfirm, search.provider, providerRef, slug, returnTo, locale, routeAccountUserId])

  // 挂载后自动 capture（design D1：GET 不应产生扣款副作用，所以放在客户端）；
  // ref 防止 StrictMode 双调用或重渲染重复提交。重试沿用服务端同一幂等键，不会重复扣款。
  useEffect(() => {
    if (started.current || !canConfirm) return
    started.current = true
    void confirm()
  }, [canConfirm, confirm])

  const status = !canConfirm
    ? search.canceled === 'true'
      ? m.billing_return_canceled({}, { locale })
      : m.billing_return_pending({}, { locale })
    : {
        confirming: m.billing_return_confirming({}, { locale }),
        redirecting: m.billing_return_redirecting({}, { locale }),
        declined: m.billing_return_declined({}, { locale }),
        error: sessionEnd ?? m.billing_return_error({}, { locale }),
      }[phase]
  const busy = canConfirm && phase !== 'error'

  return (
    <div lang={locale}>
      <SpacePage title={m.billing_return_title({}, { locale })}>
        <section
          aria-busy={busy}
          className="grid max-w-xl gap-4 rounded-xl border border-line bg-surface p-6"
        >
          <div className="flex items-start gap-3">
            {busy && (
              <span
                aria-hidden="true"
                className="mt-1 size-4 shrink-0 animate-spin rounded-full border-2 border-line border-t-brand motion-reduce:animate-none"
              />
            )}
            {query ? (
              <PaymentStatus
                query={query}
                supportEmail={templateConfig.sites[site].supportEmail}
                className="m-0 text-ink leading-relaxed"
              />
            ) : (
              <p role="status" className="m-0 text-ink leading-relaxed">
                {status}
              </p>
            )}
          </div>
          {canConfirm && phase === 'error' && (
            <Button className="min-h-11 justify-self-start" onClick={() => void confirm()}>
              {m.billing_return_retry({}, { locale })}
            </Button>
          )}
          {!busy &&
            (returnTo ? (
              // 发起页面可能带语言前缀，整页跳转交给服务端按该页语言渲染
              <a href={returnHref(returnTo, search.canceled === 'true')} className={linkClass}>
                {m.billing_return_back({}, { locale })}
              </a>
            ) : (
              <Link to="/app/$slug/billing" params={{ slug }} className={linkClass}>
                {m.billing_return_billing({}, { locale })}
              </Link>
            ))}
        </section>
      </SpacePage>
    </div>
  )
}
