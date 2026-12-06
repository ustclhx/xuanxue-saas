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

/** 页内跳转进应用区，逐帧与每次变动记录顶栏文字与 <html lang>，直到落在空间页且网络空闲 */
async function navigateRecording(page: Page) {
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
    const router = (
      window as unknown as { __TSR_ROUTER__: { navigate(o: { href: string }): Promise<void> } }
    ).__TSR_ROUTER__
    void router.navigate({ href: '/app' })
  })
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
    await page.waitForFunction(() => '__TSR_ROUTER__' in window)
    const frames = await navigateRecording(page)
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
  await page.waitForFunction(() => '__TSR_ROUTER__' in window)
  const frames = await navigateRecording(page)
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
  await page.waitForFunction(() => '__TSR_ROUTER__' in window)
  const frames = await navigateRecording(page)
  const final = await page.locator('html').getAttribute('lang')
  for (const frame of frames) expect(['en', final]).toContain(frame.lang)
})
