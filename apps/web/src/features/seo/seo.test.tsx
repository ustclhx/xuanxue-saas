import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { EAST_ENGLISH_STATIC_PATHS } from '../east-en/paths.ts'
import { isLocaleReleased } from '../i18n/rollout.ts'
import { localePrefix } from '../i18n/url-prefix.ts'
import { defaultShareCardLayout } from '../share-cards/layout.tsx'
import {
  defaultShareCardSite,
  resolveRequestShareCardSite,
  resolveShareCardSite,
} from '../share-cards/site.ts'
import { resolveShareCardTheme } from '../share-cards/theme.ts'
import { siteOfLocale } from '../site/site.ts'
import { AI_CRAWLERS, llmsTxt, robots, sitemap, sitemapIndex } from './crawlers.ts'
import { homeTagline } from './home-copy.ts'
import {
  alternateLinks,
  fallbackSourceLocale,
  localizedPath,
  pageBrand,
  pageHead,
  privateMeta,
  sameSiteLocales,
  staticPage,
} from './metadata.ts'
import { localeOrigin, seoSiteOrigin } from './origins.ts'
import { publicPages } from './pages.ts'
import {
  articleData,
  faqData,
  organizationData,
  pricingData,
  websiteData,
} from './structured-data.ts'

const origin = 'https://seo.example'
const content = {
  posts: [
    {
      slug: 'published',
      locale: 'en',
      title: 'Published article',
      summary: 'A published summary',
      date: '2026-01-01',
      tags: ['guide'],
      draft: false,
    },
    {
      slug: 'published',
      locale: 'zh-Hant',
      title: '已發布文章',
      summary: '已發布摘要',
      date: '2026-01-01',
      tags: ['guide'],
      draft: false,
    },
    {
      slug: 'draft',
      locale: 'en',
      title: 'Draft',
      summary: 'Draft',
      date: '2026-01-01',
      tags: ['secret'],
      draft: true,
    },
    {
      slug: 'future',
      locale: 'en',
      title: 'Future',
      summary: 'Future',
      date: '2099-01-01',
      tags: ['future'],
      draft: false,
    },
  ],
  legal: [
    { slug: 'terms', locale: 'en', title: 'Terms', description: 'Terms of service' },
    { slug: 'terms', locale: 'zh-Hant', title: '服務條款', description: '服務使用條款' },
  ],
  docs: [
    { slug: 'guide', locale: 'en', title: 'Getting started', description: 'Setup guide' },
    { slug: 'guide', locale: 'zh-Hant', title: '入門指南', description: '設定說明' },
  ],
}
const config = {
  ...templateConfig,
  marketing: { ...templateConfig.marketing, enabled: true },
  features: {
    ...templateConfig.features,
    blog: true,
    docs: true,
    newsletter: true,
    waitlist: true,
  },
}
const pages = publicPages(content, new Date('2026-10-01'), config)
const locales = config.i18n.enabled ? config.i18n.locales : [config.i18n.defaultLocale]
const locale = locales.includes('en') ? 'en' : config.i18n.defaultLocale

