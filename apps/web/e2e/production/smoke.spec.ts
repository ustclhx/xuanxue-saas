import { expect } from '@playwright/test'
import { test } from '../stats-outlet.ts'

// 生产只读冒烟（production-deployment spec「生产冒烟只读」）：只访问页面与健康接口，
// 不注册、不登录、不支付，也不提交任何表单，生产库中不会留下冒烟数据；统计上报没有出口（stats-outlet.ts）。
const hostname = new URL(process.env.PRODUCTION_URL ?? 'https://arcanumber.com').hostname
const isEasternSite = ['ganjiday.com', 'east.localhost'].includes(hostname)

if (isEasternSite) {
  test('东方站根路径是英文首页，不跳转', async ({ page }) => {
    // 使用者 2026-11-20：两站 `/` 都是英文首页、不按浏览器语言跳转；2026-11-21 起为东方站英文落地页
    const response = await page.goto('/')
    expect(response?.status()).toBe(200)
    await expect(page).toHaveURL((url) => url.pathname === '/')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.locator('html')).toHaveAttribute('data-site', 'east')
    await expect(page).toHaveTitle(/Ganjiday/)
  })

  // 语言首页是品牌落地页，八字排盤 / 만세력在关键词 URL 上（openspec separate-landing-homepage D1）
  for (const [prefix, lang, homeTitle, tool, title, birthTime, pricing, packs] of [
    [
      'zh-hant',
      'zh-Hant',
      '干支日｜免費八字排盤、紫微斗數、八字合盤與塔羅占卜（免註冊）',
      '八字排盤',
      '免費八字排盤',
      '出生時間',
      '價格方案',
      '單次購買積分',
    ],
    [
      'ko',
      'ko',
      '간지데이 | 무료 만세력·사주궁합·타로 (토정비결·오늘의 운세)',
      '만세력',
      '무료 만세력',
      '태어난 시간',
      '요금 안내',
      '크레딧 단건 구매',
    ],
  ] as const) {
    test(`东方站首页渲染（${lang}）`, async ({ page }) => {
      const response = await page.goto(`/${prefix}/`)
      expect(response?.status()).toBe(200)
      await expect(page).toHaveURL(new RegExp(`/${prefix}$`))
      await expect(page.locator('html')).toHaveAttribute('lang', lang)
      await expect(page.locator('html')).toHaveAttribute('data-site', 'east')
      await expect(page).toHaveTitle(homeTitle)
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      // 首页指向主工具页的链接（页头导航；落地页上线后还有主按钮）
      await expect(page.locator(`a[href="/${prefix}/${encodeURI(tool)}"]`).first()).toBeAttached()
    })

    test(`东方站主工具页渲染（${lang}）`, async ({ page }) => {
      const response = await page.goto(`/${prefix}/${encodeURI(tool)}`)
      expect(response?.status()).toBe(200)
      await expect(page.locator('html')).toHaveAttribute('lang', lang)
      await expect(page.locator('html')).toHaveAttribute('data-site', 'east')
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(title)
      await expect(page.getByLabel(birthTime, { exact: true })).toBeVisible()
    })

    test(`东方站定价页渲染（${lang}）`, async ({ page }) => {
      const response = await page.goto(`/${prefix}/pricing`)
      expect(response?.status()).toBe(200)
      await expect(page.locator('html')).toHaveAttribute('lang', lang)
      await expect(page.locator('html')).toHaveAttribute('data-site', 'east')
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(pricing)
      await expect(page.getByRole('heading', { name: packs, exact: true })).toBeVisible()
    })
  }
} else {
  // 西方站首页是品牌落地页，Life Path 计算器在 /life-path-number（openspec separate-landing-homepage D1）
  test('西方站首页渲染', async ({ page }) => {
    const response = await page.goto('/')
    expect(response?.status()).toBe(200)
    await expect(page.locator('html')).toHaveAttribute('data-site', 'west')
    await expect(page).toHaveTitle('Numerology & Tarot Calculators, Free | Arcanumber')
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('a[href="/life-path-number"]').first()).toBeAttached()
  })

  // 只检查标题与日期输入，不提交表单
  test('西方站 Life Path 工具页渲染', async ({ page }) => {
    const response = await page.goto('/life-path-number')
    expect(response?.status()).toBe(200)
    await expect(page.locator('html')).toHaveAttribute('data-site', 'west')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Life Path Number Calculator')
    await expect(page.getByLabel('Date of birth')).toBeVisible()
  })

  test('西方站定价页渲染', async ({ page }) => {
    const response = await page.goto('/pricing')
    expect(response?.status()).toBe(200)
    await expect(page.getByRole('heading', { name: 'Pricing', exact: true })).toBeVisible()
    // 订阅上线后积分包区块标题为「Buy credits once」，未上线时为「Credit packs」
    await expect(
      page.getByRole('heading', { name: /^(Credit packs|Buy credits once)$/ }),
    ).toBeVisible()
  })
}

