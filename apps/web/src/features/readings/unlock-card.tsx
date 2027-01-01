import { ACCOUNT_SWITCHED, ACCOUNT_USER_HEADER } from '@xuanxue/auth/account-user'
import { cn } from '@xuanxue/ui'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { m } from '../../paraglide/messages.js'
import { type Locale, localizeHref } from '../../paraglide/runtime.js'
import { templateConfig } from '../../server/template-config.ts'
import { AskAiEntry } from '../ai/ask-ai-entry.tsx'
import { trackEvent } from '../analytics/track.ts'
import { sessionEndMessage } from '../auth/session-end.ts'
import { checkoutCustomer } from '../billing/customer.functions.ts'
import { planDisplayName } from '../billing/plan-name.ts'
import { withEntryLocale } from '../i18n/entry-locale.ts'
import { currentAppLocale, usePageLocale } from '../i18n/page-locale.ts'
import { useSiteId } from '../site/context.tsx'
import { AiDisclaimer, Disclaimer } from '../tools/disclaimer.tsx'
import { encodeShareInput, SHARE_PARAM, type ShareInput } from '../tools/share.ts'
import {
  beginReturn,
  leaveForUnlock,
  openUnlockReturn,
  peekUnlockRecord,
  takeUnlockRecord,
} from '../tools/unlock-return.ts'
import { useToolEvents } from '../tools/use-tool-events.ts'
import {
  peekViewerState,
  useLatchedViewerState,
  type ViewerState,
} from '../workspace/viewer-store.ts'
import { primaryButton, secondaryButton } from './buttons.ts'
import type { FreeCopy } from './free-copy.ts'
import { toTraditional } from './hant.ts'
import { Markdown } from './markdown.tsx'
import { displayPrice, paypalUsdNotice, priceForCredits } from './price.ts'
import {
  createReadingUnlock,
  getReading,
  getReadingOffer,
  openReadingUnlock,
  type ReadingOffer,
  type ReadingPack,
  type ReadingPlan,
  type ReadingView,
} from './readings.functions.ts'
import { readingSite } from './release.ts'
import { EMAIL_DELIVERY_HEADER, readReadingStream, type StreamProgress } from './stream.ts'
import {
  lookupReading,
  readingRequestKey,
  type StartedReading,
  waitForReading,
} from './stream-recovery.ts'
import { readingTitle } from './title.ts'
import { PAYMENT_POLL_DELAYS, peekUnlockToken, UNLOCK_PARAM, unlockReturnPath } from './unlock.ts'
import { checkGuestUnlock, checkReadingOffer } from './unlock-check.functions.ts'
import { useUnlockReveal } from './use-unlock-reveal.ts'

/**
 * 结果页的「完整分析」解锁卡（add-reading-monetization tasks.md 3.1；版式见设计稿 warm-refresh/ToolBazi.dc.html，
 * refresh-visual-system-warm 8.1）：surface 卡片依次显示章节目录、样例段落（虚构命盘，标明示例）、所需积分与按界面语言结算的价格
 * （zh-Hans 附人民币参考价，localize-checkout-currency），位于免费结果与订阅卡之后，不以弹窗出现。
 *
 * 点击后：未登录 → 本语言登录页；积分不足 → 选择积分包或月付订阅（enable-subscriptions-daily-credits 4.3）
 * 并跳转 Checkout；否则直接生成并流式显示。订阅首期积分由 webhook 入账，回跳后沿用同一轮询。
 * 登录与 Checkout 的回跳地址带签名的 `unlock` 参数（design 决策 5）。回到本页时：
 * 1. 本标签页发起的：离开前的填写内容在 sessionStorage 里（tools/unlock-return.ts），核对通过后由工具页恢复；
 *    别处打开的 `unlock` 链接没有记录：挂载时把令牌中的分享输入写成 `#r=` 片段，沿用分享链接的逻辑；
 * 2. 有记录且服务端验签通过时，自动 POST /api/readings。外部构造的链接只会恢复输入，不会自动扣费。
 *
 * 组件须在页面首次渲染时即挂载（`request` 可以先为 null），第 1 步才会早于工具页读取片段。
 */

export interface UnlockRequest {
  /** `POST /api/readings` 的原始输入，可含姓名、问题等不放进地址的字段 */
  readonly input: unknown
  /** 与结果页 `#r=` 分享片段相同的输入，用于登录 / 支付回跳后恢复结果 */
  readonly share: ShareInput
}

/** 去掉 `unlock` 与 billing-return 追加的 `checkout`，保留其余查询串与片段 */
function cleanUnlockParams(): URLSearchParams {
  const url = new URL(window.location.href)
  const original = new URLSearchParams(url.search)
  url.searchParams.delete(UNLOCK_PARAM)
  url.searchParams.delete('checkout')
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  return original
}

type Phase =
  | { readonly name: 'idle' }
  | { readonly name: 'busy'; readonly label: string }
  | { readonly name: 'packs' }
  | { readonly name: 'streaming'; readonly id: string | null; readonly text: string }
  | {
      readonly name: 'done'
      readonly id: string | null
      readonly text: string
      /** 报告邮件已交给真实发信通道（响应头为 queued）；否则只提示已保存 */
      readonly emailed: boolean
      /** 断流后等到上限仍不确定写没写完：只给已收到的正文与「去报告页查看」，不说已保存 */
      readonly unsure?: boolean
    }
  | { readonly name: 'failed' }
  // checkoutUnavailable：支付平台拒绝了网站的密钥权限（配置问题），重试解决不了，换成「结账暂不可用」
  | {
      readonly name: 'error'
      readonly message?: string
      readonly retryable?: boolean
      readonly checkoutUnavailable?: boolean
    }
  | { readonly name: 'payment-pending' }

/**
 * 一次解锁的身份，绑定开始时的输入：界面状态只写到自己这份输入名下，页面只显示当前输入的那一份。
 * 提交生成前（以及断流后找回时）页面换了输入、重新计算或离开，就取消；已提交的继续读完并记事件，
 * 访客改回这份输入时接着显示。
 */
interface Operation {
  readonly requestKey: string
  readonly controller: AbortController
  readonly signal: AbortSignal
  /** 取消后这份输入显示什么：付过款、等到账的保留「付款已收到」，其余回到可点 */
  readonly parked: Phase
  /** 生成或结账请求已发出：不随换输入取消 */
  submitted: boolean
}

const IDLE: Phase = { name: 'idle' }

/** 付款回来首次读报价的上限：解锁卡要等它才出现，一直没有答复时改为可重试的提示 */
const RETURN_OFFER_MS = 15_000

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer = 0
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error('timeout')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timer))
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

/** 流结束后等待报告同步出最终状态（后台结算可能稍晚于流）；读取失败时返回 null，按流的结果显示 */
/**
 * 等服务端收尾后的报告：状态以保存结果为准；ready 时返回保存的正文（已做 v4 兜底修正、补健康提示与声明），
 * 流式期间展示的原文在完成后换成与报告页、重新打开时一致的版本。
 */
