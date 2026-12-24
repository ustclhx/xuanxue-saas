#!/usr/bin/env node
// 本文件归项目所有。站外引用的旧地址与错误地址逐条请求检查（features/site/legacy-paths.ts）：
// 构建后启动 vite preview（或 --base-url 指定运行中的服务），按两站 previewHost 请求，不自动跟随跳转，
// 逐跳核对状态码与跳转目标（先核对目标是本站：协议、主机、端口）——有对应页的一次 301 后 200，没有对应页的直接 404，不出现「先跳再 404」。
// 清单来自增长官 2026-12-03 的 AI 落地与非 200 落地地址（两份按站点、路径去重），外加两条简繁改写后没有对应页的地址。
// 有跳转到本站页面的，另带查询参数再请求一次，核对查询串原样保留、仍是一次跳转。
// 另检查内部路径（INTERNAL_PATHS）：两站各种写法直接 404、不跳转、不含正文。
// 再检查静态目录里不存在的文件（MISSING_FILES）：直接 404 且 no-store，不带 _headers 的一年缓存；
// 文件存在、地址带转义的（ESCAPED_FILES）跳到规范地址。
// 用法（先 pnpm --filter @xuanxue/web build）：pnpm --filter @xuanxue/web check:legacy-paths [--base-url <地址>]
import http from 'node:http'
import { parseArgs } from 'node:util'
import { isMain } from '../../../scripts/lib/is-main.mjs'

const HOSTS = { east: 'east.localhost', west: 'west.localhost' }

/**
 * [站点, 路径, 逐跳预期]。逐跳写成「状态码 目标路径」，最后一跳只写状态码。
 * 既有行为也写明：东方站无前缀认证页是英文页面，直接 200；路由占位符 307 到编码后的地址再 404（爬虫从脚本里猜的，不修）；
 * 测试用分享地址 404。
 */
export const LEGACY_EXPECTATIONS = [
  ['east', '/', ['200']],
  ['east', '/bazi-calculator', ['200']],
  ['east', '/en', ['301 /', '200']],
  ['east', '/en.html', ['301 /', '200']],
  ['east', '/ja', ['200']],
  ['east', '/ja/タロット/意味/ten-of-swords', ['200']],
  ['east', '/ko', ['200']],
  ['east', '/ko/만세력', ['200']],
  ['east', '/ko/manseryeok', ['301 /ko/만세력', '200']],
  ['east', '/ko/blog/tags/announcement', ['404']],
  ['east', '/ko/blog/tags/guide', ['404']],
  ['east', '/ko/blog/welcome', ['404']],
  ['east', '/ko/blog/writing-posts', ['404']],
  ['east', '/login', ['200']],
  ['east', '/reset-password', ['200']],
  ['east', '/og/ko/blog/welcome.png', ['404']],
  ['east', '/og/zh-hans/blog.png', ['404']],
  ['east', '/og/zh-hans/blog/tags/announcement.png', ['404']],
  ['east', '/og/zh-hans/blog/welcome.png', ['404']],
  ['east', '/og/zh-hans/blog/writing-posts.png', ['404']],
  ['east', '/og/zh-hant/blog/writing-posts.png', ['404']],
  [
    'east',
    '/s/sample/PVUV-LEAK-TEST-SHARE-57NSHK',
    ['301 /zh-hant/s/sample/PVUV-LEAK-TEST-SHARE-57NSHK', '404'],
  ],
  ['east', '/zh-hans/blog/tags/guide', ['404']],
  ['east', '/zh-hans/blog/welcome', ['404']],
  ['east', '/zh-hans/blog/writing-posts', ['404']],
  ['east', '/zh-hans/命盤查詢', ['301 /zh-hans/命盘查询', '200']],
  ['east', '/zh-hans/紫微斗數排盤', ['301 /zh-hans/紫微斗数排盘', '200']],
  ['east', '/zh-hant/$slug', ['307 /zh-hant/%24slug', '404']],
  ['east', '/zh-hant/about', ['404']],
  ['east', '/zh-hant/blog/tags/announcement', ['404']],
  ['east', '/zh-hant/blog/tags/guide', ['404']],
  ['east', '/zh-hant/blog/welcome', ['404']],
  ['east', '/zh-hant/blog/writing-posts', ['404']],
  ['east', '/zh-hant/docs', ['404']],
  ['east', '/zh-hant/numerology-calculator', ['404']],
  ['east', '/zh-hant/tarot', ['301 /zh-hant/塔羅', '200']],
  ['east', '/zh-hant/x', ['404']],
  ['east', '/zh-hant/八字/大运', ['301 /zh-hant/八字/大運', '200']],
  ['east', '/zh-hant/八字/身强身弱', ['301 /zh-hant/八字/身強身弱', '200']],
  ['east', '/zh-hant/八字排盤', ['200']],
  ['east', '/zh-hant/塔罗', ['301 /zh-hant/塔羅', '200']],
  ['east', '/zh-hant/塔罗/是非', ['301 /zh-hant/塔羅/是非', '200']],
  // 简繁改写后没有对应页面：直接 404，不先跳一次
  ['east', '/zh-hant/塔罗/nonexistent', ['404']],
  ['east', '/zh-hant/塔罗/是非/typo', ['404']],
  ['west', '/(auth)/login', ['404']],
  ['west', '/blog/$slug', ['307 /blog/%24slug', '404']],
  ['west', '/blog/tags/$tag', ['307 /blog/tags/%24tag', '404']],
  ['west', '/blog/tags/announcement', ['404']],
  ['west', '/blog/tags/guide', ['404']],
  ['west', '/blog/welcome', ['404']],
  ['west', '/blog/writing-posts', ['404']],
  ['west', '/en.html', ['404']],
  ['west', '/life-path-number/$number', ['307 /life-path-number/%24number', '404']],
  ['west', '/s/sample/PVUV-LEAK-TEST-SHARE-DGL51B', ['404']],
  ['west', '/tarot/$spread', ['307 /tarot/%24spread', '404']],
  ['west', '/tarot/cards/$slug', ['307 /tarot/cards/%24slug', '404']],
  ['west', '/x', ['404']],
]