describe('公开页面 SEO（4.1–4.3）', () => {
  it('每种语言的所有公开页面具有唯一标题、描述、canonical 和分享元数据', () => {
    const canonicals = new Set<string>()
    for (const locale of locales) {
      const titles = new Set<string>()
      for (const page of pages.filter((page) => page.locale === locale)) {
        const head = pageHead(page, origin)
        const title = head.meta.find((meta) => 'title' in meta)?.title
        const canonical = head.links.find((link) => link.rel === 'canonical')?.href
        expect(title).toBeTruthy()
        expect(titles.has(title ?? '')).toBe(false)
        expect(canonicals.has(canonical ?? '')).toBe(false)
        titles.add(title ?? '')
        canonicals.add(canonical ?? '')
        // 中文 / 韩文路径按 URL 规范百分号编码
        expect(canonical).toBe(
          new URL(`${localeOrigin(locale, page.site)}${localizedPath(page.path, locale)}`).href,
        )
        for (const key of [
          'description',
          'twitter:card',
          'twitter:title',
          'twitter:description',
          'twitter:image',
        ]) {
          expect(
            head.meta.find((meta) => 'name' in meta && meta.name === key)?.content,
          ).toBeTruthy()
        }
        for (const key of ['og:title', 'og:description', 'og:url', 'og:image']) {
          expect(
            head.meta.find((meta) => 'property' in meta && meta.property === key)?.content,
          ).toBeTruthy()
        }
        // 注册在 TOOL_ROUTES 的工具页只与工具各语言版本互指，见 features/tools/bazi/bazi.test.tsx
        // 两站分开经营（D5）：只与同站语言互指，x-default 为同一页面的站点默认语言版本
        // （西方站英语、东方站繁中），不是会跳转的东方站根路径
        // 东方站根路径英文（5b）自己的页面（site: 'east'）的 hreflang 见 east-en 的测试
        if (!page.alternates && !page.site) {
          const site = siteOfLocale(locale, config) ?? 'west'
          // hreflang 只列已发布语言，未发布语言（ja）的页面另列自身（rollout.ts）
          const siteLocales = locales.filter(
            (other) =>
              siteOfLocale(other, config) === site &&
              (other === locale || isLocaleReleased(other, config, site)),
          )
          // 东方站各语言首页另与东方站英文首页 `/` 互指；东方站根路径英文发布后（2026-11-21），
          // 共用地址的静态页与法律页（EAST_ENGLISH_STATIC_PATHS）也与东方站英文版本互指
          const eastEnglish =
            site === 'east' &&
            (page.path === '/' ||
              (isLocaleReleased('en', config, 'east') &&
                EAST_ENGLISH_STATIC_PATHS.some((path) => path === page.path)))
          expect(head.links.filter((link) => link.rel === 'alternate')).toHaveLength(
            siteLocales.length + 1 + (eastEnglish ? 1 : 0),
          )
          expect(head.links).toContainEqual({
            rel: 'alternate',
            hrefLang: 'x-default',
            // 东方站有英文版本时 x-default 为东方站英文页（首页为 `/`），否则为繁中同页（使用者 2026-11-20）
            href: new URL(
              site === 'west'
                ? `${seoSiteOrigin('west')}${localizedPath(page.path, 'en')}`
                : eastEnglish
                  ? `${seoSiteOrigin('east')}${page.path}`
                  : `${seoSiteOrigin('east')}${localizedPath(page.path, 'zh-Hant')}`,
            ).href,
          })
        }
      }
    }
  })

  it('私有路径禁止索引，公开页面保持可索引', () => {
    for (const path of ['/app', '/app/me/chat', '/account', '/admin', '/api/health']) {
      expect(privateMeta(path)).toContainEqual({ name: 'robots', content: 'noindex, nofollow' })
    }
    for (const path of ['/', '/pricing', '/blog/published', '/terms', '/docs/guide'])
      expect(privateMeta(path)).toEqual([])
  })

  it('答案页按开关进入公开页面清单，草稿不进入；FAQ 输出 FAQPage', () => {
    const guide = {
      slug: 'is-it-free',
      locale: templateConfig.i18n.defaultLocale,
      title: 'Free?',
      answer_summary: 'Yes.',
      draft: false,
    }
    const on = publicPages(
      { ...content, guides: [guide, { ...guide, slug: 'hidden', draft: true }] },
      new Date('2026-10-01'),
      { ...config, features: { ...config.features, guides: true } },
    )
    expect(on.map((page) => page.path)).toContain('/guides/is-it-free')
    expect(on.map((page) => page.path)).not.toContain('/guides/hidden')
    const off = publicPages({ ...content, guides: [guide] }, new Date('2026-10-01'), {
      ...config,
      features: { ...config.features, guides: false },
    })
    expect(off.map((page) => page.path).filter((path) => path.startsWith('/guides'))).toEqual([])
    expect(faqData([{ q: 'Q', a: 'A' }])).toEqual({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        { '@type': 'Question', name: 'Q', acceptedAnswer: { '@type': 'Answer', text: 'A' } },
      ],
    })
  })

  it('lastmod 只取内容 frontmatter 的真实更新日期，没有内容文件的页面不输出', () => {
    const defaultLocale = templateConfig.i18n.defaultLocale
    const listed = publicPages(
      {
        posts: [
          // 没写 updatedAt：发布后未改，取发布日期
          { ...content.posts[0], locale: defaultLocale, tags: ['t'] } as (typeof content.posts)[0],
          {
            ...content.posts[0],
            slug: 'edited',
            locale: defaultLocale,
            updatedAt: '2026-03-04',
          } as (typeof content.posts)[0],
        ],
        legal: [
          {
            slug: 'terms',
            locale: defaultLocale,
            title: 'Terms',
            description: 'Terms of service',
            updatedAt: '2026-02-02',
          },
        ],
        docs: [
          { slug: 'guide', locale: defaultLocale, title: 'Guide', description: 'Setup' },
          {
            slug: 'dated',
            locale: defaultLocale,
            title: 'Dated',
            description: 'Setup',
            updatedAt: '2026-05-06',
          },
        ],
        guides: [
          {
            slug: 'answer',
            locale: defaultLocale,
            title: 'Answer',
            answer_summary: 'Yes.',
            draft: false,
            updatedAt: '2026-07-08',
          },
        ],
      },
      new Date('2026-10-01'),
      { ...config, features: { ...config.features, guides: true } },
    ).filter((page) => page.locale === defaultLocale)
    const lastmod = Object.fromEntries(listed.map((page) => [page.path, page.lastmod]))
    expect(lastmod).toMatchObject({
      '/blog/published': '2026-01-01',
      '/blog/edited': '2026-03-04',
      // 项目（xuanxue）：法律页地址为 /<slug>
      '/terms': '2026-02-02',
      '/docs/dated': '2026-05-06',
      '/guides/answer': '2026-07-08',
    })
    // 文档没写 updatedAt、静态页、列表页与标签页：不输出，也不拿构建时间顶替
    for (const path of ['/docs/guide', '/', '/blog', '/blog/tags/t', '/docs', '/guides'])
      expect(lastmod[path], path).toBeUndefined()
    const xml = sitemap(listed, origin)
    const entry = (path: string) =>
      // 项目（xuanxue）：地址按语言所属站点的域名输出，只按路径匹配
      xml.match(new RegExp(`<url><loc>https?://[^/<]+${path}</loc>(.*?)</url>`))?.[1] ?? ''
    expect(entry('/blog/edited')).toMatch(/^<lastmod>2026-03-04<\/lastmod>/)
    expect(entry('/docs/guide')).not.toContain('<lastmod>')
    expect(entry('/blog')).not.toContain('<lastmod>')
  })

  it('地图包含已发布文章的全部语言，排除草稿、未来文章与关闭的功能', () => {
    const xml = sitemap(pages, origin)
    for (const locale of locales) {
      const prefix =
        !config.i18n.enabled || locale === config.i18n.defaultLocale ? '' : localePrefix(locale)
      // 只有自己有已发布文章的语言收录博客（en 与 zh-Hant）；其他语言不显示博客入口，也不进地图
      const own = ['en', 'zh-Hant'].includes(locale)
      expect(xml.includes(`<loc>${localeOrigin(locale)}${prefix}/blog/published</loc>`)).toBe(own)
      expect(xml.includes(`<loc>${localeOrigin(locale)}${prefix}/blog</loc>`)).toBe(own)
    }
    for (const path of [
      '/app',
      '/admin',
      '/account',
      '/api',
      '/blog/draft',
      '/blog/future',
      '/blog/tags/secret',
    ])
      expect(xml).not.toContain(path)
    const disabled = publicPages(content, new Date('2026-10-01'), {
      ...config,
      features: {
        ...templateConfig.features,
        docs: false,
        blog: false,
        newsletter: false,
        waitlist: false,
      },
    })
    for (const prefix of ['/docs', '/blog', '/newsletter', '/waitlist'])
      expect(sitemap(disabled, origin)).not.toContain(prefix)
    expect(robots(origin)).toContain(`Sitemap: ${origin}/sitemap.xml`)
    for (const path of ['/app', '/admin', '/api'])
      expect(robots(origin)).toContain(`Disallow: ${path}`)
  })

  it('robots 逐行列出主站点地图和传入的插件站点地图，重复地址只出现一次（模板 0.11.0）', () => {
    const sitemapRules = (paths?: readonly string[]) =>
      robots(origin, true, paths)
        .split('\n')
        .filter((line) => line.startsWith('Sitemap:'))
    expect(sitemapRules()).toEqual([`Sitemap: ${origin}/sitemap.xml`])
    expect(
      sitemapRules(['/sitemap-gallery.xml', '/sitemap-extra.xml', '/sitemap-gallery.xml']),
    ).toEqual([
      `Sitemap: ${origin}/sitemap.xml`,
      `Sitemap: ${origin}/sitemap-gallery.xml`,
      `Sitemap: ${origin}/sitemap-extra.xml`,
    ])
    // 未知 Host 全站禁止，也不列插件站点地图
    expect(robots(origin, false, ['/sitemap-gallery.xml'])).not.toContain('Sitemap:')
  })

  it('分享页与分享卡片：robots 放行，站点地图不收录（模板 0.4.0）', () => {
    const text = robots(origin)
    expect(text).toContain('Allow: /share-card/')
    expect(text).toContain('Allow: /s/')
    expect(text).toContain('Allow: /zh-hant/s/')
    expect(text).not.toMatch(/Disallow: \/(?:s|share-card)\//)
    const shared = [
      ...pages,
      { path: '/s/sample/abc', title: 'Shared', description: 'Shared', locale },
      { path: '/share-card/sample/abc.png', title: 'Card', description: 'Card', locale },
    ]
    const output = sitemap(shared, origin)
    expect(output).not.toContain('/s/sample')
    expect(output).not.toContain('/share-card/')
    expect(pages.some((page) => page.path.startsWith('/s/'))).toBe(false)
  })

  it('三类页面 JSON-LD 为合法 JSON 且具备类型所需字段，价格来自套餐目录', () => {
    const home = pages.find((page) => page.path === '/' && page.locale === locale)
    if (!home) throw new Error('Missing homepage')
    const article = pages.find((page) => page.path === '/blog/published' && page.locale === locale)
    if (!article) throw new Error('Missing article')
    const catalog = {
      plans: [
        {
          id: 'plan-1',
          key: 'pro',
          name: 'Pro',
          credits: 500,
          type: 'subscription' as const,
          creditExpiryDays: null,
          features: {
            models: [],
            maxConcurrentTasks: 1,
            maxSeats: 1,
            storageGb: 1,
            publicApi: false,
            priorityQueue: false,
            watermark: false,
          },
        },
      ],
      prices: [
        {
          id: 'price-1',
          planId: 'plan-1',
          provider: 'stripe' as const,
          interval: 'month' as const,
          amount: 2345,
          currency: 'usd',
          active: true,
          available: true,
        },
      ],
      providers: [],
    }
    const products = pricingData(catalog, origin, locale, 'west')
    const data = [
      organizationData(origin, 'Arcanumber'),
      websiteData(origin, 'Arcanumber'),
      articleData(article, origin),
      ...products,
    ]
    const head = pageHead(home, origin, data)
    const fields: Record<string, string[]> = {
      Organization: ['name', 'url'],
      WebSite: ['name', 'url'],
      BlogPosting: ['headline', 'datePublished', 'author', 'image', 'mainEntityOfPage'],
      Product: ['name', 'image', 'offers'],
    }
    for (const script of head.scripts) {
      const schema = JSON.parse(script.children)
      expect(schema['@context']).toBe('https://schema.org')
      expect(fields[schema['@type']]).toBeDefined()
      for (const field of fields[schema['@type']] ?? []) expect(schema[field], field).toBeTruthy()
    }
    expect(products[0]?.offers[0]).toMatchObject({
      '@type': 'Offer',
      price: '23.45',
      priceCurrency: 'USD',
      url: `${origin}${localizedPath('/pricing', locale)}`,
    })
    expect(articleData(article, origin).author.name).toBe(templateConfig.app.name)
    expect(
      pageHead(home, origin, [{ text: '</script><script>' }]).scripts[0]?.children,
    ).not.toContain('</script>')
  })
})

