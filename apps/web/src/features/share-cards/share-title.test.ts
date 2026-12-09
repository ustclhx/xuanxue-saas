import { describe, expect, it, vi } from 'vitest'
import { Route } from '../../routes/s.$type.$token.tsx'
import { fitsWithBrand } from '../seo/page-title.ts'

// 分享页的浏览器标题与社交预览标题（og:title、twitter:title）用同一套站名与宽度规则（模板 0.17.0 同步审查）

vi.mock('../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => 'en' }
})

const matches = [{ routeId: '__root__', loaderData: { site: { id: 'west', known: true } } }]
const view = (title: string) => ({
  status: 'ok' as const,
  title,
  description: 'Shared reading',
  label: null,
  sharedOn: '2026-12-10',
  expiresOn: null,
  card: { image: 'https://example.test/card.png', width: 1200, height: 630, alt: title },
  meta: [
    { property: 'og:title', content: title },
    { name: 'twitter:title', content: title },
    { property: 'og:image:alt', content: title },
  ],
})

async function titles(title: string) {
  const head = Route.options.head
  if (!head) throw new Error('Share page head is missing')
  const result = await head({ loaderData: view(title), matches } as unknown as Parameters<
    typeof head
  >[0])
  const meta = (result?.meta ?? []) as {
    title?: string
    property?: string
    name?: string
    content?: string
  }[]
  return {
    browser: meta.find((item) => item.title)?.title,
    og: meta.find((item) => item.property === 'og:title')?.content,
    twitter: meta.find((item) => item.name === 'twitter:title')?.content,
    alt: meta.find((item) => item.property === 'og:image:alt')?.content,
  }
}

describe('分享页标题', () => {
  it('短标题：浏览器标题与社交预览都带当前站点的站名', async () => {
    const result = await titles('Sun in Leo')
    expect(result.browser).toBe('Sun in Leo | Arcanumber')
    expect(result.og).toBe(result.browser)
    expect(result.twitter).toBe(result.browser)
    // 图片替代文字仍是卡片自己的描述
    expect(result.alt).toBe('Sun in Leo')
  })

  it('加站名后超过显示宽度：浏览器标题与社交预览都只用页面标题', async () => {
    const long = 'Your complete personal year ahead reading for the coming months'
    expect(fitsWithBrand(`${long} | Arcanumber`)).toBe(false)
    const result = await titles(long)
    expect(result.browser).toBe(long)
    expect(result.og).toBe(long)
    expect(result.twitter).toBe(long)
  })
})