/**
 * 内部路径（`/_data` 内容正文、`/_site` 预渲染页面路由，features/site/internal-path.ts）：两站的各种写法
 * （大小写、单双层编码、结尾斜杠、开头与中间的双斜杠、语言前缀）在各种 Accept 与方法下（INTERNAL_REQUESTS）
 * 都直接 404，不跳转；要 HTML 的 GET 是本站风格的 404 页，其余（`/_site`、不接受 HTML、其他方法）为纯文本 404 + no-store，都不含正文 JSON。
 * 路径原样发送（不再编码）。
 */
export const INTERNAL_PATHS = [
  '/_data/content/allTarots/en/cups-01.json',
  '/_data/readings-email/en.json',
  '/_data/',
  '/_DATA/readings-email/en.json',
  '/%5Fdata/readings-email/en.json',
  '/%255Fdata/readings-email/en.json',
  '//_data/readings-email/en.json',
  '/en/_data/readings-email/en.json',
  '/en//_data/readings-email/en.json',
  '/ZH-HANT/_data/readings-email/en.json',
  '/ko/%5fdata/readings-email/en.json',
  '/_site/east/',
  '/%5Fsite/east',
  '/zh-hant/_site/east',
]

/** 请求组合：方法、请求头（accept 为 null 表示不带 Accept），以及是否应得到本站风格的 404 页 */
export const INTERNAL_REQUESTS = [
  ['GET', { accept: 'text/html' }, true],
  ['GET', { accept: '*/*' }, true],
  ['GET', { accept: null }, true],
  ['GET', { accept: 'application/json' }, false],
  ['GET', { accept: 'image/avif,image/webp' }, false],
  ['GET', { accept: 'text/html', range: 'bytes=0-20' }, true],
  // 媒体类型大小写等价，混写也要渲染 404 页而不是 406（审查 #460 第 3 轮）
  ...['TEXT/HTML', 'Text/Html', 'application/json, TEXT/HTML;q=0.5'].flatMap((accept) => [
    /** @type {const} */ (['GET', { accept }, true]),
    /** @type {const} */ (['HEAD', { accept }, false]),
  ]),
  ['HEAD', { accept: 'text/html' }, false],
  ['HEAD', { accept: 'application/json' }, false],
  ['POST', { accept: 'text/html', 'content-type': 'application/json' }, false],
  ['PUT', { accept: '*/*' }, false],
  ['DELETE', { accept: '*/*' }, false],
  // OPTIONS 不在这里查：vite preview 的 CORS 中间件在 Worker 之前把所有 OPTIONS 答成 204
]