async function settledReading(
  slug: string,
  id: string,
): Promise<Pick<ReadingView, 'status' | 'content'> | null> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const view = await getReading({ data: { slug, id } }).catch(() => null)
    if (!view) return null
    if (view.status !== 'generating') return view
    await wait(1000)
  }
  return null
}

type ReadingUnlockProps = {
  kind: string
  /** 结果出现前为 null，卡片不显示 */
  request: UnlockRequest | null
  /** 仅供本地演示页：使用固定报价，不读取服务端 */
  previewOffer?: ReadingOffer
  /**
   * 购买前的附加说明，显示在通用说明之上（合盘：对方资料随报告保存，content-growth-v2-tools 决策 7）
   */
  note?: string
  /** 延迟挂载解锁卡的页面（如年度页）在顶层挂载期已锁存的初始身份三态 */
  initialViewer?: ViewerState | undefined
}

/**
 * 解锁卡之后附上「用这个结果问 AI」（product-improve-ai-content 5.1）：与详批是否开放无关，
 * 有结果、站点开启计费与文本 AI，且报价表明至少一个文本模型的 Provider 已配置时显示，
 * 避免没有可用模型时仍提示「按积分计费」的对话入口。
 */
export function ReadingUnlock(props: ReadingUnlockProps) {
  const [chatAvailable, setChatAvailable] = useState(false)
  const latched = useLatchedViewerState(props.initialViewer)
  const [viewerState, setViewerState] = useState<ViewerState>(latched)
  useEffect(() => {
    if (viewerState.status === 'unknown' && latched.status !== 'unknown') setViewerState(latched)
  }, [latched, viewerState.status])
  const effectiveViewer = viewerState.status !== 'unknown' ? viewerState : latched
  // 随解锁卡一起在首次渲染时挂载，登录回跳才能读到 `?unlock=`；结果出现前与可用性未知时入口自身不显示
  const askAi =
    !props.previewOffer && templateConfig.billing.enabled && templateConfig.ai.text.enabled
  return (
    <>
      <ReadingUnlockCard
        {...props}
        initialViewer={effectiveViewer}
        onOffer={(offer) => setChatAvailable(offer.chatAvailable)}
        onViewerState={(next, force) =>
          setViewerState((prev) => (force || prev.status === 'unknown' ? next : prev))
        }
      />
      {askAi ? (
        <AskAiEntry
          kind={props.kind}
          request={chatAvailable ? props.request : null}
          accountUserId={effectiveViewer.status === 'signed_in' ? effectiveViewer.userId : null}
          expectedGuest={effectiveViewer.status === 'guest'}
        />
      ) : null}
    </>
  )
}

