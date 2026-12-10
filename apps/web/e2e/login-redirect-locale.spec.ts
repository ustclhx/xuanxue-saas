import { expect, type Page, test } from '@playwright/test'

// 未登录时从公开页客户端跳进应用区，会话中间件把访客转到登录页：必须落在本站、保留当前语言前缀
// （东方站英文页面进无前缀的英文登录页），标题带本站品牌，不变成另一站的登录页。
// 整页打开同一地址的结果作为对照（服务端站点守卫）。
const CASES = [
  { site: 'west', start: '/', login: '/login', brand: /Arcanumber/, other: /干支日|간지데이/ },
  { site: 'west', start: '/es', login: '/es/login', brand: /Arcanumber/, other: /干支日|간지데이/ },
  { site: 'east', start: '/', login: '/login', brand: /Ganjiday/, other: /Arcanumber/ },
  {
    site: 'east',
    start: '/bazi-calculator',
    login: '/login',
    brand: /Ganjiday/,
    other: /Arcanumber/,
  },
  {
    site: 'east',
    start: '/zh-hant',
    login: '/zh-hant/login',
    brand: /干支日/,
    other: /Arcanumber/,
  },
  {
    site: 'east',
    start: '/zh-hans',
    login: '/zh-hans/login',
    brand: /干支日/,
    other: /Arcanumber/,
  },
  { site: 'east', start: '/ko', login: '/ko/login', brand: /간지데이/, other: /Arcanumber/ },
  {
    site: 'east',
    start: '/ja',
    login: '/ja/login',
    brand: /干支日|ガンジデイ/,
    other: /Arcanumber/,
  },
] as const

function siteUrl(path: string, site: 'east' | 'west') {
  const url = new URL(path, test.info().project.use.baseURL)
  // `east.localhost` 由浏览器解析到本机，站点识别见 features/site/site.ts
  if (site === 'east') url.hostname = 'east.localhost'
  return url.href
}

async function clientNavigate(page: Page, href: string) {
  await page.waitForFunction(() => '__TSR_ROUTER__' in window, undefined, { timeout: 60_000 })
  await page.evaluate((target) => {
    const router = (
      window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
    ).__TSR_ROUTER__
    void router.navigate({ href: target })
  }, href)
}

for (const item of CASES)
  test(`${item.site} ${item.start}：未登录客户端跳进应用区，转到本站 ${item.login}`, async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await page.goto(siteUrl(item.start, item.site))
    await clientNavigate(page, '/app/personal')
    await page.waitForURL((url) => decodeURI(url.pathname) === item.login, { timeout: 30_000 })
    // 品牌在水合后的客户端渲染里也必须是本站（问题现象是几秒后标题变成另一站）
    await page.waitForTimeout(2_000)
    await expect(page).toHaveTitle(item.brand)
    await expect(page).not.toHaveTitle(item.other)
    expect(new URL(page.url()).hostname).toBe(item.site === 'east' ? 'east.localhost' : 'localhost')
  })

// 定价页购买入口（/app?buy=…&returnTo=…）：登录后要回到购买那一步。回跳参数由路由校验后作为服务端函数参数传，
// 不依赖 Referer——这里把服务端函数请求的 Referer 去掉，客户端跳转与整页打开都要带上回跳；非法套餐键不带
const BUY_BACK = '/app?buy=reading_single&returnTo=%2Fpricing'
test('购买入口：没有 Referer 时客户端跳转与整页打开都保留登录后的购买回跳', async ({ page }) => {
  test.setTimeout(90_000)
  // 起始页的 HTML 里加 <meta name="referrer" content="no-referrer">：此后本页发出的请求（含服务端函数）都不带 Referer。
  // 测试进程解析不了 east.localhost，请求本机地址并带上原 Host
  await page.route(
    (url) => url.pathname === '/ko',
    async (route) => {
      const url = new URL(route.request().url())
      const headers = { ...route.request().headers(), host: url.host }
      url.hostname = 'localhost'
      const response = await route.fetch({ url: url.href, headers })
      const body = (await response.text()).replace(
        '<head>',
        '<head><meta name="referrer" content="no-referrer">',
      )
      await route.fulfill({ response, body })
    },
  )
  const loginBack = () => new URL(page.url()).searchParams.get('redirect')

  await page.goto(siteUrl('/ko', 'east'))
  expect(
    await page.evaluate(() =>
      document.querySelector('meta[name="referrer"]')?.getAttribute('content'),
    ),
  ).toBe('no-referrer')
  await clientNavigate(page, BUY_BACK)
  await page.waitForURL((url) => decodeURI(url.pathname) === '/ko/login', { timeout: 30_000 })
  expect(loginBack()).toBe(BUY_BACK)

  await page.goto(siteUrl(BUY_BACK, 'west'))
  await page.waitForURL((url) => url.pathname === '/login', { timeout: 30_000 })
  expect(loginBack()).toBe(BUY_BACK)

  await page.goto(siteUrl('/app?buy=Bad%20Key&returnTo=%2Fpricing', 'west'))
  await page.waitForURL((url) => url.pathname === '/login', { timeout: 30_000 })
  expect(loginBack()).toBeNull()
})