/** 静态目录里不存在的文件，抽查实际响应（规则写法由 check-static-routing.ts 守住）：发版时短暂取不到的脚本也是这种 404，被浏览器记住就一直坏着（wrangler.jsonc 的 run_worker_first） */
export const MISSING_FILES = [
  '/assets/missing-00000000.js',
  '/assets/missing-00000000.css',
  '/fonts/share-card/missing.otf',
  '/geo/places/v0/missing.json',
  '/images/missing.webp',
  '/og/missing.png',
]

/** 地址带转义、文件存在：跳到规范地址，不能当成不存在的文件（src/server/cloudflare/assets.ts 的 staticFileResponse） */
export const ESCAPED_FILES = [
  ['/images/favicon%2Deast.svg', '/images/favicon-east.svg'],
  ['/tarot/cups%2D01-240.webp', '/tarot/cups-01-240.webp'],
]

export async function missingFileProblems(baseUrl, port) {
  const problems = []
  for (const site of /** @type {const} */ (['east', 'west'])) {
    for (const [path, target] of ESCAPED_FILES) {
      const { status, location } = await request(baseUrl, `${HOSTS[site]}:${port}`, path)
      if (status !== 307 || location !== target)
        problems.push(
          `${site} ${path}：文件存在，预期 307 → ${target}，实际 ${status} ${location ?? ''}；` +
            '看 staticFileResponse 是否先查了静态资源',
        )
    }
    for (const path of MISSING_FILES) {
      const { status, cacheControl } = await request(baseUrl, `${HOSTS[site]}:${port}`, path)
      if (status !== 404 || cacheControl !== 'no-store')
        problems.push(
          `${site} ${path}：预期 404 + no-store，实际 ${status} ${cacheControl ?? '无缓存头'}；` +
            '看 wrangler.jsonc 的 run_worker_first 与 static-files.ts 的 STATIC_FILES',
        )
    }
  }
  return problems
}

export async function internalPathProblems(baseUrl, port) {
  const problems = []
  for (const site of /** @type {const} */ (['east', 'west']))
    for (const path of INTERNAL_PATHS)
      for (const [method, headers, page] of INTERNAL_REQUESTS) {
        // 开头双斜杠：vite preview 的 Node 层把 `//_data/…` 当成协议相对地址，Worker 收到的 Host 变成 `_data`、
        // 路径也不再是内部路径，只有要 HTML 的请求还能核对「直接 404」；线上 Worker 收到的地址保留原 Host
        // （wrangler tail 核对过），其余组合与站点风格由单元测试（site.test.ts siteGateDecision）覆盖。
        // 大小写混写的 Accept 在这里成了普通页面请求（框架照常 406），只在内部路径上统一成 text/html，同样跳过
        const hostLost = path.startsWith('//')
        if (hostLost && (!page || /[A-Z]/.test(headers.accept ?? ''))) continue
        const label = `${site} ${method} ${JSON.stringify(headers)} ${path}`
        const { status, location, body, cacheControl } = await request(
          baseUrl,
          `${HOSTS[site]}:${port}`,
          path,
          { method, headers },
        )
        if (status !== 404 || location) {
          problems.push(`${label}：预期直接 404，实际 ${status}${location ? ` → ${location}` : ''}`)
          continue
        }
        if (body.includes('"sections"') || body.includes('"html"'))
          problems.push(`${label}：404 响应里有正文 JSON`)
        if (method === 'HEAD') continue
        const internalPage = /_site/i.test(decodeURIComponent(decodeURIComponent(path)))
        if (page && !internalPage) {
          if (!hostLost && !body.includes(`data-site="${site}"`))
            problems.push(`${label}：不是本站风格的 404 页`)
        } else if (body !== 'Not Found' || cacheControl !== 'no-store')
          problems.push(`${label}：预期纯文本 404 + no-store，实际 ${cacheControl ?? '无缓存头'}`)
      }
  return problems
}

