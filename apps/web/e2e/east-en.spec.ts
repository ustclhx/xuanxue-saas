import { expect, type Page, test } from '@playwright/test'
import { isNoindexFamily, type NoindexFamilyKey } from '../src/features/seo/noindex-families.ts'
import { fillTime } from './date-field.ts'

/**
 * 东方站根路径英文（openspec add-locales-eu-ja 5b.5），2026-11-21 发布（rollout.ts）。
 * 验收：两站英文页面互不链接、hreflang 不跨 host、东方站英文页面的 x-default 指向英文版本；
 * 只属于东方站英文的地址在西方站 404；东方站 `/en` 与 `/en/<英文页面>` 301 到无前缀地址，其余 `/en/*` 404。
 */
const localSite = (baseURL: string | undefined, site: string) => {
  const url = new URL(baseURL ?? 'http://localhost:3000')
  url.hostname = `${site}.localhost`
  return url.origin
}

// family：属于按族 noindex 的子页（seo/noindex-families.ts），只在该族开关开启时不可索引；
// 其余页面（含两族的枢纽页 /tarot-feelings、/chinese-zodiac-compatibility）无论开关如何都必须可索引
const EAST_PAGES: readonly { path: string; family?: NoindexFamilyKey }[] = [
  { path: '/bazi-calculator' },
  { path: '/zi-wei-dou-shu' },
  { path: '/tarot-spreads' },
  { path: '/tarot-spreads/one-card' },
  { path: '/tarot-spreads/pick-a-card' },
  { path: '/tarot-spreads/celtic-cross' },
  { path: '/tarot-feelings' },
  { path: '/tarot-feelings/the-sun', family: 'eastTarotFeelings' },
  { path: '/tarot-feelings/knight-of-pentacles', family: 'eastTarotFeelings' },
  { path: '/chinese-zodiac-compatibility' },
  { path: '/chinese-zodiac-compatibility/rat-and-ox', family: 'eastZodiacPair' },
  { path: '/faq' },
  { path: '/privacy' },
]

/** 页面 meta 与响应头都没有禁止索引 */
async function expectIndexable(page: Page, robotsHeader: string | undefined, path: string) {
  await expect(page.locator('meta[name="robots"][content*="noindex"]'), path).toHaveCount(0)
  expect(robotsHeader ?? '', path).not.toContain('noindex')
}

async function headLinks(page: Page) {
  return page.$$eval('link[rel="canonical"], link[rel="alternate"][hreflang]', (links) =>
    links.map((link) => ({
      rel: link.getAttribute('rel'),
      hreflang: link.getAttribute('hreflang'),
      href: link.getAttribute('href') ?? '',
    })),
  )
}