it('关闭营销时没有公开页面，单语言只生成默认语言页面', () => {
  expect(
    publicPages(content, new Date('2026-10-01'), {
      ...config,
      marketing: { ...config.marketing, enabled: false },
    }),
  ).toEqual([])
  const single = publicPages(content, new Date('2026-10-01'), {
    ...config,
    i18n: { ...config.i18n, enabled: false, defaultLocale: 'zh-Hant' },
  })
  expect(new Set(single.map((page) => page.locale))).toEqual(new Set(['zh-Hant']))
  // 繁中首页是品牌落地页，八字排盤工具在关键词 URL（TOOL_ROUTES，separate-landing-homepage D1）
  expect(single.find((page) => page.path === '/')).toMatchObject({
    locale: 'zh-Hant',
    title: '干支日｜免費八字排盤、紫微斗數、八字合盤與塔羅占卜（免註冊）',
  })
  expect(single.find((page) => page.path === '/八字排盤')).toMatchObject({
    locale: 'zh-Hant',
    title: '八字排盤',
  })
  expect(single.find((page) => page.path === '/blog/published')?.title).toBe('已發布文章')
  if (!templateConfig.i18n.enabled) {
    for (const locale of ['en', 'zh-Hant', 'fr']) {
      expect(localizedPath('/pricing/', locale)).toBe('/pricing')
      expect(localizedPath('/', locale)).toBe('/')
    }
  }
})

