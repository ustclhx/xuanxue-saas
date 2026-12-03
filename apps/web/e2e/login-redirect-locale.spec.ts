import { expect, type Page, test } from '@playwright/test'

// 未登录时从公开页客户端跳进应用区，会话中间件把访客转到登录页：必须落在本站、保留当前语言前缀
// （东方站没有无前缀的英文认证页，按服务端同一规则转到繁中），标题带本站品牌，不变成另一站的英文登录页。
// 整页打开同一地址的结果作为对照（服务端站点守卫与 authLocaleRedirect）。
const CASES = [
  { site: 'west', start: '/', login: '/login', brand: /Arcanumber/, other: /干支日|간지데이/ },
  { site: 'west', start: '/es', login: '/es/login', brand: /Arcanumber/, other: /干支日|간지데이/ },
  { site: 'east', start: '/', login: '/zh-hant/login', brand: /干支日/, other: /Arcanumber/ },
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