test('东方站英文页面：英文、东方站品牌，canonical 与 hreflang 都在东方站，x-default 为英文版本', async ({
  page,
  baseURL,
}) => {
  // 13 个英文页加 3 个繁中页逐个整页加载，开发服务器上每页 2–5 秒，超过默认 30 秒
  test.setTimeout(90_000)
  const east = localSite(baseURL, 'east')
  for (const { path, family } of EAST_PAGES) {
    const response = await page.goto(`${east}${path}`)
    expect(response?.status(), path).toBe(200)
    await expect(page.locator('html'), path).toHaveAttribute('lang', 'en')
    await expect(page.locator('html'), path).toHaveAttribute('data-site', 'east')
    await expect(page, path).toHaveTitle(/Ganjiday/)
    const links = await headLinks(page)
    const canonical = links.find((link) => link.rel === 'canonical')?.href
    expect(canonical, path).toBe(`https://ganjiday.com${path}`)
    for (const link of links)
      expect(link.href, `${path} ${link.hreflang}`).toMatch(/^https:\/\/ganjiday\.com\//)
    const xDefault = links.filter((link) => link.hreflang === 'x-default')
    // 族开关开启时子页输出 noindex、自指 canonical，不输出任何 hreflang
    if (family && isNoindexFamily(family)) {
      await expect(page.locator('meta[name="robots"]'), path).toHaveAttribute(
        'content',
        'noindex, follow',
      )
      expect(
        links.filter((link) => link.rel === 'alternate'),
        path,
      ).toEqual([])
      continue
    }
    await expectIndexable(page, response?.headers()['x-robots-tag'], path)
    expect(xDefault, path).toHaveLength(1)
    expect(xDefault[0]?.href, path).toBe(`https://ganjiday.com${path}`)
  }
  // 有中文对应页的英文页面与之互为 hreflang；东方站英文已发布，中文页的 en 与 x-default 指向英文版本。
  // 英文塔罗感情子页按族设为 noindex 时互指取消，中文页的 x-default 回到繁中自身
  // 繁中牌义索引页不属于任何 noindex 族，始终可索引并声明 hreflang
  const zhIndex = `/zh-hant/${encodeURI('塔羅/牌義')}`
  const indexResponse = await page.goto(`${east}${zhIndex}`)
  expect(indexResponse?.status(), zhIndex).toBe(200)
  await expectIndexable(page, indexResponse?.headers()['x-robots-tag'], zhIndex)
  await expect(page.locator('link[rel="alternate"][hreflang="x-default"]')).toHaveCount(1)
  const zhPath = `${zhIndex}/the-sun`
  await page.goto(`${east}/tarot-feelings/the-sun`)
  const card = await headLinks(page)
  await page.goto(`${east}${zhPath}`)
  const zh = await headLinks(page)
  if (isNoindexFamily('eastTarotFeelings')) {
    expect(card.find((link) => link.hreflang === 'zh-Hant')).toBeUndefined()
    expect(zh.find((link) => link.hreflang === 'en')).toBeUndefined()
    expect(zh.find((link) => link.hreflang === 'x-default')?.href).toBe(
      `https://ganjiday.com${zhPath}`,
    )
  } else {
    expect(card.find((link) => link.hreflang === 'zh-Hant')?.href).toBe(
      `https://ganjiday.com${zhPath}`,
    )
    expect(zh.find((link) => link.hreflang === 'en')?.href).toBe(
      'https://ganjiday.com/tarot-feelings/the-sun',
    )
    expect(zh.find((link) => link.hreflang === 'x-default')?.href).toBe(
      'https://ganjiday.com/tarot-feelings/the-sun',
    )
  }
})

test('两站英文页面互不链接：东方站英文页面没有指向西方站或西方站英文路径的链接，反之亦然', async ({
  page,
  baseURL,
}) => {
  // 东方站 13 页加西方站各页逐个整页加载，开发服务器上每页 2–5 秒，超过默认 30 秒
  test.setTimeout(90_000)
  const east = localSite(baseURL, 'east')
  const west = localSite(baseURL, 'west')
  for (const { path } of EAST_PAGES) {
    await page.goto(`${east}${path}`)
    const hrefs = await page.$$eval('a[href]', (links) =>
      links.map((a) => a.getAttribute('href') ?? ''),
    )
    for (const href of hrefs) {
      expect(href, `${path} → ${href}`).not.toMatch(/arcanumber/i)
      expect(href, `${path} → ${href}`).not.toMatch(
        /^\/(tarot(\/|$)|tarot\/cards|life-path-number|numerology|name-numerology|destiny-number|soul-urge-number)/,
      )
    }
  }
  for (const path of ['/', '/tarot', '/tarot/cards/the-sun', '/faq', '/pricing']) {
    await page.goto(`${west}${path}`)
    const hrefs = await page.$$eval('a[href]', (links) =>
      links.map((a) => a.getAttribute('href') ?? ''),
    )
    for (const href of hrefs) {
      expect(href, `${path} → ${href}`).not.toMatch(/ganjiday/i)
      expect(href, `${path} → ${href}`).not.toMatch(
        /^\/(bazi-calculator|zi-wei-dou-shu|tarot-spreads|tarot-feelings)/,
      )
    }
  }
})

test('只属于东方站英文的地址在西方站 404；东方站 /en 与 /en/<英文页面> 301 到无前缀地址，其余 /en/* 404', async ({
  request,
  baseURL,
}) => {
  const local = baseURL ?? 'http://localhost:3000'
  // Node 不解析 *.localhost：请求本机地址并带站点 Host（与 dual-site-seo.spec.ts 相同）
  const get = (site: string, path: string) =>
    request.get(`${local}${path}`, {
      maxRedirects: 0,
      headers: { host: new URL(localSite(baseURL, site)).host },
    })
  for (const path of ['/bazi-calculator', '/tarot-spreads/one-card', '/tarot-feelings/the-sun'])
    expect((await get('west', path)).status(), path).toBe(404)
  // ML-01：`/` 与 `/en` 不并存，带前缀的英文页面地址 301 到无前缀地址（保留查询参数）
  for (const path of ['/bazi-calculator', '/tarot-spreads/one-card', '/faq']) {
    const prefixed = await get('east', `/en${path}?utm_source=x`)
    expect(prefixed.status(), path).toBe(301)
    const location = new URL(prefixed.headers().location ?? '', local)
    expect(location.pathname + location.search, path).toBe(`${path}?utm_source=x`)
  }
  // 不是东方站英文页面的 /en/* 仍 404
  for (const path of ['/en/tarot', '/en/life-path-number'])
    expect((await get('east', path)).status(), path).toBe(404)
  const legacy = await get('east', '/en')
  expect(legacy.status()).toBe(301)
  expect(new URL(legacy.headers().location ?? '', local).pathname).toBe('/')
})

test('东方站英文八字计算器：英文表单排出命盘，结果中没有指向中文概念页的链接', async ({
  page,
  baseURL,
}) => {
  const east = localSite(baseURL, 'east')
  // 提交前等待水合：否则表单按原生 GET 提交并刷新页面
  await page.goto(`${east}/bazi-calculator`, { waitUntil: 'networkidle' })
  await expect(page.getByRole('heading', { level: 1 })).toContainText('BaZi')
  // 英文表单的出生地默认纽约（英语读者常见出生地排在前面）
  await expect(page.getByLabel('Place of birth')).toContainText('New York')
  await page.getByLabel('Year', { exact: true }).fill('1991')
  await page.getByLabel('Month', { exact: true }).fill('7')
  await page.getByLabel('Day', { exact: true }).fill('4')
  await fillTime(page, 'Time of birth', '09:15')
  await page.locator('form button[type="submit"]').click()
  await expect(page.locator('#pillars')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#result a[href*="/zh-hant/"]')).toHaveCount(0)
  // 农历日期用英文数字月日（不出现中文月名），神煞所在柱用英文逗号分隔
  await expect(page.locator('#result')).toContainText(/Lunar date: (leap )?month \d+, day \d+/)
  await expect(page.locator('[data-shensha][data-hit="true"]').first()).not.toContainText('、')
})