// 构建期默认分享图与 scripts/og-images.ts 相同：按 app.url 的域名与页面 locale / pathname 解析站点
function buildCard(title: string, page: { locale: string; path?: string }) {
  const { site, themeOverride } = resolveShareCardSite({
    host: defaultShareCardSite().host,
    locale: page.locale,
    pathname: page.path,
  })
  return {
    site,
    markup: renderToStaticMarkup(
      defaultShareCardLayout(title, resolveShareCardTheme('light', themeOverride), site),
    ),
  }
}

describe('分享图与缓存（4.4）', () => {
  it('无封面页面的卡片包含站点名称和页面标题', () => {
    const page = pages.find((page) => page.path === '/terms' && page.locale === locale)
    if (!page) throw new Error('Missing legal page')
    const { markup } = buildCard(page.title, page)
    expect(markup).toContain(pageBrand(page))
    expect(markup).toContain('arcanumber.com')
    expect(markup).toContain(page.title)
    expect(markup).not.toContain('AI workspace')
    // 副标题与品牌名并排，用不含品牌名的标语（首页标题已是品牌在前）
    expect(markup).toContain(`Arcanumber · ${homeTagline('en')}`)
    expect(markup).not.toContain('Arcanumber · Arcanumber')
  })

  it('东方站各语言与英文入口页的卡片使用东方站品牌、规范域名与配色', () => {
    const { site, markup } = buildCard('八字排盤', { locale: 'zh-Hant', path: '/' })
    expect(site).toMatchObject({ brand: { name: '干支日' }, host: 'ganjiday.com' })
    expect(markup).toContain('ganjiday.com')
    expect(markup).not.toContain('arcanumber.com')
    expect(markup).toContain('#ffffff')
    expect(markup).toContain(`干支日 · ${homeTagline('zh-Hant')}`)
    expect(buildCard('사주', { locale: 'ko' }).site.brand.name).toBe('간지데이')
    expect(buildCard('BaZi', { locale: 'en', path: '/en' }).site).toMatchObject({
      brand: { name: 'Ganjiday' },
      host: 'ganjiday.com',
      tagline: 'English guide',
    })
    expect(buildCard('Life Path', { locale: 'en', path: '/' }).site.host).toBe('arcanumber.com')
  })

  it('运行时按请求域名解析，www 与未登记域名的绝对地址总是规范域名', () => {
    const app = 'https://arcanumber.com'
    for (const [url, host] of [
      ['https://ganjiday.com/s/x/y', 'ganjiday.com'],
      ['https://www.ganjiday.com/s/x/y', 'ganjiday.com'],
      ['https://arcanumber.com/s/x/y', 'arcanumber.com'],
      ['https://www.arcanumber.com/s/x/y', 'arcanumber.com'],
      ['https://xuanxue-web.example.workers.dev/s/x/y', 'arcanumber.com'],
    ] as const) {
      const { site, origin } = resolveRequestShareCardSite(url, app)
      expect(site.host, url).toBe(host)
      expect(origin, url).toBe(`https://${host}`)
    }
    expect(resolveRequestShareCardSite('https://ganjiday.com/s/x/y', app).site.brand.name).toBe(
      '干支日',
    )
  })
})

