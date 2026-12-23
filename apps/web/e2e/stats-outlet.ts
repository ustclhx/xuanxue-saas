import { type APIResponse, type BrowserContext, test as base, type Page } from '@playwright/test'

/**
 * 三家统计（pvuv、Plausible、Cloudflare）的上报在浏览器里没有出口，脚本照常加载、上报只记录。两层都要在：
 * - 页面脚本之前换掉 sendBeacon、fetch、fetchLater、XMLHttpRequest（{@link closeStatsOutlet}）：发往统计地址的只记录并返回成功。
 *   离页时的 sendBeacon 与 keepalive 请求不经过 Playwright 的路由拦截，会直接发到网络，只能在这里换；
 * - 浏览器把统计主机解析到本机的无效端口（{@link STATS_BROWSER_ARGS}）：别的发送方式也到不了真实服务。
 *   脚本文件因此由 Playwright 进程下载后交给浏览器。
 * Cloudflare 还会往当前站点自己的 `/cdn-cgi/rum`（或带尾斜杠）上报，解析规则管不到，由页面替换与路由两处拦。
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
const RUM_PATH = '^/cdn-cgi/rum/?$'
/** 只放行这三个脚本（查询串不限），也不跟随跳转 */
const SCRIPTS = new Set([
  'https://www.pvuv.ai/f.js',
  'https://stats.ganjiday.com/js/script.manual.js',
  'https://static.cloudflareinsights.com/beacon.min.js',
])
const isScript = ({ origin, pathname }: URL) => SCRIPTS.has(origin + pathname)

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
  /** 正文没能还原成文字（body 为空），{@link settleStatsReports} 会判失败 */
  readonly unreadable?: true
}

interface Outlet {
  readonly unreadable: string[]
  /** 每个标签页到过的站点 */
  readonly visited: Map<Page, Set<string>>
}
const outlets = new WeakMap<BrowserContext, Outlet>()

/**
 * 核对上报之前调用：等已发出的上报全部交到 `onReport`（含异步读正文的、上一份文档离页时没交完的）。
 * 有读不到正文的就抛错并写出上报地址，否则它会躲过「不含令牌」之类的断言。
 */
export async function settleStatsReports(context: BrowserContext): Promise<void> {
  const outlet = outlets.get(context)
  if (!outlet) throw new Error('先用 closeStatsOutlet 关上统计出口')
  for (const page of context.pages()) {
    // 先等各文档自己的，再补交已离开的文档留下的
    for (const leftovers of [false, true])
      for (const frame of page.frames())
        await frame
          .evaluate(
            (leftovers) =>
              (
                window as Window & { __e2eStatsSettle?: (leftovers: boolean) => Promise<void> }
              ).__e2eStatsSettle?.(leftovers),
            leftovers,
          )
          .catch((error: unknown) => {
            if (!frame.isDetached()) throw error
          })
    const here = new URL(page.url()).origin
    const away = [...(outlet.visited.get(page) ?? [])].filter((origin) => origin !== here)
    if (away.length)
      throw new Error(`离开 ${away.join('、')} 时没交完的上报要回到该站点才读得到，请在离开前核对`)
  }
  if (outlet.unreadable.length)
    throw new Error(`统计上报读不到正文，无法核对内容：${outlet.unreadable.join('、')}`)
}

/**
 * 关上出口，上报逐条交给 `onReport`。记录先写进本标签的 sessionStorage 再交；离页时来不及交的，
 * 由同源的下一份文档补交。核对前先 {@link settleStatsReports}。`extraHost` 只给自测用。
 */
