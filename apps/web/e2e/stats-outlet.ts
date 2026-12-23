import { type APIResponse, type BrowserContext, test as base } from '@playwright/test'

/**
 * 三家统计（pvuv、Plausible、Cloudflare）的上报在浏览器里没有出口，脚本照常加载、上报只记录。两层都要在：
 * - 页面脚本之前换掉 sendBeacon、fetch、fetchLater、XMLHttpRequest（{@link closeStatsOutlet}）：发往统计地址的只记录并返回成功。
 *   离页时的 sendBeacon 与 keepalive 请求不经过 Playwright 的路由拦截，会直接发到网络，只能在这里换；
 * - 浏览器把统计主机解析到本机的无效端口（{@link STATS_BROWSER_ARGS}）：别的发送方式也到不了真实服务。
 *   脚本文件因此由 Playwright 进程下载后交给浏览器。
 * 能证明离页上报没有发出的用例见 stats-outlet.spec.ts。
 */
export const STATS_BROWSER_ARGS = [
  // 走系统代理时主机名由代理解析，下面的规则不生效
  '--proxy-server=direct://',
  `--host-resolver-rules=${[
    'pvuv.ai',
    '*.pvuv.ai',
    'stats.ganjiday.com',
    'cloudflareinsights.com',
    '*.cloudflareinsights.com',
  ]
    .map((host) => `MAP ${host} 127.0.0.1:9`)
    .join(',')}`,
]

const STATS_HOSTS = 'pvuv\\.ai|stats\\.ganjiday\\.com|cloudflareinsights\\.com'
const SCRIPTS =
  /^https:\/\/(?:(?:www\.)?pvuv\.ai\/f\.js|stats\.ganjiday\.com\/js\/|static\.cloudflareinsights\.com\/)/

type Script = { contentType: string; body: Buffer }
const scripts = new Map<string, Script>()
/** 每个进程只下载一次；2026-12-23 本机整套里有一次下载中断，失败时再取一次 */
async function downloadScript(url: string, fetchScript: () => Promise<APIResponse>) {
  for (let round = 0; round < 2 && !scripts.has(url); round += 1)
    try {
      const response = await fetchScript()
      if (response.ok())
        scripts.set(url, {
          contentType: response.headers()['content-type'] ?? 'text/javascript',
          body: await response.body(),
        })
    } catch {}
  return scripts.get(url)
}

export interface StatsReport {
  readonly url: string
  /** 与 Playwright 的 resourceType 同名：sendBeacon 为 ping */
  readonly type: string
  readonly body: string
}

/**
 * 关上出口，上报逐条交给 `onReport`。记录先写进本标签的 sessionStorage 再交；离页时来不及交的，
 * 由同源的下一份文档补交。`extraHost` 只给自测用。
 */
