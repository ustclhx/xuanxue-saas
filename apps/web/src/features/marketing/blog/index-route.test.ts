import { describe, expect, it, vi } from 'vitest'

const runtime = vi.hoisted(() => ({ locale: 'en' }))
vi.mock('../../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => runtime.locale }
})
vi.mock('../content.functions.ts', () => ({ getBlogIndex: vi.fn() }))

import { Route } from '../../../routes/blog/index.tsx'
import { Route as PagedRoute } from '../../../routes/blog/page/$page.tsx'
import { ogImagePath, staticPage } from '../../seo/metadata.ts'

const matches = [{ routeId: '__root__', loaderData: { appUrl: 'https://seo.example' } }]
const post = {
  slug: 'hello',
  locale: 'en',
  title: 'Hello',
  summary: 'Hello summary',
  date: '2026-01-01',
  tags: [],
}

function ogImageOf(meta: readonly unknown[] | undefined) {
  const tag = meta?.find(
    (item) =>
      !!item && typeof item === 'object' && 'property' in item && item.property === 'og:image',
  ) as { content?: string } | undefined
  return tag?.content && decodeURIComponent(new URL(tag.content).pathname)
}

async function robotsFor(locale: string, posts: unknown[]) {
  runtime.locale = locale
  const head = Route.options.head
  if (!head) throw new Error('Blog index head is missing')
  const result = await head({
    matches,
    loaderData: { posts, page: 1, pages: 1, tags: [] },
  } as unknown as Parameters<typeof head>[0])
  const robots = result?.meta?.find((meta) => meta && 'name' in meta && meta.name === 'robots')
  const canonical = result?.links?.find((link) => link?.rel === 'canonical')
  return {
    robots: robots && 'content' in robots ? robots.content : undefined,
    canonical,
    image: ogImageOf(result?.meta),
  }
}

describe('博客列表 head（content-growth-phase1 4.1，marketing-site「空博客列表不进索引」）', () => {
  it.each(['en', 'es', 'zh-Hans', 'zh-Hant', 'ko', 'ja'])(
    '%s 没有已发布文章时输出 noindex, follow，canonical 照常',
    async (locale) => {
      const { robots, canonical } = await robotsFor(locale, [])
      expect(robots).toBe('noindex, follow')
      expect(canonical).toBeDefined()
    },
  )

  it('有已发布文章时不输出 robots，列表页恢复可索引', async () => {
    expect((await robotsFor('en', [post])).robots).toBeUndefined()
    expect((await robotsFor('zh-Hant', [{ ...post, locale: 'zh-Hant' }])).robots).toBeUndefined()
  })

  // 空列表不在分享图清单里（features/seo/pages.ts 不登记），og:image 不能指向不存在的 /og/<站>/<语言>/blog.png
  it.each(['en', 'es', 'zh-Hans', 'zh-Hant', 'ko', 'ja'])(
    '%s 没有已发布文章时分享图用本站该语言首页的图',
    async (locale) => {
      expect((await robotsFor(locale, [])).image).toBe(ogImagePath(staticPage('/', locale)))
    },
  )

  it('有已发布文章时分享图用列表页自己的图', async () => {
    expect((await robotsFor('en', [post])).image).toBe(ogImagePath(staticPage('/blog', 'en')))
  })

  it('第 2 页起分享图用列表第 1 页的图（分页不在分享图清单里）', async () => {
    runtime.locale = 'zh-Hant'
    const head = PagedRoute.options.head
    if (!head) throw new Error('Blog paged head is missing')
    const result = await head({ matches, params: { page: '2' } } as unknown as Parameters<
      typeof head
    >[0])
    expect(ogImageOf(result?.meta)).toBe(ogImagePath(staticPage('/blog', 'zh-Hant')))
  })
})
