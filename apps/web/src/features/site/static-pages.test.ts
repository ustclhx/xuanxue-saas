import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  isInternalSitePath,
  prerenderRequest,
  siteFaviconResponse,
  staticPageResponse,
} from './static-pages.ts'

describe('双站静态 HTML 分流', () => {
  it('内部 /_site 路径按解码后判断，非法编码按内部路径处理（404 而非 500）', () => {
    for (const path of ['/_site', '/_site/east', '/%5fsite/east', '/%5Fsite/east', '/%E0%A4%A'])
      expect(isInternalSitePath(path), path).toBe(true)
    for (const path of ['/', '/zh-hant/_site/east', '/_sites', '/site/east'])
      expect(isInternalSitePath(path), path).toBe(false)
  })

  it('内部 /_site 路径只在 isInternalSitePath 判断，其他源码不自己写正则', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (file) =>
        /\.(ts|tsx)$/.test(file) &&
        !/\.test\.tsx?$/.test(file) &&
        !file.endsWith('features/site/static-pages.ts') &&
        readFileSync(join(root, file), 'utf8').includes('\\/_site'),
    )
    // 改用 features/site/static-pages.ts 的 isInternalSitePath（按解码后的路径判断）
    expect(offenders).toEqual([])
  })

  it('只有构建期令牌能将语言页面映射到所属站点请求', () => {
    const request = new Request('http://localhost/ko/blog', {
      headers: { 'x-site-prerender': 'local-build' },
    })
    expect(prerenderRequest(request)).toBeNull()
    expect(prerenderRequest(request, 'other')).toBeNull()
    expect(prerenderRequest(request, 'local-build')?.url).toBe('http://ganjiday.com/ko/blog')
    // 东方站英文入口页的语言归西方站，页面按东方站预渲染（D5）
    const english = new Request('http://localhost/en', {
      headers: { 'x-site-prerender': 'local-build' },
    })
    // 东方站英文首页以 `/` 渲染并输出到 en.html（使用者 2026-11-20：对外地址为 `/`）
    expect(prerenderRequest(english, 'local-build')?.url).toBe('http://ganjiday.com/')
  })

  it('两站根路径取各自的 index.html，内部资源地址不出现在响应 URL', async () => {
    const fetchAsset = vi.fn(async (_request: Request) => new Response('<h1>entry</h1>'))
    await staticPageResponse(new Request('https://arcanumber.com/'), fetchAsset)
    expect(fetchAsset.mock.calls[0]?.[0].url).toBe('https://arcanumber.com/index.html')
    await staticPageResponse(new Request('https://ganjiday.com/ko/?r=shared'), fetchAsset)
    expect(fetchAsset.mock.calls[1]?.[0].url).toBe('https://ganjiday.com/ko.html')
    // 东方站 `/` 是英文首页（使用者 2026-11-20），读取预渲染的 en.html
    await staticPageResponse(new Request('https://ganjiday.com/'), fetchAsset)
    expect(fetchAsset.mock.calls[2]?.[0].url).toBe('https://ganjiday.com/en.html')
  })

  it('预览 Host、私有路径与缺失产物继续 SSR，分享查询带 noindex', async () => {
    const fetchAsset = vi.fn(async () => new Response('html'))
    expect(
      await staticPageResponse(new Request('https://preview.workers.dev/ko/'), fetchAsset),
    ).toBeNull()
    expect(
      await staticPageResponse(new Request('https://arcanumber.com/app'), fetchAsset),
    ).toBeNull()
    expect(fetchAsset).not.toHaveBeenCalled()
    expect(
      await staticPageResponse(
        new Request('https://arcanumber.com/blog/missing'),
        async () => new Response(null, { status: 404 }),
      ),
    ).toBeNull()
    const shared = await staticPageResponse(
      new Request('https://arcanumber.com/?r=shared'),
      fetchAsset,
    )
    expect(shared?.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  })

  it('只有按参数渲染的页面走 SSR，其他页面去掉无意义参数后仍读预渲染 HTML', async () => {
    // 回归（审查第 1、2 轮）：预渲染 HTML 按无参数生成，带 date/gwae/year 直接返回会与客户端首次匹配不一致而
    // 水合失败（React #418）；但只有月相月份页的 ?year= 与 토정비결分享页真正按参数渲染，其他页面不能因同名参数
    // 丢掉静态响应（环境校验失败时会变成 500）
    const fetchAsset = vi.fn(async (_request: Request) => new Response('html'))
    const tojeong = `/ko/${encodeURIComponent('토정비결')}`
    expect(
      await staticPageResponse(
        new Request(`https://ganjiday.com${tojeong}?gwae=463&year=2027`),
        fetchAsset,
      ),
    ).toBeNull()
    expect(
      await staticPageResponse(
        new Request('https://arcanumber.com/moon-calendar/january?year=2027'),
        fetchAsset,
      ),
    ).toBeNull()
    expect(fetchAsset).not.toHaveBeenCalled()
    for (const [url, location] of [
      [
        'https://arcanumber.com/numerology?year=2027&utm_source=x',
        'https://arcanumber.com/numerology?utm_source=x',
      ],
      ['https://arcanumber.com/faq?year=2027', 'https://arcanumber.com/faq'],
      [`https://ganjiday.com${tojeong}?date=2027-01-01`, `https://ganjiday.com${tojeong}`],
    ] as const) {
      const response = await staticPageResponse(new Request(url), fetchAsset)
      expect(response?.status, url).toBe(301)
      expect(response?.headers.get('location'), url).toBe(location)
    }
    expect(fetchAsset).not.toHaveBeenCalled()
    const utm = await staticPageResponse(
      new Request(`https://ganjiday.com/ko/${encodeURIComponent('띠')}?utm_source=x&fbclid=y`),
      fetchAsset,
    )
    expect(utm?.status).toBe(200)
    expect(fetchAsset.mock.calls[0]?.[0].url).toBe(
      `https://ganjiday.com/ko/${encodeURIComponent('띠')}.html`,
    )
  })

  it('环境校验失败时按参数渲染的页面仍返回预渲染 HTML，토정비결分享页带 noindex, follow', async () => {
    const fetchAsset = vi.fn(async (_request: Request) => new Response('html'))
    const shared = await staticPageResponse(
      new Request(`https://ganjiday.com/ko/${encodeURIComponent('토정비결')}?gwae=463&year=2027`),
      fetchAsset,
      false,
    )
    expect(shared?.status).toBe(200)
    expect(shared?.headers.get('x-robots-tag')).toBe('noindex, follow')
    const moon = await staticPageResponse(
      new Request('https://arcanumber.com/moon-calendar/january?year=2027'),
      fetchAsset,
      false,
    )
    expect(moon?.status).toBe(200)
  })

  it('/favicon.ico 按 Host 直接返回本站图标，不重定向', async () => {
    const fetchAsset = vi.fn(async (_request: Request) => new Response('ico'))
    const east = await siteFaviconResponse(
      new Request('https://ganjiday.com/favicon.ico'),
      fetchAsset,
    )
    expect(east?.status).toBe(200)
    expect(fetchAsset.mock.calls[0]?.[0].url).toBe('https://ganjiday.com/images/favicon-east.ico')
    await siteFaviconResponse(new Request('https://preview.workers.dev/favicon.ico'), fetchAsset)
    expect(fetchAsset.mock.calls[1]?.[0].url).toBe(
      'https://preview.workers.dev/images/favicon-west.ico',
    )
    expect(await siteFaviconResponse(new Request('https://ganjiday.com/'), fetchAsset)).toBeNull()
  })
})