function request(baseUrl, host, path, { method = 'GET', headers = {} } = {}) {
  const base = new URL(baseUrl)
  return new Promise((done, fail) => {
    const req = http.request(
      {
        hostname: base.hostname,
        port: base.port,
        path,
        method,
        headers: Object.fromEntries(
          Object.entries({ host, accept: 'text/html', ...headers }).filter(([, v]) => v !== null),
        ),
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () =>
          done({
            status: res.statusCode ?? 0,
            location: res.headers.location ?? null,
            cacheControl: res.headers['cache-control'],
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    req.on('error', fail)
    req.end()
  })
}

/** 逐跳请求（最多 4 跳），返回「状态码 目标路径（解码）+查询」列表，最后一跳只有状态码 */
export async function hops(baseUrl, host, path) {
  const result = []
  let current = encodeURI(path)
  for (let i = 0; i < 4; i++) {
    const { status, location } = await request(baseUrl, host, current)
    if (status < 300 || status >= 400 || !location) {
      result.push(String(status))
      return result
    }
    const own = new URL(`http://${host}`)
    const next = new URL(location, own)
    // 先核对目标站点：协议与主机（含端口）都要是本站。不用 origin 比较——blob:http://本站/… 这类地址的
    // origin 也等于本站。跳到别的站时路径再对也算错，不再按本站继续请求
    if (next.protocol !== own.protocol || next.host !== own.host) {
      result.push(`${status} 外站 ${next.href}`)
      return result
    }
    result.push(`${status} ${decodeURI(next.pathname)}${next.search}`)
    current = `${next.pathname}${next.search}`
  }
  result.push('跳转超过 4 次')
  return result
}

export async function legacyPathProblems(baseUrl, port) {
  const problems = []
  for (const [site, path, expected] of LEGACY_EXPECTATIONS) {
    const host = `${HOSTS[site]}:${port}`
    const actual = await hops(baseUrl, host, path)
    if (actual.join(' → ') !== expected.join(' → '))
      problems.push(`${site} ${path}：预期 ${expected.join(' → ')}，实际 ${actual.join(' → ')}`)
    // 跳到本站页面的旧地址：查询参数（含重复参数）原样保留，仍是一次跳转后 200
    if (expected.length === 2 && expected[0].startsWith('301 ') && expected[1] === '200') {
      const query = '?utm_source=chatgpt.com&a=1&a=2'
      const withQuery = await hops(baseUrl, host, `${path}${query}`)
      const want = [`${expected[0]}${query}`, '200']
      if (withQuery.join(' → ') !== want.join(' → '))
        problems.push(
          `${site} ${path}${query}：预期 ${want.join(' → ')}，实际 ${withQuery.join(' → ')}`,
        )
    }
  }
  return problems
}

async function main() {
  const { values } = parseArgs({ options: { 'base-url': { type: 'string' } } })
  const { startPreview } = await import('./check-links.mjs')
  const preview = values['base-url'] ? null : await startPreview()
  const baseUrl = values['base-url'] ?? preview.baseUrl
  try {
    const port = new URL(baseUrl).port
    const problems = await legacyPathProblems(baseUrl, port)
    if (problems.length) {
      console.error(
        `旧地址检查失败（apps/web/src/features/site/legacy-paths.ts）：\n${problems.map((p) => `  - ${p}`).join('\n')}`,
      )
      process.exitCode = 1
    } else console.log(`旧地址检查通过：${LEGACY_EXPECTATIONS.length} 个地址逐跳符合预期`)
    const internal = await internalPathProblems(baseUrl, port)
    if (internal.length) {
      console.error(
        `内部路径检查失败（apps/web/src/features/site/internal-path.ts、gate.ts siteGateDecision）：\n${internal.map((p) => `  - ${p}`).join('\n')}`,
      )
      process.exitCode = 1
    } else
      console.log(
        `内部路径检查通过：${INTERNAL_PATHS.length} 个写法 × 两站 × ${INTERNAL_REQUESTS.length} 种请求直接 404`,
      )
    const missing = await missingFileProblems(baseUrl, port)
    if (missing.length) {
      console.error(`缺失静态文件检查失败：\n${missing.map((p) => `  - ${p}`).join('\n')}`)
      process.exitCode = 1
    } else
      console.log(
        `静态文件检查通过：不存在的 ${MISSING_FILES.length} 个地址 × 两站都是不缓存的 404，带转义的 ${ESCAPED_FILES.length} 个地址跳到规范地址`,
      )
  } finally {
    preview?.stop()
  }
}

if (isMain(import.meta.url)) await main()