test('健康接口返回本次版本且数据库可用', async ({ request }) => {
  const response = await request.get('/api/health')
  expect(response.status()).toBe(200)
  const body = await response.json()
  expect(body.db?.status).toBe('up')
  // 发布流水线传入完整 SHA；本地对其他环境试跑时可不设。
  if (process.env.APP_VERSION) expect(body.version).toBe(process.env.APP_VERSION)
})

// 规范地址与认证页索引（openspec fix-seo-canonical-indexing，specs/seo「规范地址收敛」「认证页不进索引」），只读 GET
const origin = new URL(process.env.PRODUCTION_URL ?? 'https://arcanumber.com').origin

test('规范地址：结尾斜杠永久跳转到无斜杠地址，东方站旧 /en 跳到英文首页 /、裸路径保留路径跳到繁中', async ({
  request,
  baseURL,
}) => {
  // 跳转目标沿用请求的 origin（本地冒烟为 localhost），与 canonical 使用的站点规范域名不同
  const requestOrigin = new URL(baseURL ?? origin).origin
  const cases: [string, string][] = isEasternSite
    ? [
        // 使用者 2026-11-20：东方站 `/` 是英文首页（不跳转），旧英文入口页 /en 301 到 `/`
        ['/en', '/'],
        ['/zh-hant/', '/zh-hant'],
        // 东方站根路径英文 2026-11-21 发布：`/pricing` 是英文定价页；`/en/<英文页面>` 301 到无前缀地址，
        // 不是英文页面的裸路径仍保留路径跳到繁中
        ['/en/pricing', '/pricing'],
        ['/newsletter?ref=smoke', '/zh-hant/newsletter?ref=smoke'],
      ]
    : [
        ['/pricing/', '/pricing'],
        ['/en/pricing', '/pricing'],
      ]
  for (const [from, to] of cases) {
    // 跳转只取决于地址，与浏览器语言无关
    const response = await request.get(from, {
      maxRedirects: 0,
      headers: { 'accept-language': 'en-US' },
    })
    expect(response.status(), from).toBe(301)
    expect(response.headers().location, from).toBe(`${requestOrigin}${to}`)
  }
})

test('带回跳参数的登录页 noindex，canonical 为不带参数的登录页', async ({ page }) => {
  const path = isEasternSite ? '/zh-hant/login' : '/login'
  const response = await page.goto(`${path}?redirect=%2Fpricing`)
  expect(response?.status()).toBe(200)
  expect(response?.headers()['x-robots-tag']).toContain('noindex')
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/)
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', `${origin}${path}`)
})

// 只问「可用」，不登录、不写库。登录由数据库旁边的登录 Worker 处理（move-sign-in-near-database）；
// Server-Timing 的 auth 一项只在转过去时才有，漏绑或那边起不来都会在这里拦住发布。
test('登录接口由登录 Worker 处理', async ({ request }) => {
  test.skip(!process.env.PRODUCTION_URL, '本地冒烟只起 web，没有登录 Worker')
  // 发版后约 1 分钟边缘可能还由上一版应答，等到这一版
  await expect(async () => {
    const response = await request.get('/api/auth/ok')
    expect(response.status()).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers()['server-timing']).toMatch(/\bauth;dur=\d+/)
  }).toPass({ timeout: 90_000, intervals: [5_000] })
})

test('静态文件：存在的缓存一年，不存在的 404 不缓存', async ({ page, request }) => {
  // 本地冒烟也会跑到本文件，开发服务器没有 /assets/ 构建产物；构建产物由 check:legacy-paths 检查
  test.skip(!process.env.PRODUCTION_URL, '只核对构建后的站点')
  const html = await (await page.goto('/pricing'))?.text()
  const files = ['js', 'css'].map((type) => {
    const found = html?.match(new RegExp(`/assets/[\\w-]+\\.${type}`))?.[0]
    expect(found, `定价页里没有找到 /assets/ 下的 ${type} 文件`).toBeTruthy()
    return found ?? ''
  })
  // 边缘可能还有上一版在应答（发版后约 1 分钟），只为读到这一版的响应头而重试；文件取不取得到由其他用例核对
  await expect(async () => {
    for (const file of files) {
      const found = await request.get(file)
      expect(found.status(), file).toBe(200)
      expect(found.headers()['cache-control'], file).toBe('public, max-age=31536000, immutable')
    }
    for (const missing of ['/assets/missing-00000000.js', '/assets/missing-00000000.css']) {
      const response = await request.get(missing)
      expect(response.status(), missing).toBe(404)
      expect(
        response.headers()['cache-control'],
        `${missing} 被长期缓存：浏览器会一直记住发版瞬间的 404。检查 apps/web/wrangler.jsonc 的 run_worker_first 是否又排除了这类文件，以及 server.ts 的 staticDirectoryResponse`,
      ).toBe('no-store')
    }
  }).toPass({ timeout: 90_000, intervals: [5_000] })
})