export async function closeStatsOutlet(
  context: BrowserContext,
  onReport: (report: StatsReport) => void = () => {},
  extraHost?: string,
): Promise<void> {
  const seen = new Set<string>()
  await context.exposeFunction('__e2eStatsReport', (id: string, report: StatsReport) => {
    if (seen.has(id)) return
    seen.add(id)
    onReport(report)
  })
  await context.addInitScript(
    ({ hosts }) => {
      type Report = { url: string; type: string; body: string }
      const KEY = 'e2e-stats-reports'
      const statsHost = new RegExp(`(?:^|\\.)(?:${hosts})$`)
      const deliver = (
        window as unknown as { __e2eStatsReport: (id: string, report: Report) => Promise<void> }
      ).__e2eStatsReport
      const read = (): Record<string, Report> => {
        try {
          return JSON.parse(sessionStorage.getItem(KEY) ?? '{}')
        } catch {
          return {}
        }
      }
      const write = (all: Record<string, Report>) => {
        try {
          sessionStorage.setItem(KEY, JSON.stringify(all))
        } catch {
          // 没有存储的框架（如 sandbox iframe）：只能实时交
        }
      }
      const hand = (id: string, report: Report) =>
        void deliver(id, report).then(
          () => {
            const all = read()
            delete all[id]
            write(all)
          },
          () => {},
        )
      const record = (url: string, type: string, body: string) => {
        const id = crypto.getRandomValues(new Uint32Array(3)).join('-')
        const report = { url: new URL(url, location.href).href, type, body }
        write({ ...read(), [id]: report })
        hand(id, report)
      }
      // 上一份文档离页时没交完的
      for (const [id, report] of Object.entries(read())) hand(id, report)

      const isReport = (url: string) => {
        try {
          const { hostname, pathname } = new URL(url, location.href)
          return statsHost.test(hostname) || pathname === '/cdn-cgi/rum'
        } catch {
          return false
        }
      }
      // Blob 只能异步读，离页时来不及：创建时就记下文字内容
      const blobTexts = new WeakMap<Blob, string>()
      window.Blob = new Proxy(Blob, {
        construct(target, args, newTarget) {
          const blob = Reflect.construct(target, args, newTarget)
          const parts: unknown[] = args[0] ?? []
          if (parts.every((part) => typeof part === 'string')) blobTexts.set(blob, parts.join(''))
          return blob
        },
      })
      const text = (body: unknown) =>
        body == null
          ? ''
          : body instanceof Blob
            ? (blobTexts.get(body) ?? '[无法读取的 Blob]')
            : String(body)

      const beacon = Navigator.prototype.sendBeacon
      Navigator.prototype.sendBeacon = function (url, data) {
        if (!isReport(String(url))) return beacon.call(this, url, data)
        record(String(url), 'ping', text(data))
        return true
      }
      const target = window as unknown as Record<string, unknown>
      for (const name of ['fetch', 'fetchLater']) {
        const original = target[name] as typeof fetch | undefined
        if (!original) continue
        target[name] = (input: RequestInfo | URL, init?: RequestInit) => {
          const request = input instanceof Request ? input : undefined
          const url = request?.url ?? String(input)
          if (!isReport(url)) return original.call(window, input, init)
          if (init?.body == null && request?.body)
            void request
              .clone()
              .text()
              .then((body) => record(url, 'fetch', body))
          else record(url, 'fetch', text(init?.body))
          return name === 'fetch'
            ? Promise.resolve(new Response(null, { status: 204 }))
            : { activated: false }
        }
      }
      const { open, send } = XMLHttpRequest.prototype
      const opened = new WeakMap<XMLHttpRequest, string>()
      XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
        const url = String(args[1])
        if (isReport(url)) opened.set(this, url)
        else opened.delete(this)
        return (open as (...args: unknown[]) => void).apply(this, args)
      } as typeof open
      XMLHttpRequest.prototype.send = function (body) {
        const url = opened.get(this)
        if (url === undefined) return send.call(this, body)
        record(url, 'xhr', text(body))
        setTimeout(() => {
          for (const [name, value] of Object.entries({ readyState: 4, status: 204 }))
            Object.defineProperty(this, name, { configurable: true, value })
          for (const event of ['readystatechange', 'load', 'loadend'])
            this.dispatchEvent(new Event(event))
        })
      }
    },
    { hosts: extraHost ? `${STATS_HOSTS}|${extraHost}` : STATS_HOSTS },
  )
  // 其余发往统计主机的请求（图片、iframe 等）：记录并就地应答，由用例判为异常
  await context.route(
    ({ hostname }) => new RegExp(`(?:^|\\.)(?:${STATS_HOSTS})$`).test(hostname),
    async (route) => {
      const request = route.request()
      if (request.method() === 'GET' && SCRIPTS.test(request.url())) {
        const script = await downloadScript(request.url(), () => route.fetch())
        // 页面已关闭时应答会报错，忽略
        return (script ? route.fulfill(script) : route.abort()).catch(() => {})
      }
      onReport({
        url: request.url(),
        type: request.resourceType(),
        body: request.postData() ?? '',
      })
      await route.fulfill({ status: 204, body: '' })
    },
  )
}

/** 只渲染页面、不核对上报的线上用例用它：每条用例自动关上出口 */
export const test = base.extend<{ statsOutlet: undefined }>({
  statsOutlet: [
    async ({ context }, use) => {
      await closeStatsOutlet(context)
      await use(undefined)
    },
    { auto: true },
  ],
})