function ReadingUnlockCard({
  kind,
  request,
  previewOffer,
  note,
  initialViewer,
  onOffer,
  onViewerState,
}: ReadingUnlockProps & {
  onOffer?: (offer: ReadingOffer) => void
  onViewerState?: (state: ViewerState, force?: boolean) => void
}) {
  const hostSite = useSiteId()
  const pageLocale = usePageLocale()
  const locale = currentAppLocale()
  // 报告站点取「类型 × 语言」的归属（release.ts）：已登记 Host 上两者一致（gate 跨站重定向）；未登记的 workers.dev
  // staging 两站页面都按西方站外观渲染，若用 Host 站点，繁中/韩语详批会被服务端拒绝；
  // 东方站英文与西方站共用 `en`，不能只按语言推断
  const site = readingSite(kind, locale) ?? hostSite
  const [offer, setOffer] = useState<ReadingOffer | null>(previewOffer ?? null)
  // 付款回来或已登录页面读报价失败：没有报价就没有解锁卡，在原位置说明原因或给重试；与具体输入无关
  const [offerIssue, setOfferIssue] = useState<Extract<Phase, { name: 'error' }> | null>(null)
  // 解锁登录回跳后余额不够、且新账户没拿到注册赠送：在积分包上方说明原因（只在这一次回跳显示）
  const [bonusReason, setBonusReason] = useState<string | null>(null)
  // 本页开始过的报告，按账号 + 类型 + 语言 + 输入存取：重试时先找回同一份，改了任何一样都找不到旧的
  const started = useRef(new Map<string, StartedReading>())
  const startedKey = (userId: string, requestKey: string) => `${userId} ${requestKey}`
  // 只在工具页传来新的输入时重算：页面换语言时工具页会重新渲染；另一标签页改了语言 Cookie 不算本页换语言
  // biome-ignore lint/correctness/useExhaustiveDependencies: 语言随 request 一起取，见上
  const requestKey = useMemo(
    () => request && readingRequestKey(kind, locale, request.input),
    [kind, request],
  )
  // 登录 / 付款回来、工具页还没恢复出结果（输入仍是进页面时的样子）：先显示自动继续的那一份
  const [returning, setReturning] = useState<{
    readonly from: string | null
    readonly to: string
  } | null>(null)
  const shownKey =
    returning && (requestKey === null || requestKey === returning.from) ? returning.to : requestKey
  const shownKeyRef = useRef(shownKey)
  shownKeyRef.current = shownKey
  // 界面状态按输入存放，见 Operation
  const [phases, setPhases] = useState<ReadonlyMap<string, Phase>>(new Map())
  const phase = (shownKey !== null && phases.get(shownKey)) || IDLE
  const putPhase = useCallback(
    (key: string, next: Phase) => setPhases((all) => new Map(all).set(key, next)),
    [],
  )
  const show = (operation: Operation, next: Phase) => {
    if (!operation.signal.aborted) putPhase(operation.requestKey, next)
  }
  const operations = useRef(new Set<Operation>())
  const mounted = useRef(true)
  const isShown = (operation: Operation) =>
    mounted.current && shownKeyRef.current === operation.requestKey
  const beginOperation = (
    key: string,
    { submitted = false, parked = IDLE }: Partial<Pick<Operation, 'submitted' | 'parked'>> = {},
  ): Operation => {
    const controller = new AbortController()
    const operation: Operation = {
      requestKey: key,
      controller,
      signal: controller.signal,
      parked,
      submitted,
    }
    operations.current.add(operation)
    return operation
  }
  const park = useCallback(
    (operation: Operation) => {
      operation.controller.abort()
      putPhase(operation.requestKey, operation.parked)
    },
    [putPhase],
  )
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // 开发模式会立刻重新挂载一遍，那不算离开
      queueMicrotask(() => {
        if (mounted.current) return
        for (const operation of operations.current)
          if (!operation.submitted) operation.controller.abort()
      })
    }
  }, [])
  // 在浏览器画出新内容之前取消，旧请求的回应没有机会插在中间
  // biome-ignore lint/correctness/useExhaustiveDependencies: isShown 只读 ref，显示的输入变了才需要重跑
  useLayoutEffect(() => {
    if (requestKey !== null) setReturning((now) => (now?.from === requestKey ? now : null))
    for (const operation of operations.current)
      if (!operation.submitted && !operation.signal.aborted && !isShown(operation)) park(operation)
  }, [requestKey, shownKey, park])
  const resumeToken = useRef<string | null>(null)
  const resumeAccountUserIdRef = useRef<string | null>(null)
  // 报价属于「类型 × 语言」：换了以后，旧的读取回来不再写入
  const offerScope = `${kind} ${locale}`
  const offerScopeRef = useRef(offerScope)
  offerScopeRef.current = offerScope
  const resumeScope = useRef<string | null>(null)
  const initialViewerRef = useRef<ViewerState | undefined>(initialViewer)
  initialViewerRef.current = initialViewer
  // 锁存页面加载时的三态身份（unknown / guest / signed_in）：先读父页或页头已确认的初始身份，
  // 绝不把已确认访客页面上稍后出现的账号 B 误锁成页面账号
  const viewerStateRef = useRef<ViewerState>(
    previewOffer
      ? previewOffer.viewer
        ? { status: 'signed_in', userId: previewOffer.viewer.userId }
        : { status: 'guest' }
      : initialViewer && initialViewer.status !== 'unknown'
        ? initialViewer
        : peekViewerState(),
  )
  // 父组件每次渲染传入新函数；经 ref 调用，避免报价重复读取
  const notifyOffer = useRef(onOffer)
  notifyOffer.current = onOffer
  const applyOffer = useCallback(
    (next: ReadingOffer) => {
      if (offerScopeRef.current !== offerScope) return
      setOffer(next)
      setOfferIssue(null)
      notifyOffer.current?.(next)
    },
    [offerScope],
  )
  const notifyViewerState = useRef(onViewerState)
  notifyViewerState.current = onViewerState
  const track = useToolEvents(kind)
  const section = useRef<HTMLElement>(null)
  useUnlockReveal('reading', section, {
    ready: request !== null || phase.name === 'streaming' || phase.name === 'done',
    busy: phase.name === 'busy',
  })

  const lockViewerState = useCallback((next: ViewerState, force = false) => {
    if (next.status === 'unknown') return
    if (force || viewerStateRef.current.status === 'unknown') {
      viewerStateRef.current = next
      notifyViewerState.current?.(next, force)
    }
  }, [])

  if (
    !previewOffer &&
    viewerStateRef.current.status === 'unknown' &&
    initialViewer &&
    initialViewer.status !== 'unknown'
  ) {
    viewerStateRef.current = initialViewer
  }

  // 积分不足、展示积分包即为付费墙曝光（含登录 / 支付回跳后直接进入该步骤）
  useEffect(() => {
    if (phase.name === 'packs') trackEvent('paywall_view')
  }, [phase.name])

  // 第 1 步：早于工具页读取输入。有发起账号的在所有 useEffect 之前锁存它，确保后续请求绝不走公开 getReadingOffer；
  // 没有本标签页记录的令牌把其中的分享输入写成 `#r=`
  useLayoutEffect(() => {
    const token = new URLSearchParams(window.location.search).get(UNLOCK_PARAM)
    if (!token) return
    resumeToken.current = token
    const back = openUnlockReturn()
    const userId = peekUnlockRecord(token, 'reading', kind)?.userId
    if (userId) {
      resumeAccountUserIdRef.current = userId
      resumeScope.current = offerScopeRef.current
      lockViewerState({ status: 'signed_in', userId }, true)
    }
    if (back instanceof Promise || back.status !== 'none') return
    const payload = peekUnlockToken(token)
    if (payload?.kind !== kind) return
    beginReturn(payload.intent ?? 'reading')
    if (!new URLSearchParams(window.location.hash.slice(1)).has(SHARE_PARAM))
      window.history.replaceState(
        window.history.state,
        '',
        `${window.location.pathname}${window.location.search}#${SHARE_PARAM}=${encodeShareInput(payload.share)}`,
      )
  }, [kind, lockViewerState])

  const fetchOffer = useCallback(
    async (bonusReason = false, guest = false) => {
      if (previewOffer) return previewOffer
      return getReadingOffer({
        data: {
          kind,
          locale,
          ...(bonusReason && { bonusReason: true }),
          ...(guest && { guest: true }),
        },
      })
    },
    [kind, locale, previewOffer],
  )

  const syncKnownViewer = useCallback(() => {
    if (viewerStateRef.current.status !== 'unknown') return
    const known =
      initialViewerRef.current && initialViewerRef.current.status !== 'unknown'
        ? initialViewerRef.current
        : peekViewerState()
    if (known.status !== 'unknown') lockViewerState(known)
  }, [lockViewerState])

  /** `bonusReason`：解锁登录回跳时一并读取注册赠送没到账的原因（其余报价请求不读，见 readings.functions.ts） */
  const refresh = useCallback(
    async (bonusReason = false) => {
      syncKnownViewer()
      const next = await fetchOffer(bonusReason, viewerStateRef.current.status === 'guest')
      // 报价飞行期间若页头或父页已先确认身份，按已确认身份落锁，绝不吞并后来登录的账号 B
      syncKnownViewer()
      const locked = viewerStateRef.current
      if (locked.status === 'guest') {
        const guestOffer = next.viewer ? { ...next, viewer: null } : next
        applyOffer(guestOffer)
        return guestOffer
      }
      if (locked.status === 'signed_in' && next.viewer?.userId !== locked.userId) {
        if (offerScopeRef.current !== offerScope) return next
        // 已锁存初始账号：绝不覆盖为新号或空会话，也不把新号余额写入 state
        setOffer(
          (prev) =>
            prev ??
            (next.available
              ? {
                  ...next,
                  viewer: {
                    userId: locked.userId,
                    slug: '',
                    balance: 0,
                    subscribed: false,
                    signupBonusReason: null,
                  },
                }
              : next),
        )
        notifyOffer.current?.(next)
        return next
      }
      if (locked.status === 'unknown' && next.available) {
        lockViewerState(
          next.viewer ? { status: 'signed_in', userId: next.viewer.userId } : { status: 'guest' },
        )
      }
      applyOffer(next)
      return next
    },
    [applyOffer, fetchOffer, lockViewerState, offerScope, syncKnownViewer],
  )

  /** 没读到报价：会话过期 / 换号 / 封禁说明原因；付款回来的给重试；其余照旧不显示解锁卡 */
  const failOffer = useCallback(
    (message: string | null) => {
      if (offerScopeRef.current !== offerScope) return
      setOffer(null)
      if (message) setOfferIssue({ name: 'error', message, retryable: false })
      else if (resumeAccountUserIdRef.current) setOfferIssue({ name: 'error' })
    },
    [offerScope],
  )

  /** 已确认账号的只走带账号核对的报价，绝不退回公开报价替别的账号领每日积分 */
  const loadOffer = useCallback(async () => {
    try {
      syncKnownViewer()
      const locked = viewerStateRef.current
      if (locked.status !== 'signed_in') return void (await refresh())
      const data = { kind, locale, accountUserId: locked.userId }
      applyOffer(
        resumeAccountUserIdRef.current
          ? await within(checkReadingOffer({ data }), RETURN_OFFER_MS)
          : await checkReadingOffer({ data }),
      )
    } catch (error) {
      failOffer(sessionEndMessage(error, pageLocale))
    }
  }, [applyOffer, failOffer, kind, locale, pageLocale, refresh, syncKnownViewer])

  const reloading = useRef(false)
  const retryOffer = async () => {
    if (reloading.current) return
    reloading.current = true
    await loadOffer()
    reloading.current = false
  }

  useEffect(() => {
    if (previewOffer) {
      setOffer(previewOffer)
      notifyOffer.current?.(previewOffer)
      return
    }
    // 支付回跳携带发起账号：由下方回跳 effect 直接走 checkReadingOffer，不触发公开 getReadingOffer；之后换了语言照常重读
    if (resumeScope.current === offerScope) return
    resumeScope.current = null
    void loadOffer()
  }, [loadOffer, offerScope, previewOffer])

  // 未登录且注册赠送够付：免费说明的文案按需加载（free-copy.ts）；加载完成前卡片先不显示，失败时按原样显示
  const freeCandidate = !!offer && !offer.viewer && offer.freeBonus > 0
  const [freeCopy, setFreeCopy] = useState<FreeCopy | null | false>(null)
  useEffect(() => {
    if (freeCandidate && freeCopy === null)
      import('./free-copy.ts').then(
        (module) => setFreeCopy(module.freeCopy),
        () => setFreeCopy(false),
      )
  }, [freeCandidate, freeCopy])

  const returnPath = () => window.location.pathname

  const issueToken = async (share: ShareInput) =>
    (await createReadingUnlock({ data: { kind, share: { ...share }, returnTo: returnPath() } }))
      .token

  const goLogin = async (operation: Operation, input: unknown, share: ShareInput) => {
    show(operation, {
      name: 'busy',
      label: m.readings_unlock_redirecting({}, { locale: pageLocale }),
    })
    const token = await issueToken(share)
    if (operation.signal.aborted) return
    const redirect = unlockReturnPath(returnPath(), token)
    leaveForUnlock({ target: 'reading', kind, token, userId: null, share, input })
    window.location.assign(
      localizeHref(`/login?redirect=${encodeURIComponent(redirect)}`, { locale: pageLocale }),
    )
  }

  const refreshAfterGenerate = async (accountUserId: string) => {
    try {
      applyOffer(await checkReadingOffer({ data: { kind, locale, accountUserId } }))
    } catch (error) {
      // 生成结束后的余额后台刷新：换号/过期/封禁时不覆盖已产出的报告，也不回退公开报价替新号领每日积分
      void sessionEndMessage(error, pageLocale)
    }
  }

  const recordOutcome = (report: StartedReading, event: 'generate_success' | 'generate_fail') => {
    if (report.counted) return
    report.counted = true
    if (event === 'generate_fail') trackEvent(event)
    else trackEvent(event, report.fromLogin ? { entry: 'unlock' } : {})
  }

  /**
   * 按 id 找回本页已开始的报告：流中途断开后直接等；`retry`（访客点重试）先读一次。
   * 返回 false 只有一种含义：点重试时确认这份已失败或不存在，可以重新生成
   */
  const recover = async (
    report: StartedReading,
    operation: Operation,
    retry = false,
  ): Promise<boolean> => {
    const { id, emailed } = report
    const { signal } = operation
    // 之后只是读取，可以随换输入取消；断开时访客已在别的输入上，等改回来点了再找
    operation.submitted = false
    if (!isShown(operation)) {
      park(operation)
      return true
    }
    let saved = retry ? await lookupReading(report, pageLocale, signal) : null
    if (signal.aborted) return true
    if (retry && (saved?.status === 'failed' || saved?.status === 'missing')) {
      if (saved.status === 'failed') recordOutcome(report, 'generate_fail')
      return false
    }
    if (saved?.status === 'generating') {
      report.text = saved.content || report.text
      show(operation, { name: 'streaming', id, text: report.text })
    }
    if (!saved || saved.status === 'generating') {
      saved = await waitForReading(report, pageLocale, signal)
      if (!saved || signal.aborted) return true
      // 已经等过，仍不确定：不当失败，也不记事件
      if (saved.status === 'generating' || saved.status === 'unknown') {
        show(operation, { name: 'done', id, text: report.text, emailed, unsure: true })
        return true
      }
    }
    if (saved.status === 'ready') {
      recordOutcome(report, 'generate_success')
      show(operation, { name: 'done', id, text: saved.content.trim() || report.text, emailed })
    } else if (saved.status === 'failed') {
      recordOutcome(report, 'generate_fail')
      show(operation, { name: 'failed' })
    } else if (saved.status === 'ended') {
      show(operation, { name: 'error', message: saved.message, retryable: false })
      return true
    } else {
      // 只有「读不到状态」说明重试会先找已有报告；不提扣分：报告若已在别处删除，重试确认不存在后会重新生成并扣分
      show(operation, {
        name: 'error',
        ...(saved.status === 'unknown'
          ? { message: m.readings_unlock_status_unknown({}, { locale: pageLocale }) }
          : {}),
      })
      return true
    }
    void refreshAfterGenerate(report.userId)
    return true
  }

  /**
   * `slug` 取调用方刚读到的报价（回跳时组件里的报价可能还是挂载时的空值），用于读取报告的保存状态；
   * `fromLogin`：未登录点解锁、登录后回到本页自动继续，成功事件带 `entry=unlock`（AnalyticsProps.entry）；
   * `accountUserId`：已登录页面的初始账号 id，经请求头交给服务端核对，换号返 409 且绝不跳去登录页
   */
  const generate = async (
    operation: Operation,
    input: unknown,
    slug: string,
    fromLogin: boolean,
    accountUserId: string,
  ) => {
    // 提交前最后核对：已换输入或离开的，不为旧输入扣积分
    if (operation.signal.aborted) return
    operation.submitted = true
    show(operation, { name: 'busy', label: m.readings_generating({}, { locale: pageLocale }) })
    const response = await fetch('/api/readings', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(accountUserId ? { [ACCOUNT_USER_HEADER]: accountUserId } : {}),
      },
      body: JSON.stringify({ kind, input, locale, site }),
    })
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as {
        error?: { code?: string }
      } | null
      if (body?.error?.code === ACCOUNT_SWITCHED)
        return show(operation, {
          name: 'error',
          message: m.account_errors_account_switched({}, { locale: pageLocale }),
          retryable: false,
        })
      return show(operation, { name: 'error' })
    }
    if (response.status === 403) {
      const body = (await response.json().catch(() => null)) as {
        error?: { code?: string }
      } | null
      if (body?.error?.code === 'USER_BANNED')
        return show(operation, {
          name: 'error',
          message: m.account_errors_user_banned({}, { locale: pageLocale }),
          retryable: false,
        })
      return show(operation, { name: 'error' })
    }
    // 页面原已登录：留在本页保排盘结果与输入，不跳转登录页、不把出生信息写入登录回跳 URL
    if (response.status === 401)
      return show(operation, {
        name: 'error',
        message: m.account_errors_session_required({}, { locale: pageLocale }),
        retryable: false,
      })
    if (response.status === 402) {
      applyOffer(await checkReadingOffer({ data: { kind, locale, accountUserId } }))
      return show(operation, { name: 'packs' })
    }
    if (!response.ok || !response.body) return show(operation, { name: 'error' })
    const emailed = response.headers.get(EMAIL_DELIVERY_HEADER) === 'queued'
    const remember = (id: string) => {
      const report: StartedReading = {
        id,
        slug,
        userId: accountUserId,
        kind,
        locale,
        requestKey: readingRequestKey(kind, locale, input),
        emailed,
        fromLogin,
        text: '',
        counted: false,
      }
      started.current.set(startedKey(accountUserId, report.requestKey), report)
      return report
    }
    const id = response.headers.get('x-reading-id')
    if (!id) {
      // 同一请求 10 分钟内已有报告：打开那一份，不重复扣费
      const existing = (await response.json().catch(() => null)) as {
        reading?: { id: string }
      } | null
      if (!existing?.reading) return show(operation, { name: 'error' })
      if (isShown(operation))
        return window.location.assign(
          withEntryLocale(`/app/${slug}/readings/${existing.reading.id}`, pageLocale),
        )
      // 访客已在别的输入上：不带走页面，改回来点时再打开。那一份不是这次生成的，不记成功或失败
      remember(existing.reading.id).counted = true
      return show(operation, IDLE)
    }
    // 拿到报告 id 才算开始生成：401 / 402 与重复请求不计入
    trackEvent('generate_start')
    show(operation, { name: 'streaming', id, text: '' })
    const report = remember(id)
    let result: StreamProgress
    try {
      result = await readReadingStream(response.body, (progress) => {
        report.text = progress.text
        show(operation, { name: 'streaming', id, text: progress.text })
      })
    } catch {
      // 切后台或断网打断了读取，服务端仍会写完：不当失败，按保存的状态决定
      return recover(report, operation)
    }
    // 章节不全等未完整完成的报告由服务端标记失败并退回积分：流结束后以保存的状态为准；
    // 流中途出错时，只有保存状态确认完成才算成功（已输出部分正文也不算）
    const settled = await settledReading(slug, id)
    if (settled?.status === 'failed' || (result.failed && settled?.status !== 'ready')) {
      void refreshAfterGenerate(accountUserId)
      recordOutcome(report, 'generate_fail')
      return show(operation, { name: 'failed' })
    }
    // 只有保存状态明确为 ready 才算成功；读不到状态或仍在生成（截断）时不记成功，页面照常显示已输出的正文
    if (settled?.status === 'ready') recordOutcome(report, 'generate_success')
    const saved = settled?.status === 'ready' ? settled.content?.trim() : ''
    show(operation, { name: 'done', id, text: saved || result.text, emailed })
    void refreshAfterGenerate(accountUserId)
  }

  const run = async (operation: Operation, action: () => Promise<unknown>) => {
    try {
      await action()
    } catch (error) {
      if (operation.signal.aborted) return
      const message = sessionEndMessage(error, pageLocale)
      show(operation, message ? { name: 'error', message, retryable: false } : { name: 'error' })
    } finally {
      operations.current.delete(operation)
    }
  }

  const unlock = () => {
    if (!request || !requestKey) return
    setReturning(null)
    const operation = beginOperation(requestKey)
    return run(operation, async () => {
      syncKnownViewer()
      const locked = viewerStateRef.current
      const lockedUserId = locked.status === 'signed_in' ? locked.userId : null
      // 未登录的点击会去登录页，是「点解锁 → 注册 → 生成」漏斗的第一步
      track('unlock_click', lockedUserId || offer?.viewer ? {} : { entry: 'unlock' })
      show(operation, { name: 'busy', label: m.readings_generating({}, { locale: pageLocale }) })
      if (lockedUserId !== null) {
        // 本页已为这份输入开始过报告：先找回它，不看余额也不重新生成，否则余额不足的人会被要求再买一次
        const report = started.current.get(
          startedKey(lockedUserId, readingRequestKey(kind, locale, request.input)),
        )
        if (report && (await recover(report, operation, true))) return
        const current = previewOffer
          ? previewOffer
          : await checkReadingOffer({
              data: { kind, locale, accountUserId: lockedUserId },
            })
        applyOffer(current)
        if (operation.signal.aborted) return
        if (!current.available || !current.viewer) return show(operation, { name: 'error' })
        // 付款确认超时后点击：仍未到账时留在当前提示，不回到积分包选择，避免重复付款
        if (current.viewer.balance < current.credits)
          return show(operation, phase.name === 'payment-pending' ? phase : { name: 'packs' })
        return generate(operation, request.input, current.viewer.slug, false, lockedUserId)
      }
      // 访客路径：服务端先核对会话是否仍为未登录，绝不走公开 getReadingOffer 替新号领每日积分或查余额
      const check = previewOffer ? { status: 'guest' as const } : await checkGuestUnlock()
      if (operation.signal.aborted) return
      if (check.status === 'guest') return goLogin(operation, request.input, request.share)
      if (check.status === 'banned')
        return show(operation, {
          name: 'error',
          message: m.account_errors_user_banned({}, { locale: pageLocale }),
          retryable: false,
        })
      return show(operation, {
        name: 'error',
        message: m.account_errors_account_switched({}, { locale: pageLocale }),
        retryable: false,
      })
    })
  }

  const buy = (pack: ReadingPack | ReadingPlan) => {
    if (!request || !requestKey || !offer?.viewer) return
    const { viewer } = offer
    setReturning(null)
    const operation = beginOperation(requestKey, { submitted: true })
    return run(operation, async () => {
      const accountUserId =
        viewerStateRef.current.status === 'signed_in'
          ? viewerStateRef.current.userId
          : viewer.userId
      trackEvent('checkout_start', {
        plan: 'key' in pack ? pack.key : `credits-${pack.credits}`,
      })
      show(operation, {
        name: 'busy',
        label: m.readings_unlock_redirecting({}, { locale: pageLocale }),
      })
      const token = await issueToken(request.share)
      const result = await checkoutCustomer({
        data: {
          slug: viewer.slug,
          ...(accountUserId ? { accountUserId } : {}),
          provider: pack.provider as 'stripe' | 'paypal',
          planPriceId: pack.planPriceId,
          idempotencyKey: crypto.randomUUID(),
          returnTo: unlockReturnPath(returnPath(), token),
        },
      })
      if (!result.ok)
        return show(operation, {
          name: 'error',
          checkoutUnavailable: result.error === 'BILLING_CHECKOUT_UNAVAILABLE',
        })
      leaveForUnlock({
        target: 'reading',
        kind,
        token,
        userId: accountUserId,
        share: request.share,
        input: request.input,
      })
      window.location.assign(result.result.url)
    })
  }

  // 第 2 步：本标签页发起的解锁在登录 / 支付回跳后自动继续
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在挂载时处理一次回跳
  useEffect(() => {
    const token = resumeToken.current
    if (!token) return
    const pending = takeUnlockRecord(token, 'reading', kind)
    const params = cleanUnlockParams()
    if (!pending) return
    const checkout = params.get('checkout')
    const operation = beginOperation(readingRequestKey(kind, locale, pending.input), {
      parked: checkout === 'success' ? { name: 'payment-pending' } : IDLE,
    })
    shownKeyRef.current = operation.requestKey
    setReturning({ from: requestKey, to: operation.requestKey })
    /** 支付回跳且存在发起账号：首次报价、每次轮询全部走带 accountUserId 的 checkReadingOffer，绝不走公开 getReadingOffer 替新号领每日积分 */
    const accountOffer = (accountUserId: string) =>
      checkReadingOffer({ data: { kind, locale, accountUserId } })
    const first = async () => {
      const payload = await openReadingUnlock({ data: { token } })
      const valid = payload?.kind === kind
      if (pending.userId) return { valid, offer: await accountOffer(pending.userId) }
      // 没有 checkout 参数且无 pending.userId 即真访客登录回跳：按新登录账号续接
      return { valid, offer: valid ? await fetchOffer(checkout === null) : null }
    }
    void run(operation, async () => {
      show(operation, { name: 'busy', label: m.readings_generating({}, { locale: pageLocale }) })
      let opened: Awaited<ReturnType<typeof first>>
      try {
        opened = await (pending.userId ? within(first(), RETURN_OFFER_MS) : first())
      } catch (error) {
        if (!pending.userId) throw error
        // 带账号的回跳只在这里读报价：失败不论访客还在不在原输入上都要说明或给重试，否则整张卡不出现
        failOffer(sessionEndMessage(error, pageLocale))
        return show(operation, operation.parked)
      }
      // 已换输入也要用这份报价，新的输入才有解锁卡
      let current = opened.offer
      if (current) applyOffer(current)
      if (!opened.valid || !current?.available || !current.viewer) return show(operation, IDLE)
      lockViewerState(
        { status: 'signed_in', userId: current.viewer.userId },
        Boolean(pending.userId),
      )
      if (operation.signal.aborted) return
      if (checkout === 'canceled') return show(operation, { name: 'packs' })
      // 积分由支付 webhook 异步入账：付款成功回跳后按 PAYMENT_POLL_DELAYS 轮询余额，
      // 单次读取失败沿用上一次结果继续等待；换号/过期/封禁立即中止轮询并提示
      for (const delay of checkout === 'success' ? PAYMENT_POLL_DELAYS : []) {
        if (!current.viewer || current.viewer.balance >= current.credits) break
        show(operation, {
          name: 'busy',
          label: m.readings_unlock_confirming({}, { locale: pageLocale }),
        })
        await wait(delay)
        if (operation.signal.aborted) return
        const previous: ReadingOffer = current
        if (pending.userId) {
          try {
            current = await accountOffer(pending.userId)
          } catch (error) {
            const message = sessionEndMessage(error, pageLocale)
            if (message) return show(operation, { name: 'error', message, retryable: false })
            current = previous
          }
        } else {
          current = await fetchOffer().catch(() => previous)
        }
        applyOffer(current)
        if (operation.signal.aborted) return
      }
      if (!current.viewer) return show(operation, { name: 'idle' })
      if (current.viewer.balance < current.credits) {
        // 登录回跳、且注册赠送本可让这一份免费（freeBonus > 0，与登录前卡片的「免费」同一判定）却没到账：
        // 讲清原因，下一步仍是积分包 / 订阅。价格高于赠送时登录前本就写了需要积分，只显示常规积分不足
        const reason =
          checkout === null && current.freeBonus > 0 ? current.viewer.signupBonusReason : null
        if (reason)
          setBonusReason(
            await import('./bonus-reason-copy.ts').then(
              (module) => module.bonusReasonText(reason),
              () => null,
            ),
          )
        if (operation.signal.aborted) return
        return show(
          operation,
          checkout === 'success' ? { name: 'payment-pending' } : { name: 'packs' },
        )
      }
      // 没有 checkout 参数即登录回跳（支付回跳由 billing-return 追加 checkout）
      return generate(
        operation,
        pending.input,
        current.viewer.slug,
        checkout === null,
        current.viewer.userId,
      )
    })
  }, [])

  const generating = phase.name === 'streaming' || phase.name === 'done'
  if (offer?.comingSoon && request && phase.name === 'idle')
    return <ReadingComingSoon kind={kind} />
  if (!offer?.available) {
    // 支付回跳或延迟挂载已登录页首查失败（未走公开报价，offer 为空）：说明原因或给重试，不整卡消失
    if (offerIssue && (offerIssue.message || shownKey))
      return (
        <section
          aria-labelledby="reading-unlock-title"
          data-testid="reading-unlock"
          className={cn(shell, 'gap-4')}
        >
          <h2 id="reading-unlock-title" className="m-0 font-heading text-ink text-subtitle">
            {readingTitle(kind)}
          </h2>
          <PhaseMessage
            // 没有会话原因的失败：说明读不到的是余额（取消付款回来也走到这里，不提付款结果）
            phase={{
              ...offerIssue,
              message:
                offerIssue.message ?? m.readings_unlock_balance_unknown({}, { locale: pageLocale }),
            }}
            signedIn
            note={undefined}
            keep={false}
            pageLocale={pageLocale}
            onRetry={retryOffer}
          />
        </section>
      )
    return null
  }
  if (!request && !generating && phase.name === 'idle') return null

  if (generating) {
    const slug = offer.viewer?.slug
    const href =
      phase.id && slug ? withEntryLocale(`/app/${slug}/readings/${phase.id}`, pageLocale) : null
    return (
      <section
        aria-labelledby="reading-full-title"
        aria-busy={phase.name === 'streaming'}
        data-testid="reading-stream"
        ref={section}
        className={cn(shell, 'gap-5')}
      >
        <header className="flex flex-col gap-1">
          <h2
            id="reading-full-title"
            tabIndex={-1}
            data-unlock-next="start"
            className="m-0 scroll-mt-12 font-heading text-ink text-title outline-none"
          >
            {readingTitle(kind)}
          </h2>
          <p role="status" className="m-0 text-caption text-ink-subtle">
            {phase.name === 'streaming'
              ? m.readings_generating()
              : phase.unsure
                ? m.readings_report_unconfirmed()
                : phase.emailed
                  ? m.readings_report_saved_emailed()
                  : m.readings_report_saved()}
          </p>
        </header>
        {phase.text && <Markdown source={toTraditional(phase.text, locale)} />}
        {href && phase.name === 'done' && (
          <a href={href} className={cn(secondaryButton, 'self-start')}>
            {phase.unsure ? m.readings_check_report() : m.readings_open_report()} →
          </a>
        )}
      </section>
    )
  }

  // 支付未开通（没有可购买的积分包或订阅）且余额不够时不显示解锁入口，避免走到无法付款的一步
  if (
    offer.packs.length === 0 &&
    offer.plans.length === 0 &&
    (offer.viewer?.balance ?? 0) < offer.credits
  )
    return null
  // 标价取首选付款方式（packs 已按 template.config 顺序排列）的积分包，与结账扣款币种一致
  const headline = priceForCredits(
    offer.credits,
    offer.packs.filter((pack) => pack.provider === offer.packs[0]?.provider),
  )
  if (freeCandidate && freeCopy === null) return null
  const price = headline === null ? null : displayPrice(headline, locale)
  const busy = phase.name === 'busy'
  // 「免费获取」只给未登录访客，且赠送不少于当前价格（服务端按 signup-offer.ts 算好）；已登录与积分不足的人看到原样
  const copy = freeCandidate && freeCopy ? freeCopy : null
  const free = copy !== null
  // 韩语新文案不在词中间断行（设计稿 SPEC 一）。只用于韩语：中文、日文词间没有空格，keep-all 会整句不换行而溢出
  const keep =
    locale === 'ko'
      ? 'break-keep'
      : // 日文按短语断行，避免在片假名词中间断开（不支持 auto-phrase 的浏览器保持默认）
        locale === 'ja' && 'break-phrase'
  return (
    <section
      aria-labelledby="reading-unlock-title"
      data-testid="reading-unlock"
      ref={section}
      className={cn(shell, 'gap-4')}
    >
      <h2 id="reading-unlock-title" className="m-0 font-heading text-ink text-subtitle">
        {readingTitle(kind)}
      </h2>
      <div className="flex flex-col gap-1">
        <h3 className={label}>{m.readings_unlock_contents()}</h3>
        <ol className="m-0 list-decimal pl-5 text-body text-ink-muted">
          {offer.sections.map((section) => (
            <li key={section}>{section}</li>
          ))}
        </ol>
      </div>
      {offer.sample && (
        <figure data-testid="reading-sample" className="m-0 flex flex-col gap-1">
          <figcaption className={label}>{m.readings_unlock_sample()}</figcaption>
          <blockquote className="m-0 border-line-strong border-l-2 pl-3 text-body text-ink-muted">
            {offer.sample}
          </blockquote>
        </figure>
      )}
      {copy && (
        // 未登录且注册赠送够付（openspec unlock-login-funnel；设计稿 SPEC 一）：主文案说这份免费，原价紧跟其后、在按钮上方
        <p className={cn('m-0 text-balance font-bold font-heading text-ink text-subtitle', keep)}>
          {copy.headline(offer.freeBonus)}
        </p>
      )}
      {/* 免费时原价降为紧跟主文案的一行小字（间距 4 = gap-4 − 3）；空格只加在小字行里，原样时输出不变 */}
      <p
        className={
          free ? cn(label, '-mt-3') : 'm-0 flex scroll-mt-12 flex-wrap items-baseline gap-x-2.5'
        }
        data-testid="reading-price"
        // 积分不足回来时从价格开始露出：原因、余额与充值选项都在它下面
        data-unlock-next={phase.name === 'packs' ? 'start' : undefined}
      >
        <span className={free ? undefined : 'font-heading text-ink text-title'}>
          {m.readings_unlock_credits({ credits: String(offer.credits) })}
        </span>
        {free && ' '}
        {price && <span className={free ? undefined : label}>{price.text}</span>}
        {free && price?.reference && ' '}
        {price?.reference && (
          <span className={free ? undefined : label}>
            {m.billing_cny_reference({ price: price.reference })}
          </span>
        )}
        {copy && `\u00a0· ${copy.later()}`}
      </p>
      {phase.name === 'packs' && bonusReason && (
        <p
          role="status"
          data-testid="reading-bonus-reason"
          className={cn('m-0 text-body text-ink', keep)}
        >
          {bonusReason}
        </p>
      )}
      {phase.name === 'packs' ? (
        <PackChooser
          packs={offer.packs}
          plans={offer.plans}
          locale={locale}
          balance={offer.viewer?.balance ?? 0}
          onPick={buy}
        />
      ) : (
        <button
          type="button"
          onClick={unlock}
          disabled={busy || !request}
          data-testid="reading-unlock-button"
          data-unlock-next="center"
          className={cn(primaryButton, 'w-full sm:w-auto sm:min-w-56 sm:self-start')}
        >
          {busy
            ? phase.label
            : phase.name === 'payment-pending'
              ? m.readings_unlock_payment_pending()
              : copy
                ? copy.cta()
                : // 付费只标在详批按钮上并写明积分数（specs/tool-directory「免费与付费标注」）；
                  // 积分数取本次报价（运行时价格），不写死
                  m.readings_unlock_cta({ credits: String(offer.credits) })}
        </button>
      )}
      <PhaseMessage
        phase={phase}
        signedIn={Boolean(offer.viewer)}
        note={copy?.note()}
        keep={keep}
        pageLocale={pageLocale}
        onRetry={unlock}
      />
      {note && (
        <p role="note" data-testid="reading-unlock-extra-note" className={cn(label, 'max-w-180')}>
          {note}
        </p>
      )}
      <p role="note" className={cn(label, 'max-w-180')}>
        {m.readings_unlock_note()}
      </p>
      {kind === 'saju-compat' ? <Disclaimer /> : <AiDisclaimer />}
    </section>
  )
}

