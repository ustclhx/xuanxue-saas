import { expect, type Page, test } from '@playwright/test'
import { newId } from '@xuanxue/shared'
import { fixtureDb, PASSWORD, simulateClientIp } from './fixtures.ts'
import { DUMMY_TURNSTILE_TOKEN } from './turnstile.ts'

// 已登录用户从语言页点进应用区（客户端跳转）时，顶栏全程保持进来时的语言或应用区最终语言，
// 不在跳转间隙闪成第三种语言（此前会先按英文渲染一帧：Tools / Pricing / Account）。
const siteOrigin = (baseURL: string | undefined, site: 'east' | 'west') => {
  const url = new URL(baseURL ?? 'http://localhost:3000')
  url.hostname = `${site}.localhost`
  return url.origin
}

/** 英文顶栏的文字（site.json / marketing.json 的 en 文案） */
const ENGLISH_HEADER = /Skip to content|Tools|Pricing|Account/

async function signUp(page: Page) {
  const email = `app-nav-${newId()}@example.com`
  const status = await page.evaluate(
    async ({ email, password, token }) =>
      (
        await fetch('/api/auth/sign-up/email', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-turnstile-token': token },
          body: JSON.stringify({ name: 'App Nav', email, password }),
        })
      ).status,
    { email, password: PASSWORD, token: DUMMY_TURNSTILE_TOKEN },
  )
  expect(status).toBe(200)
  return email
}

const ACCOUNT_MENU: Record<string, string> = {
  ja: 'アカウント',
  ko: '계정',
  'zh-Hans': '账户',
  'zh-Hant': '帳戶',
  es: 'Cuenta',
  en: 'Account',
}

/** 在页头账户菜单点个人空间（真实的客户端跳转），逐帧与每次变动记录顶栏文字与 <html lang>，直到落在空间页 */
async function navigateRecording(page: Page, locale: string) {
  const menu = page.locator(`summary[aria-label="${ACCOUNT_MENU[locale]}"]`).first()
  await expect(menu).toBeVisible({ timeout: 30_000 })
  await page.evaluate(() => {
    const w = window as unknown as { __frames: { lang: string; header: string }[] }
    w.__frames = []
    const record = () => {
      const header = document.querySelector('header')
      w.__frames.push({ lang: document.documentElement.lang, header: header?.textContent ?? '' })
    }
    new MutationObserver(record).observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['lang'],
    })
    const tick = () => {
      record()
      requestAnimationFrame(tick)
    }
    tick()
  })
  await menu.click()
  await page.locator('details[open] a[href^="/app/u-"]').first().click()
  await page.waitForURL(/\/app\/u-[a-z0-9]+\/?$/, { timeout: 30_000 })
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(500)
  return page.evaluate(
    () => (window as unknown as { __frames: { lang: string; header: string }[] }).__frames,
  )
}

const ENTRIES = [
  { site: 'east', home: '/ja', locale: 'ja' },
  { site: 'east', home: '/ko', locale: 'ko' },
  { site: 'east', home: '/zh-hans', locale: 'zh-Hans' },
  { site: 'east', home: '/zh-hant', locale: 'zh-Hant' },
  { site: 'west', home: '/es', locale: 'es' },
] as const

for (const item of ENTRIES)
  test(`已登录从 ${item.site} ${item.home} 点进应用区，顶栏全程是 ${item.locale}`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(120_000)
    await simulateClientIp(page)
    const origin = siteOrigin(baseURL, item.site)
    await page.goto(`${origin}${item.home}`, { waitUntil: 'networkidle' })
    await signUp(page)
    // 登录后重新打开入口页：页头读到登录状态（与用户从首页账户菜单点进空间相同）
    await page.goto(`${origin}${item.home}`, { waitUntil: 'networkidle' })
    const frames = await navigateRecording(page, item.locale)
    expect(frames.length).toBeGreaterThan(5)
    const english = frames.filter((frame) => ENGLISH_HEADER.test(frame.header))
    expect(english, JSON.stringify(english.slice(0, 2))).toEqual([])
    expect(new Set(frames.map((frame) => frame.lang))).toEqual(new Set([item.locale]))
    await expect(page.locator('html')).toHaveAttribute('lang', item.locale)
  })

// 账号设了另一种语言：最终按账号语言，跳转中只出现入口语言或账号语言
test('账号设了韩语，从 /ja 点进应用区：顶栏只出现日语或韩语', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'east')
  await page.goto(`${origin}/ja`, { waitUntil: 'networkidle' })
  const email = await signUp(page)
  const sql = fixtureDb()
  try {
    await sql`update "user" set locale = 'ko' where email = ${email}`
  } finally {
    await sql.end()
  }
  await page.goto(`${origin}/ja`, { waitUntil: 'networkidle' })
  const frames = await navigateRecording(page, 'ja')
  expect(frames.filter((frame) => ENGLISH_HEADER.test(frame.header))).toEqual([])
  for (const frame of frames) expect(['ja', 'ko']).toContain(frame.lang)
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
})