export async function closeStatsOutlet(
  context: BrowserContext,
  onReport: (report: StatsReport) => void = () => {},
  extraHost?: string,
): Promise<void> {
  const outlet: Outlet = { unreadable: [], visited: new Map() }
  outlets.set(context, outlet)
  const watch = (page: Page) => {
    const origins = new Set<string>()
    outlet.visited.set(page, origins)
    page.on('framenavigated', (frame) => {
      const { origin } = new URL(frame.url())
      if (frame === page.mainFrame() && origin !== 'null') origins.add(origin)
    })
  }
  context.pages().forEach(watch)
  context.on('page', watch)
  const accept = (report: StatsReport) => {
    if (report.unreadable) outlet.unreadable.push(report.url)
    onReport(report)
  }
  const seen = new Set<string>()
  await context.exposeFunction('__e2eStatsReport', (id: string, report: StatsReport) => {
    if (seen.has(id)) return
    seen.add(id)
    accept(report)
  })
  await context.addInitScript(
    ({ hosts, rumPath }) => {
      type Report = { url: string; type: string; body: string; unreadable?: true }
      const KEY = 'e2e-stats-reports'
      const statsHost = new RegExp(`(?:^|\\.)(?:${hosts})$`)
      const rum = new RegExp(rumPath)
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
      const inFlight = new Set<Promise<void>>()
      const track = (work: Promise<void>) => {
        inFlight.add(work)
        void work.finally(() => inFlight.delete(work))
      }
      const hand = (id: string, report: Report) =>
        deliver(id, report).then(
          () => {
            const all = read()
            delete all[id]
            write(all)
          },
          () => {},
        )
      /** 本文档还在读正文的 */
      const reading = new Set<string>()
      const handLeftovers = () => {
        for (const [id, report] of Object.entries(read()))
          if (!reading.has(id)) track(hand(id, report))
      }
      const record = (url: string, type: string, body: unknown) => {
        const id = crypto.getRandomValues(new Uint32Array(3)).join('-')
        const save = (text: string | undefined) => {
          const report: Report = { url: new URL(url, location.href).href, type, body: text ?? '' }
          if (text === undefined) report.unreadable = true
          write({ ...read(), [id]: report })
          return report
        }
        const now = textNow(body)
        if (now !== undefined) return track(hand(id, save(now)))
        // 先按读不到登记：没读完文档就没了时，下一份文档补交的就是这条
        save(undefined)
        reading.add(id)
        track(
          textLater(body)
            .catch(() => undefined)
            .then((text) => {
              const report = save(text)
              reading.delete(id)
              return hand(id, report)
            }),
        )
      }
      ;(
        window as Window & { __e2eStatsSettle?: (leftovers: boolean) => Promise<void> }
      ).__e2eStatsSettle = async (leftovers) => {
        if (leftovers) handLeftovers()
        while (inFlight.size) await Promise.all(inFlight)
      }

      const isReport = (url: string) => {
        try {
          const { hostname, pathname } = new URL(url, location.href)
          return statsHost.test(hostname) || rum.test(pathname)
        } catch {
          return false
        }
      }
      const kind = (value: unknown) => Object.prototype.toString.call(value).slice(8, -1)
      const isRequest = (value: unknown): value is Request => kind(value) === 'Request'
      const decode = (bytes: BufferSource) =>
        new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      // Blob 与 Request 的正文只能异步读，离页时来不及：创建时就记下文字内容
      const texts = new WeakMap<object, string>()
      /** 当场还原成文字；要异步读或还原不了的返回 undefined */
      const textNow = (body: unknown): string | undefined => {
        if (body == null) return ''
        if (typeof body === 'string') return body
        if (body instanceof FormData || kind(body) === 'FormData') {
          const fields = [...(body as FormData)].map(([name, value]) => {
            const text = textNow(value)
            const file = typeof value === 'string' ? '' : `${value.name}:`
            return text === undefined ? undefined : `${name}=${file}${text}`
          })
          return fields.includes(undefined) ? undefined : fields.join('\n')
        }
        if (kind(body) === 'ArrayBuffer' || ArrayBuffer.isView(body))
          try {
            return decode(body as BufferSource)
          } catch {
            return undefined
          }
        if (isRequest(body) && !body.body) return ''
        if (typeof body === 'object' && texts.has(body)) return texts.get(body)
        const text = String(body)
        return text.startsWith('[object ') ? undefined : text
      }
      const textLater = async (body: unknown) => {
        const known = ['Blob', 'File', 'FormData', 'ReadableStream', 'Request']
        if (!known.includes(kind(body))) return undefined
        const source = isRequest(body) ? body.clone() : new Response(body as BodyInit)
        return decode(await source.arrayBuffer())
      }
      const remember = (
        name: 'Blob' | 'File' | 'Request',
        textOf: (args: unknown[]) => unknown,
      ) => {
        const target = window as unknown as Record<string, new (...args: unknown[]) => object>
        target[name] = new Proxy(target[name] as new (...args: unknown[]) => object, {
          construct(original, args, newTarget) {
            const text = textOf(args)
            const made = Reflect.construct(original, args, newTarget)
            if (typeof text === 'string') texts.set(made, text)
            return made
          },
        })
      }
      const joined = ([parts = []]: unknown[]) => {
        if (!Array.isArray(parts)) return undefined
        const all = parts.map(textNow)
        return all.includes(undefined) ? undefined : all.join('')
      }
      remember('Blob', joined)
      remember('File', joined)
      remember('Request', ([input, init]) =>
        textNow((init as RequestInit | undefined)?.body ?? (isRequest(input) ? input : undefined)),
      )

      // 上一份文档离页时没交完的；框架与所在页面共用存储，只由页面补交，否则会抢先交出还在读的
      if (window === window.top) handLeftovers()

      const beacon = Navigator.prototype.sendBeacon
      Navigator.prototype.sendBeacon = function (url, data) {
        if (!isReport(String(url))) return beacon.call(this, url, data)
        record(String(url), 'ping', data)
        return true
      }
      const target = window as unknown as Record<string, unknown>
      for (const name of ['fetch', 'fetchLater']) {
        const original = target[name] as typeof fetch | undefined
        if (!original) continue
        target[name] = (input: RequestInfo | URL, init?: RequestInit) => {
          const url = isRequest(input) ? input.url : String(input)
          if (!isReport(url)) return original.call(window, input, init)
          record(url, 'fetch', init?.body ?? (isRequest(input) ? input : undefined))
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
        record(url, 'xhr', body)
        setTimeout(() => {
          for (const [name, value] of Object.entries({ readyState: 4, status: 204 }))
            Object.defineProperty(this, name, { configurable: true, value })
          for (const event of ['readystatechange', 'load', 'loadend'])
            this.dispatchEvent(new Event(event))
        })
      }
    },
    { hosts: extraHost ? `${STATS_HOSTS}|${extraHost}` : STATS_HOSTS, rumPath: RUM_PATH },
  )
  // 其余发往统计主机或同源上报路径的请求（图片、iframe 等）：记录并就地应答，由用例判为异常
  await context.route(
    ({ hostname, pathname }) =>
      new RegExp(`(?:^|\\.)(?:${STATS_HOSTS})$`).test(hostname) ||
      new RegExp(RUM_PATH).test(pathname),
    async (route) => {
      const request = route.request()
      if (request.method() === 'GET' && isScript(new URL(request.url()))) {
        const script = await downloadScript(request.url(), () => route.fetch({ maxRedirects: 0 }))
        // 页面已关闭时应答会报错，忽略
        return (script ? route.fulfill(script) : route.abort()).catch(() => {})
      }
      let body: string | undefined
      try {
        const bytes = request.postDataBuffer()
        if (bytes) body = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        else if (['GET', 'HEAD'].includes(request.method())) body = ''
      } catch {}
      accept({
        url: request.url(),
        type: request.resourceType(),
        body: body ?? '',
        ...(body === undefined && { unreadable: true }),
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
