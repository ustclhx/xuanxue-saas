import { expect, test } from '@playwright/test'
import { brandName } from '@xuanxue/config'
import templateConfig from '../../../template.config.ts'
import { localePrefix } from '../src/features/i18n/url-prefix.ts'
import { titleWithSite } from '../src/features/seo/metadata.ts'
import { fitsWithBrand } from '../src/features/seo/page-title.ts'
import { BLOG_PUBLISHED } from './blog-fixtures.ts'
import { message } from './fixtures.ts'

const { locales, defaultLocale } = templateConfig.i18n
// 首页为品牌标题（站名在前、不再追加站名）；内页为「页面标题 + 分隔符 + 站名」
// （openspec separate-landing-homepage design.md D3、D3a）
const homeTitles: Record<(typeof locales)[number], string> = {
  en: 'Numerology & Tarot Calculators, Free | Arcanumber',
  'zh-Hant': '干支日｜免費八字排盤、紫微斗數、八字合盤與塔羅占卜（免註冊）',
  'zh-Hans': '干支日｜免费八字排盘、紫微斗数与塔罗',
  ko: '간지데이 | 무료 만세력·사주궁합·타로 (토정비결·오늘의 운세)',
  es: 'Arcanumber: numerología y tarot gratis, paso a paso',
  ja: '干支日｜生年月日で占う無料の四柱推命・紫微斗数・タロット',
}
const titleSuffix = (locale: string) =>
  `${locale.startsWith('zh') || locale === 'ja' ? '｜' : ' | '}${brandName(templateConfig, locale)}`
const legalPaths = ['/privacy', '/terms', '/refund']
const publicPaths = ['/', '/pricing', ...legalPaths]
/**
 * 某语言的博客公开路由：列表页，以及 blog-fixtures.ts 清单里该语言的全部文章与标签页。
 * 没有已发布文章的语言只有空列表 /blog（#268：noindex, follow）；发布第一篇后按清单（对照用例会提示更新）自动带上文章
 */
const blogPaths = (locale: string): string[] => {
  if (!templateConfig.features.blog) return []
  const fixture = BLOG_PUBLISHED[locale]
  return [
    '/blog',
    ...(fixture?.posts ?? []).map((slug) => `/blog/${slug}`),
    ...(fixture?.tags ?? []).map((tag) => `/blog/tags/${tag}`),
  ]
}
if (templateConfig.features.docs)
  publicPaths.push('/docs', '/docs/getting-started', '/docs/content', '/docs/configuration')
if (templateConfig.features.waitlist) publicPaths.push('/waitlist')
if (templateConfig.features.newsletter) publicPaths.push('/newsletter')