// 东方站英文入口：本来就是英文，最终按本站规则（账号没设语言时为入口语言）
test('东方站英文入口 /en 点进应用区不受影响', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'east')
  await page.goto(`${origin}/en`, { waitUntil: 'networkidle' })
  await signUp(page)
  await page.goto(`${origin}/en`, { waitUntil: 'networkidle' })
  const frames = await navigateRecording(page, 'en')
  const final = await page.locator('html').getAttribute('lang')
  for (const frame of frames) expect(['en', final]).toContain(frame.lang)
})

// 第 1 轮审查：同站两个标签页一日一英，语言 Cookie 共用。英文标签页先进应用区（Cookie 变成 en），
// 再回日语标签页从账户菜单进应用区，全程不出现英文
test('两个标签页一日一英：从日语页进应用区全程不出现英文', async ({ context, baseURL }) => {
  test.setTimeout(150_000)
  const origin = siteOrigin(baseURL, 'east')
  const ja = await context.newPage()
  await simulateClientIp(ja)
  await ja.goto(`${origin}/ja`, { waitUntil: 'networkidle' })
  await signUp(ja)
  await ja.goto(`${origin}/ja`, { waitUntil: 'networkidle' })
  await expect(ja.locator('summary[aria-label="アカウント"]').first()).toBeVisible()
  const en = await context.newPage()
  await en.goto(`${origin}/en`, { waitUntil: 'networkidle' })
  await navigateRecording(en, 'en')
  const shared = (await context.cookies(origin)).find((c) => c.name === 'PARAGLIDE_LOCALE')
  expect(shared?.value).toBe('en')
  await ja.bringToFront()
  const frames = await navigateRecording(ja, 'ja')
  const english = frames.filter((frame) => ENGLISH_HEADER.test(frame.header))
  expect(english, JSON.stringify(english.slice(0, 1))).toEqual([])
  await expect(ja.locator('html')).toHaveAttribute('lang', 'ja')
})

// 第 1 轮审查：页头读取登录状态的接口带登录信息，所有结果都不进共享缓存
test('登录状态接口的响应一律 private, no-store（已登录与未登录）', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  await simulateClientIp(page)
  const origin = siteOrigin(baseURL, 'east')
  const viewerResponses = () => {
    const seen: { cacheControl: string; body: Promise<string> }[] = []
    page.on('response', (response) => {
      if (!new URL(response.url()).pathname.startsWith('/_serverFn/')) return
      seen.push({ cacheControl: response.headers()['cache-control'] ?? '', body: response.text() })
    })
    return async () => {
      const out: string[] = []
      for (const item of seen)
        if ((await item.body).includes('signedIn')) out.push(item.cacheControl)
      return out
    }
  }
  // 页头在水合后才读登录状态：networkidle 可能早于这次请求（2026-12-08 nightly），显式等它返回
  const viewerResponse = () =>
    page.waitForResponse(
      async (response) =>
        new URL(response.url()).pathname.startsWith('/_serverFn/') &&
        (await response.text()).includes('signedIn'),
    )
  const signedOut = viewerResponses()
  const firstViewer = viewerResponse()
  await page.goto(`${origin}/ja`, { waitUntil: 'networkidle' })
  await firstViewer
  const before = await signedOut()
  expect(before.length).toBeGreaterThan(0)
  for (const value of before) expect(value).toBe('private, no-store')
  await signUp(page)
  page.removeAllListeners('response')
  const signedIn = viewerResponses()
  const secondViewer = viewerResponse()
  await page.goto(`${origin}/ja`, { waitUntil: 'networkidle' })
  await secondViewer
  await expect(page.locator('summary[aria-label="アカウント"]').first()).toBeVisible()
  const after = await signedIn()
  expect(after.length).toBeGreaterThan(0)
  for (const value of after) expect(value).toBe('private, no-store')
})

// 第 2 轮审查：未登录访客从公开页客户端跳向应用区（会被转到登录页）时不写语言 Cookie，保持原行为
for (const { site, home, login } of [
  { site: 'east', home: '/ja', login: '/ja/login' },
  { site: 'west', home: '/es', login: '/es/login' },
] as const)
  test(`未登录从 ${site} ${home} 客户端跳向应用区：转到 ${login}，不写语言 Cookie`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(90_000)
    const origin = siteOrigin(baseURL, site)
    await page.goto(`${origin}${home}`, { waitUntil: 'networkidle' })
    await page.waitForFunction(() => '__TSR_ROUTER__' in window)
    await page.evaluate(() => {
      const router = (
        window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
      ).__TSR_ROUTER__
      void router.navigate({ href: '/app/personal' })
    })
    await page.waitForURL((url) => url.pathname === login, { timeout: 30_000 })
    const cookies = await page.context().cookies(origin)
    expect(cookies.find((cookie) => cookie.name === 'PARAGLIDE_LOCALE')).toBeUndefined()
  })