// 设计稿 warm-refresh/ToolBazi.dc.html「完整分析」：解锁卡是结果区里的一个 surface 对象（14px 圆角、不画边框、不再反色），
// 主按钮为文字色药丸；字号取营销作用域的角色类
const shell = 'flex flex-col rounded-object bg-surface p-6 sm:p-8'
const label = 'm-0 text-caption text-ink-subtle'
/** 积分包、订阅选项：整行可点，左侧名称、右侧价格 */
const option =
  'flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 rounded-field px-4 py-2 text-left font-medium text-body transition-colors focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-3'

/**
 * 运营关闭时的占位：只显示名称与「即将开放」，不显示价格、解锁按钮或目录。
 * 也供该语言尚未开放详批的工具页直接使用（合盘 zh / ja / en，content-growth-v2-tools 12.3）。
 */
export function ReadingComingSoon({ kind }: { kind: string }) {
  return (
    <section
      aria-labelledby="reading-coming-soon-title"
      data-testid="reading-coming-soon"
      className={cn(shell, 'gap-1')}
    >
      <h2 id="reading-coming-soon-title" className="m-0 font-heading text-ink text-subtitle">
        {readingTitle(kind)}
      </h2>
      <p className="m-0 text-body text-ink-muted">
        {kind === 'saju-compat' ? m.compat_coming_soon() : m.readings_coming_soon()}
      </p>
    </section>
  )
}