for (const locale of locales) {
  test(`公开路由 head 与唯一 canonical（${locale}）`, async ({ page }) => {
    const titles = new Set<string>()
    const canonicals = new Set<string>()
    // 法律页只有英文；其他语言的同一路径显示英文并 noindex（marketing.spec 覆盖）
    // 博客路由按语言取自 blog-fixtures.ts；没有已发布文章的语言只有空列表 /blog，仍检查 200、标题与 canonical，
    // 但按 #268 为 noindex, follow（空状态与文章、标签 404 由 marketing.spec「博客列表」覆盖）
    const emptyBlog = !BLOG_PUBLISHED[locale]
    const paths = [
      ...publicPaths.filter((path) => locale === 'en' || !legalPaths.includes(path)),
      ...blogPaths(locale),
    ]
    for (const path of paths) {
      const prefix = locale === defaultLocale ? '' : localePrefix(locale)
      const response = await page.goto(`${prefix}${path === '/' ? '' : path}` || '/')
      expect(response?.status(), path).toBe(200)
      const title = await page.title()
      if (path === '/') expect(title, path).toBe(homeTitles[locale])
      // 标题加不加站名按显示宽度定：短标题必须带站名，带不下的长标题可以不带
      else if (!title.endsWith(titleSuffix(locale)))
        expect(fitsWithBrand(`${title}${titleSuffix(locale)}`), `${path}: ${title}`).toBe(false)
      // 站名最多出现一次；og:title 与 <title> 一致
      expect(title.split(brandName(templateConfig, locale)).length, path).toBeLessThanOrEqual(2)
      await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', title)
      expect(titles.has(title), path).toBe(false)
      titles.add(title)
      const canonical = await page.locator('link[rel="canonical"]').getAttribute('href')
      expect(canonical, path).toBeTruthy()
      expect(canonicals.has(canonical ?? ''), path).toBe(false)
      canonicals.add(canonical ?? '')
      expect(new URL(canonical ?? '').pathname).toBe(`${prefix}${path === '/' ? '' : path}` || '/')
      for (const name of ['description', 'twitter:card', 'twitter:image'])
        await expect(page.locator(`meta[name="${name}"]`)).toHaveAttribute('content', /\S/)
      await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
        'content',
        canonical ?? '',
      )
      await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
        'content',
        /^https?:\/\//,
      )
      await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveCount(1)
      await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(
        emptyBlog && path === '/blog' ? 1 : 0,
      )
    }
    // 导航后也必须更换 canonical；localhost 预览使用西方站导航：西方站语言（en、#262 发布的 es）的定价链接
    // 带本语言前缀，东方站语言回到西方站默认语言的无前缀地址。
    await page.goto(locale === defaultLocale ? '/' : localePrefix(locale))
    const westLocale = (templateConfig.sites.west.locales as readonly string[]).includes(locale)
    const pricingHref = `${westLocale && locale !== defaultLocale ? localePrefix(locale) : ''}/pricing`
    // 页头里有两个定价链接：桌面导航与手机导航面板，点可见的桌面导航
    await page.locator(`header nav a[href="${pricingHref}"]`).first().click()
    await expect(page).toHaveURL((url) => url.pathname === pricingHref)
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      'href',
      new RegExp(`^https?://[^/]+${pricingHref}$`),
    )
  })
}

// 标题「页面标题 + 分隔符 + 站名」超过显示宽度上限时不加站名（模板 0.17.0 #680），期望值与页面用同一个函数算出
test('主工具页与登录页的标题按宽度规则带站名（D3a）', async ({ page }) => {
  for (const [path, title] of [
    // 内容集合 frontmatter 的标题（apps/web/content/numerology/en/life-path-number.mdx）
    [
      '/life-path-number',
      titleWithSite('Life Path Number Calculator: Free, With Every Step Shown', 'en'),
    ],
    ['/zh-hant/八字排盤', titleWithSite(message('bazi_home_seo_title', 'zh-Hant'), 'zh-Hant')],
    ['/zh-hans/八字排盘', titleWithSite(message('bazi_home_seo_title', 'zh-Hans'), 'zh-Hans')],
    ['/ko/만세력', titleWithSite(message('bazi_home_seo_title', 'ko'), 'ko')],
    ['/zh-hant/紫微斗數排盤', titleWithSite(message('bazi_ziwei_seo_title', 'zh-Hant'), 'zh-Hant')],
  ] as const) {
    const response = await page.goto(path)
    expect(response?.status(), path).toBe(200)
    await expect(page, path).toHaveTitle(title)
    const canonical = await page.locator('link[rel="canonical"]').getAttribute('href')
    expect(decodeURI(new URL(canonical ?? '').pathname), path).toBe(path)
    // 主工具页输出 WebApplication、BreadcrumbList 与 FAQPage，其中的 url 与 canonical 相同
    if (!path.includes('紫微')) {
      const data = (await page.locator('script[type="application/ld+json"]').allTextContents()).map(
        (json) => JSON.parse(json),
      )
      expect(data.map((item) => item['@type']).sort(), path).toEqual([
        'BreadcrumbList',
        'FAQPage',
        'WebApplication',
      ])
      expect(data.find((item) => item['@type'] === 'WebApplication')?.url, path).toBe(canonical)
    }
  }
  // 另一语言的 slug 没有登记
  expect((await page.goto('/ko/八字排盤'))?.status()).toBe(404)
  expect((await page.goto('/zh-hant/만세력'))?.status()).toBe(404)
  for (const [path, title] of [
    ['/login', 'Sign in | Arcanumber'],
    ['/zh-hant/login', /｜干支日$/],
    ['/ko/login', / \| 간지데이$/],
  ] as const) {
    await page.goto(path)
    await expect(page, path).toHaveTitle(title)
  }
})