const bazi = {
  id: 'bazi',
  site: 'east' as const,
  paths: { 'zh-Hant': '/八字排盤/', ko: '/' },
  titles: { 'zh-Hant': '八字排盤', ko: '만세력' },
}

it('定价 hreflang 只在同站内声明（D5），使用 BCP 47 语言码', () => {
  const hreflangs = (locale: string) =>
    alternateLinks(origin, '/pricing', undefined, undefined, locale).map((link) => [
      link.hrefLang,
      link.href,
    ])
  // 西方站英文定价页：只有西方站的 en / es 与 x-default（英文），不出现东方站地址
  expect(hreflangs('en')).toEqual([
    ['en', 'https://arcanumber.com/pricing'],
    ['es', 'https://arcanumber.com/es/pricing'],
    ['x-default', 'https://arcanumber.com/pricing'],
  ])
  // 东方站各语言与东方站英文定价页 /pricing 互指（2026-11-21 发布），x-default 为东方站英文版本，
  // 不出现西方站地址
  expect(hreflangs('zh-Hant')).toEqual([
    ['en', 'https://ganjiday.com/pricing'],
    ['zh-Hant', 'https://ganjiday.com/zh-hant/pricing'],
    ['zh-Hans', 'https://ganjiday.com/zh-hans/pricing'],
    ['ko', 'https://ganjiday.com/ko/pricing'],
    ['ja', 'https://ganjiday.com/ja/pricing'],
    ['x-default', 'https://ganjiday.com/pricing'],
  ])
  // 西方站页面不出现东方站地址；东方站根路径英文（5b，site: 'east'）只出现东方站地址
  for (const page of pages.filter(
    (page) => siteOfLocale(page.locale, config) === 'west' && page.site !== 'east',
  ))
    expect(JSON.stringify(pageHead(page, origin).links), page.path).not.toContain('ganjiday.com')
  for (const page of pages.filter(
    (page) => siteOfLocale(page.locale, config) === 'east' || page.site === 'east',
  ))
    expect(JSON.stringify(pageHead(page, origin).links), page.path).not.toContain('arcanumber.com')
})