function PhaseMessage({
  phase,
  signedIn,
  note,
  keep,
  pageLocale,
  onRetry,
}: {
  phase: Phase
  signedIn: boolean
  /** 免费说明（free-copy.ts）；没有时用原来的「需要登录」 */
  note: string | undefined
  keep: string | false
  pageLocale: Locale
  onRetry: () => void
}) {
  const text =
    phase.name === 'failed'
      ? m.readings_generate_failed({}, { locale: pageLocale })
      : phase.name === 'error'
        ? (phase.message ??
          (phase.checkoutUnavailable
            ? m.billing_error_checkout_unavailable({}, { locale: pageLocale })
            : m.readings_unlock_error({}, { locale: pageLocale })))
        : null
  const showRetry = phase.name === 'failed' || (phase.name === 'error' && phase.retryable !== false)
  if (text)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-body text-danger">
        <span>{text}</span>
        {showRetry && (
          <button type="button" onClick={onRetry} className={cn(secondaryButton, 'min-h-11 px-5')}>
            {m.readings_retry({}, { locale: pageLocale })}
          </button>
        )}
      </div>
    )
  if (!signedIn && phase.name === 'idle')
    return <p className={cn(label, keep)}>{note ?? m.readings_unlock_signin_note()}</p>
  return null
}