test('地图发布过滤、robots 与 构建期 PNG 输出', async ({ request }) => {
  const response = await request.get('/sitemap/en.xml')
  expect(response.status()).toBe(200)
  const xml = await response.text()
  // 保留的模板示例是草稿，即使开启博客也不能进入站点地图。
  for (const path of [
    '/app',
    '/admin',
    '/api',
    '/blog/welcome',
    '/blog/writing-posts',
    'draft-example',
    'scheduled-example',
  ])
    expect(xml).not.toContain(path)
  const rules = await (await request.get('/robots.txt')).text()
  // 默认 localhost 属于预览 Host，禁止全部抓取；已知 Host 的规则由 dual-site-seo 验证。
  expect(rules).toContain('Disallow: /')
  // 预览 Host 也不列任何站点地图（含模板 0.11.0 的插件站点地图）；已知 Host 的插件站点地图由单元测试覆盖
  expect(rules).not.toMatch(/^Sitemap:/m)
  // 含样例 OG 模板的登记页面（redesign-home-chart-visuals 8.1）：开发服务器经 runnerImport 加载图形组件；
  // 样例图随注册表挂到主工具页（separate-landing-homepage OQ8），首页沿用默认分享图。
  // 渲染器有并发上限（超出时返回 500「renderer is busy」）：逐个请求
  for (const path of [
    '/og/west/en/terms.png',
    '/og/west/en/privacy.png',
    '/og/west/en/index.png',
    '/og/east/en/index.png',
    '/og/east/zh-hant/index.png',
    '/og/west/en/life-path-number.png',
    `/og/east/zh-hant/${encodeURIComponent('八字排盤')}.png`,
  ]) {
    const image = await request.get(path)
    expect(image.status(), path).toBe(200)
    expect(image.headers()['content-type']).toBe('image/png')
    const data = await image.body()
    expect([...data.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(data.readUInt32BE(16)).toBe(1200)
    expect(data.readUInt32BE(20)).toBe(630)
  }
  expect((await request.get(`/og/west/${defaultLocale}/blog/draft-example.png`)).status()).toBe(404)
})

test('内容正文与内部数据路径对外 404，两站各自返回本站 404、不跳转、不含正文（openspec web-worker-slim 2.4，审查 #460 P2）', async ({
  request,
  baseURL,
}) => {
  // 正文写在 dist/client/_data（服务端经 ASSETS 读取）；公开请求先进 Worker，规范化后识别为内部路径，
  // 在语言与规范化跳转之前改写到本站 404。开头双斜杠在 vite dev 里被开发服务器先拦下（403），
  // 由构建后的 check:legacy-paths 覆盖（scripts/check-legacy-paths.mjs INTERNAL_PATHS）
  const paths = [
    '/_data/content/allTarots/en/cups-01.json',
    '/_data/readings-email/en.json',
    '/%5Fdata/content/allTarots/en/cups-01.json',
    '/%255Fdata/content/allTarots/en/cups-01.json',
    '/_DATA/readings-email/en.json',
    '/_data/',
    '/en/_data/readings-email/en.json',
    '/en//_data/readings-email/en.json',
    '/zh-hant/_data/readings-email/en.json',
  ]
  for (const site of ['east', 'west'] as const) {
    const url = new URL(baseURL ?? 'http://localhost:3000')
    url.hostname = `${site}.localhost`
    for (const path of paths)
      for (const [method, headers] of [
        ['GET', {}],
        ['HEAD', {}],
        ['GET', { range: 'bytes=0-20' }],
      ] as const) {
        const label = `${site} ${method} ${path} ${JSON.stringify(headers)}`
        const response = await request.fetch(`${url.origin}${path}`, {
          method,
          headers,
          maxRedirects: 0,
        })
        expect(response.status(), label).toBe(404)
        if (method === 'HEAD') continue
        const body = await response.text()
        expect(body, label).not.toContain('"html"')
        expect(body, label).not.toContain('"sections"')
        // 本站风格的 404：东方站不出现西方站的页面
        expect(body, label).toContain(`data-site="${site}"`)
      }
  }
})