it('博客为空时站点地图不收录博客列表（specs/marketing-site「博客为空时隐藏入口」）', () => {
  const empty = publicPages({ ...content, posts: [] }, new Date('2026-10-01'), config)
  expect(empty.some((page) => page.path.startsWith('/blog'))).toBe(false)
  expect(sitemap(empty, origin)).not.toContain('/blog')
  // 加一篇已发布文章后恢复
  const one = publicPages(
    { ...content, posts: content.posts.filter((post) => post.slug === 'published').slice(0, 1) },
    new Date('2026-10-01'),
    config,
  )
  expect(sitemap(one, origin, 'en')).toContain('<loc>https://arcanumber.com/blog</loc>')
  expect(sitemap(one, origin, 'zh-Hant')).not.toContain('/blog')
})

it('两站每种语言只在有自己的已发布文章时收录博客列表（content-growth-phase1 4.2）', () => {
  // 只有草稿与未到发布日期的文章：所有语言的站点地图都不含 /blog
  const draftsOnly = publicPages(
    { ...content, posts: content.posts.filter((post) => post.draft || post.slug === 'future') },
    new Date('2026-10-01'),
    config,
  )
  for (const each of locales) {
    expect(
      draftsOnly.some((page) => page.locale === each && page.path.startsWith('/blog')),
      each,
    ).toBe(false)
    expect(sitemap(draftsOnly, origin, each), each).not.toContain('/blog')
  }
  // en 有已发布文章时，其他语言（es、zh-Hans、zh-Hant、ko、ja）仍不收录
  const enOnly = publicPages(
    { ...content, posts: content.posts.filter((post) => post.locale === 'en') },
    new Date('2026-10-01'),
    config,
  )
  for (const each of locales.filter((l) => l !== 'en'))
    expect(sitemap(enOnly, origin, each), each).not.toContain('/blog')
})