/** 窄屏放不下一行时只在分隔点「·」「・」处换行：套餐名、积分数与价格各自不从中间断开 */
function Phrases({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className}>
      {text.split(/(?<=[·・])/).map((part) => (
        <span key={part} className="inline-block whitespace-pre">
          {part}
        </span>
      ))}
    </span>
  )
}

function PackChooser({
  packs,
  plans,
  locale,
  balance,
  onPick,
}: {
  packs: readonly ReadingPack[]
  plans: readonly ReadingPlan[]
  locale: string
  balance: number
  onPick: (pack: ReadingPack | ReadingPlan) => void
}) {
  // 同一积分包有多个付款方式时先选方式；只有一种时不显示切换。
  // 订阅只在有订阅价格的平台（Stripe）出现：选 PayPal 时不显示订阅（design D3）
  const providers = [...new Set([...packs, ...plans].map((pack) => pack.provider))]
  const [provider, setProvider] = useState(providers[0])
  const shown = packs.filter((pack) => pack.provider === (provider ?? providers[0]))
  const shownPlans = plans.filter((plan) => plan.provider === (provider ?? providers[0]))
  return (
    <fieldset
      tabIndex={-1}
      data-unlock-focus=""
      className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0 outline-none"
    >
      <legend className="mb-2 p-0 text-body text-ink">
        {m.readings_unlock_need_credits()}{' '}
        <span className="text-ink-subtle">
          {m.readings_unlock_balance({ balance: String(balance) })}
        </span>
      </legend>
      {providers.length > 1 && (
        // 分段切换（设计稿 site.css 的 .seg）：surface-2 底，选中项回到页面底色
        <div className="flex gap-0.5 rounded-field bg-surface-2 p-1">
          {providers.map((id) => (
            <label
              key={id}
              className={cn(
                'flex min-h-10 flex-1 cursor-pointer items-center justify-center rounded-sm px-3 text-body transition-colors has-focus-visible:outline-2 has-focus-visible:outline-ring has-focus-visible:outline-offset-2',
                id === provider
                  ? 'bg-background font-medium text-ink ring-1 ring-line'
                  : 'text-ink-muted',
              )}
            >
              <input
                type="radio"
                name="reading-pay-method"
                value={id}
                checked={id === provider}
                onChange={() => setProvider(id)}
                aria-label={`${m.readings_pay_method()}: ${id === 'paypal' ? m.readings_pay_paypal() : m.readings_pay_card()}`}
                data-testid="reading-pay-method"
                className="sr-only"
              />
              {id === 'paypal' ? m.readings_pay_paypal() : m.readings_pay_card()}
            </label>
          ))}
        </div>
      )}
      {shown.map((pack, index) => {
        const price = displayPrice(pack, locale)
        return (
          <button
            key={pack.planPriceId}
            type="button"
            onClick={() => onPick(pack)}
            data-testid="reading-pack"
            className={cn(
              option,
              index === 0
                ? 'bg-brand text-on-brand hover:opacity-90 print:bg-transparent print:text-ink print:ring-1 print:ring-field-border print:ring-inset'
                : 'bg-background text-ink ring-1 ring-field-border ring-inset hover:bg-surface-2',
            )}
          >
            <Phrases text={m.readings_pack_credits({ credits: String(pack.credits) })} />
            <Phrases
              className="ml-auto text-right font-normal text-caption"
              text={
                price.reference
                  ? `${price.text} · ${m.billing_cny_reference({ price: price.reference })}`
                  : price.text
              }
            />
          </button>
        )
      })}
      {shownPlans.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="reading-plans">
          <p className="m-0 mt-1 text-body text-ink">{m.readings_unlock_or_subscribe()}</p>
          {shownPlans.map((plan) => {
            const price = displayPrice(plan, locale)
            return (
              <button
                key={plan.planPriceId}
                type="button"
                onClick={() => onPick(plan)}
                data-testid="reading-plan"
                className={cn(
                  option,
                  'bg-background text-ink ring-1 ring-field-border ring-inset hover:bg-surface-2',
                )}
              >
                <Phrases
                  text={m.readings_plan_option({
                    name: planDisplayName(plan),
                    credits: String(plan.credits),
                  })}
                />
                <Phrases
                  className="ml-auto text-right font-normal text-caption"
                  text={
                    price.reference
                      ? `${m.readings_plan_price({ price: price.text })} · ${m.billing_cny_reference({ price: price.reference })}`
                      : m.readings_plan_price({ price: price.text })
                  }
                />
              </button>
            )
          })}
          <p role="note" className={label}>
            {m.readings_plan_note()}
          </p>
        </div>
      )}
      {paypalUsdNotice(locale, provider ?? providers[0] ?? '') && (
        <p className="m-0 text-body text-ink" data-testid="reading-paypal-usd">
          {m.billing_paypal_usd_note()}
        </p>
      )}
      <p role="note" className={label}>
        {m.readings_pack_price_note()}
      </p>
    </fieldset>
  )
}