it('异名工具路由互指；x-default 指向该工具的繁中版本', () => {
  const tools = publicPages(content, new Date('2026-10-01'), config, 'east', [bazi])
  const page = tools.find((p) => p.path === '/八字排盤/')
  if (!page) throw new Error('Missing tool page')
  const links = pageHead(page, origin).links
  expect(links).toContainEqual({
    rel: 'alternate',
    hrefLang: 'ko',
    href: 'https://ganjiday.com/ko',
  })
  expect(links).toContainEqual({
    rel: 'alternate',
    hrefLang: 'x-default',
    href: 'https://ganjiday.com/zh-hant/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%A4',
  })
  expect(links.some((link) => 'hrefLang' in link && link.hrefLang === 'en')).toBe(false)
  // 东方站的英文页面（5b 根路径英文）属于东方站，地址都在东方站
  expect(tools.filter((p) => p.locale === 'en').every((p) => p.site === 'east')).toBe(true)
  const xml = sitemap(tools, origin, 'zh-Hant')
  expect(xml).toContain('/zh-hant/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%A4')
  expect(xml).toContain('hreflang="ko" href="https://ganjiday.com/ko"')
  expect(xml).not.toContain('<loc>https://ganjiday.com/ko')
})

it('两站地图索引只列本站语言；未知 Host 与分享结果禁止抓取', () => {
  expect(sitemapIndex('east', [])).toContain('https://ganjiday.com/sitemap/zh-hant.xml')
  expect(sitemapIndex('east', [])).toContain('/sitemap/ko.xml')
  // 东方站另有只含英文入口页的 en 子图（D5）
  expect(sitemapIndex('east', [])).toContain('https://ganjiday.com/sitemap/en.xml')
  expect(sitemapIndex('west', [])).toContain('https://arcanumber.com/sitemap/en.xml')
  expect(sitemapIndex('west', [])).not.toContain('/sitemap/ko.xml')
  expect(robots(origin)).toContain('Disallow: /*?r=')
  expect(robots(origin)).toContain('Disallow: /*&r=')
  expect(robots(origin, false)).toBe('User-agent: *\nDisallow: /\n')
})

it('静态页元数据按语言提供：简体定价页为简体中文并描述东方站体系', () => {
  const pricing = staticPage('/pricing', 'zh-Hans')
  expect(pricing.title).toBe('价格方案：免费工具与积分包')
  for (const word of ['八字', '紫微', '塔罗', '积分包']) expect(pricing.description).toContain(word)
  // 繁体字形不得出现在简体文案中
  expect(`${pricing.title}${pricing.description}`).not.toMatch(/[價積羅鎖寫詳]/)
  for (const locale of ['zh-Hant', 'zh-Hans', 'ko']) {
    for (const path of ['/', '/pricing', '/blog', '/newsletter', '/waitlist', '/faq'] as const) {
      const page = staticPage(path, locale)
      expect(page.title, `${locale} ${path}`).not.toBe(staticPage(path, 'en').title)
      expect(`${page.title}${page.description}`, `${locale} ${path}`).not.toMatch(
        /numerology|[a-z]{5,}/i,
      )
    }
  }
})

it('robots 逐个允许主流 AI 爬虫，私有路径对它们仍禁止', () => {
  const rules = robots(origin)
  const groups = rules.split('\n\n')
  for (const bot of ['GPTBot', 'ClaudeBot', 'Google-Extended', 'OAI-SearchBot', 'PerplexityBot']) {
    expect(AI_CRAWLERS).toContain(bot)
    const group = groups.find((g) => g.startsWith(`User-agent: ${bot}\n`))
    expect(group, bot).toBeDefined()
    expect(group).toContain('Allow: /\n')
    for (const path of ['/app', '/admin', '/api', '/account', '/zh-hant/app', '/*?r='])
      expect(group).toContain(`Disallow: ${path}\n`)
  }
  expect(rules.match(/^Sitemap:/gm)).toHaveLength(1)
})

it('llms.txt 按站点列出简介与本站核心工具的规范地址，未知 Host 不提供', () => {
  const east = llmsTxt('east', true, config)
  expect(east).toContain('# Ganjiday')
  expect(east).toContain('BaZi')
  for (const url of [
    // 八字排盤 / 만세력条目指向关键词 URL，不再是语言首页（specs/seo「首页主词迁移」）
    '[八字排盤](https://ganjiday.com/zh-hant/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%A4)',
    `[八字排盘](https://ganjiday.com/zh-hans${encodeURI('/八字排盘')})`,
    `[만세력](https://ganjiday.com/ko${encodeURI('/만세력')})`,
    `https://ganjiday.com/zh-hans${encodeURI('/紫微斗数排盘')})`,
    'https://ganjiday.com/zh-hant/faq)',
    // 东方站根路径英文（2026-11-21 发布）：与其他语言一样列工具、定价与常见问题，不列首页
    '](https://ganjiday.com/bazi-calculator)',
    '](https://ganjiday.com/faq)',
    `[四柱推命](https://ganjiday.com/ja${encodeURI('/四柱推命')})`,
  ])
    expect(east).toContain(url)
  expect(east).toMatch(/\(https:\/\/ganjiday\.com\/zh-hant\/[^)]+\): .*塔羅/)
  expect(east).not.toContain('arcanumber.com')
  expect(east).not.toMatch(/tarot-card|%E5%A4%A7%E9%81%8B/)
  expect(east).not.toMatch(/\]\(https:\/\/ganjiday\.com\/(zh-hant|zh-hans|ko)\)/)
  const west = llmsTxt('west', true, config)
  expect(west).toContain('[Life Path](https://arcanumber.com/life-path-number)')
  expect(west).toContain('https://arcanumber.com/numerology-calculator)')
  expect(west).toContain('https://arcanumber.com/faq)')
  expect(west).not.toContain('ganjiday.com')
  expect(west).not.toContain('/en)')
  expect(llmsTxt('west', false, config)).toBeNull()
})

it('FAQ 汇总页按语言收录在本站地图', () => {
  expect(sitemap(pages, origin, 'zh-Hant')).toContain('<loc>https://ganjiday.com/zh-hant/faq</loc>')
  expect(sitemap(pages, origin, 'en')).toContain('<loc>https://arcanumber.com/faq</loc>')
})
