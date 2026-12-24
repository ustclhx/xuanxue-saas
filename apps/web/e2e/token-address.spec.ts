import type { Page } from '@playwright/test'
import { message } from './fixtures.ts'
import {
  EAST,
  expect,
  expectClean,
  gate,
  hide,
  holdHydration,
  hydrated,
  INVITE,
  LOCAL_ANSWER,
  leave,
  markDocument,
  NESTED,
  navigate,
  navigateToPricing,
  RESET,
  SHARE,
  sameDocument,
  servePrerendered,
  setup,
  TOKEN,
  test,
  UNLOCK,
  WEST,
} from './token-address/page.ts'
import { stubTurnstile } from './turnstile.ts'

// 由 playwright.token-address.config.ts 运行（开发服务器里打开了 Clarity）；公共步骤与说明见 token-address/page.ts

/** Cloudflare 与 Clarity 已收到的上报条数 */
const counts = async (all: () => Promise<string>) => {
  const text = await all()
  return {
    cloudflare: text.match(/"location"/g)?.length ?? 0,
    clarity: text.match(/"clarity"/g)?.length ?? 0,
  }
}

/**
 * 已到带令牌的地址（文档先用 markDocument 做过记号）：停留、页面隐藏、站内跳到普通页后，两家都没有新上报，始终是同一份文档；
 * 整页打开普通页后两家恢复上报。
 */
async function expectStoppedUntilFullLoad(page: Page, all: () => Promise<string>) {
  // 到达之前已经发出的几条先收完，再停留到远超 Clarity 的重启与上报间隔
  await page.waitForTimeout(300)
  const before = await counts(all)
  await hide(page)
  await page.waitForTimeout(1500)
  expect(await counts(all)).toEqual(before)
  await navigateToPricing(page)
  await hide(page)
  await page.waitForTimeout(1500)
  expect(await counts(all)).toEqual(before)
  expect(await sameDocument(page)).toBe(true)

  await page.goto(`${WEST}/pricing`)
  await hydrated(page)
  expect(await sameDocument(page)).toBe(false)
  await expect.poll(async () => (await counts(all)).cloudflare).toBeGreaterThan(before.cloudflare)
  await expect.poll(async () => (await counts(all)).clarity).toBeGreaterThan(before.clarity)
  expectClean(await all())
}

// 刚启动的开发服务器要现场编译第一页的几百个模块，机器忙时超过 30 秒，不是页面水合慢。编译放在用例计时之外，用例里的水合时限不变
test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000)
  const page = await browser.newPage()
  await page.goto(SHARE)
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached', timeout: 240_000 })
  await page.close()
})

for (const [name, address] of [
  ['分享页', SHARE],
  ['重置密码页', RESET],
] as const)
  test(`直接打开${name}：不加载 Cloudflare 与 Clarity，之后的上报、来源与首触都不带令牌`, async ({
    page,
    context,
  }) => {
    const { script, clarity, all } = await setup(page)
    const response = await page.goto(`${WEST}${address}`)
    expect(response?.headers()['referrer-policy']).toBe('strict-origin')
    const html = await response?.text()
    expect(html).not.toContain('data-cf-beacon')
    await hydrated(page)
    await expect.poll(all).toContain('"n":"pageview"')
    const touch = (await context.cookies()).find((cookie) => cookie.name === 'xuanxue_ft')?.value
    expect(touch).toBeTruthy()
    expect(touch).not.toContain(TOKEN)

    // 站内跳走：这份文档不补脚本；服务端函数仍带完整来源，语言判断不受影响
    const serverFns: (string | undefined)[] = []
    page.on('request', async (request) => {
      if (request.url().includes('/_serverFn/'))
        serverFns.push((await request.allHeaders()).referer)
    })
    await navigateToPricing(page)
    await expect.poll(() => serverFns.length).toBeGreaterThan(0)
    for (const referer of serverFns) expect(new URL(referer ?? '').pathname).not.toBe('/')
    expect(script.requests).toBe(0)
    expect(clarity.requests).toBe(0)

    // 回到带令牌的页面，从那里整页打开普通页面：脚本照常一个、照常上报，来源只有域名
    await page.goto(`${WEST}${address}`)
    await hydrated(page)
    await page.evaluate(() => window.location.assign('/privacy'))
    await page.waitForURL('**/privacy')
    await hydrated(page)
    expect(script.requests).toBe(1)
    await expect.poll(all).toMatch(/"location":"[^"]*\/privacy"/)
    await expect.poll(all).toMatch(/"clarity":"start","at":"[^"]*\/privacy"/)
    await expect.poll(all).toMatch(/"u":"[^"]*\/privacy"/)
    expect(await page.evaluate(() => document.referrer)).toBe(`${WEST}/`)
    expectClean(await all())
  })

/** 站内后退都要求同一份历史：先从带令牌的页面站内跳到定价页，刷新它（新文档），再后退 */
for (const [name, address] of [
  ['分享页', SHARE],
  ['重置密码页', RESET],
  ['套着邀请的登录页', NESTED],
] as const)
  test(`普通页刷新后、水合前后退到${name}，再点旧正文里的链接：下一页的来源与上报都不带令牌`, async ({
    page,
  }) => {
    const { all } = await setup(page)
    await page.goto(`${WEST}${address}`)
    await hydrated(page)
    await navigateToPricing(page)

    const download = gate()
    await holdHydration(page, download.opened)
    await page.reload({ waitUntil: 'commit' })
    const link = page.locator('footer a[href$="/privacy"]')
    await expect(link).toBeAttached({ timeout: 30_000 })
    const popped = page.waitForEvent('console', (message) => message.text() === 'e2e-popstate')
    await page.evaluate(() => history.back())
    await popped
    expect(page.url()).toBe(`${WEST}${address}`)
    await expect(page.locator('html[data-hydrated]')).toHaveCount(0)
    await link.evaluate((element: HTMLAnchorElement) => element.click())
    await page.waitForURL('**/privacy', { waitUntil: 'commit' })
    download.open()
    await hydrated(page)
    expect(await page.evaluate(() => document.referrer)).toBe(`${WEST}/`)
    for (const report of [
      /"u":"[^"]*\/privacy"/,
      /"location":"[^"]*\/privacy"/,
      /"clarity":"start","at":"[^"]*\/privacy"/,
    ])
      await expect.poll(all).toMatch(report)
    expectClean(await all())
  })

for (const [name, stage] of [
  ['水合前后退，Cloudflare 脚本还在下载', 'hydrating'],
  ['Clarity 还在下载', 'clarity-loading'],
  ['两家脚本都已启动', 'started'],
] as const)
  test(`普通页刷新后后退到分享页，${name}：不重载，当场停住，离开后也不恢复，整页打开普通页才恢复`, async ({
    page,
  }) => {
    const { script, clarity, all } = await setup(page)
    await page.goto(`${WEST}${SHARE}`)
    await hydrated(page)
    await navigateToPricing(page)
    expect(script.requests).toBe(0)

    const download = gate()
    if (stage === 'hydrating') {
      script.hold = download.opened
      await holdHydration(page, download.opened)
    }
    if (stage === 'clarity-loading') clarity.hold = download.opened
    await page.reload({ waitUntil: 'commit' })
    await expect.poll(() => script.requests, { timeout: 30_000 }).toBe(1)
    if (stage !== 'hydrating') {
      await hydrated(page)
      await expect.poll(all).toMatch(/"location":"[^"]*\/pricing"/)
      await expect.poll(() => clarity.requests).toBe(1)
    }
    if (stage === 'started')
      await expect.poll(all).toMatch(/"clarity":"start","at":"[^"]*\/pricing"/)

    await markDocument(page)
    const popped = page.waitForEvent('console', (message) => message.text() === 'e2e-popstate')
    await page.evaluate(() => history.back())
    await popped
    expect(page.url()).toContain(TOKEN)
    if (stage === 'hydrating') await expect(page.locator('html[data-hydrated]')).toHaveCount(0)
    download.open()
    await expect(page.locator('[data-share-page]')).toBeVisible({ timeout: 30_000 })
    await hydrated(page)
    await expectStoppedUntilFullLoad(page, all)
  })

test('脚本已启动的普通页，站内只把查询参数换成带令牌的：不重载，当场停住，整页打开普通页才恢复', async ({
  page,
}) => {
  const { all } = await setup(page)
  await page.goto(`${WEST}/pricing`)
  await hydrated(page)
  await expect.poll(all).toMatch(/"location":"[^"]*\/pricing"/)
  await expect.poll(all).toMatch(/"clarity":"start","at":"[^"]*\/pricing"/)
  await markDocument(page)
  await navigate(page, `/pricing?token=${TOKEN}`)
  expect(page.url()).toContain(TOKEN)
  await expectStoppedUntilFullLoad(page, all)
})

test('普通页带着 ?token= 打开（预渲染页的 HTML 里有脚本）：守门代码拦住上报，不重载', async ({
  page,
}) => {
  const { script, all } = await setup(page)
  let documents = 0
  page.on('request', (request) => {
    if (request.isNavigationRequest()) documents += 1
  })
  // 开发服务器不出预渲染页：用不带参数的首页 HTML 应答，与线上静态资源不看查询参数一致
  await servePrerendered(page, `${WEST}/?token=${TOKEN}`)
  await page.goto(`${WEST}/?token=${TOKEN}`)
  await hydrated(page)
  expect(script.requests).toBe(1)
  await expect.poll(all).toContain('"n":"pageview"')
  await hide(page)
  expect(await all()).not.toContain('"location"')
  expectClean(await all())
  expect(documents).toBe(1)
})

test('普通页快速后退到分享页又前进、停在原页：Clarity 停掉，不再上报，也不积压记录', async ({
  page,
}) => {
  const { all } = await setup(page)
  await page.goto(`${WEST}${SHARE}`)
  await hydrated(page)
  await navigateToPricing(page)
  await page.reload()
  await hydrated(page)
  await expect.poll(all).toMatch(/"clarity":"more","at":"[^"]*\/pricing"/)
  const state = () =>
    page.evaluate(
      () => (window as unknown as { __clarityState: { active: boolean } }).__clarityState,
    )
  expect((await state()).active).toBe(true)
  // 在同一次 popstate 里就前进，页面来不及渲染分享页
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        addEventListener(
          'popstate',
          () => {
            addEventListener('popstate', () => resolve(), { once: true })
            history.forward()
          },
          { once: true },
        )
        history.back()
      }),
  )
  expect(new URL(page.url()).pathname).toBe('/pricing')
  // 已经发出的几条先收完，再停留到远超 Clarity 的重启与上报间隔
  await page.waitForTimeout(300)
  const count = async () => (await all()).match(/"clarity"/g)?.length
  const before = await count()
  await page.waitForTimeout(1500)
  expect(await state()).toEqual({ active: false, pending: 0 })
  expect(await count()).toBe(before)
  expectClean(await all())
})

for (const [name, address, api, account] of [
  ['重置密码页', RESET, 'reset-password', {}],
  ['套着邀请的登录页', NESTED, 'sign-in/email', { email: 'e2e@example.com' }],
  [
    '套着邀请的注册页',
    NESTED.replace('/login', '/register'),
    'sign-up/email',
    { name: 'E2E', email: 'e2e@example.com' },
  ],
] as const)
  test(`两家脚本已启动后后退到${name}：不重载，表单立即可填，内容保留并可提交，之后仍不上报`, async ({
    page,
  }) => {
    const { all } = await setup(page)
    await stubTurnstile(page)
    // 提交到此为止，不改数据库；登录与注册返回失败，停在原页
    let posted = ''
    await page.route(`**/api/auth/${api}`, async (route) => {
      posted = route.request().postData() ?? ''
      await route.fulfill(
        address === RESET
          ? { headers: LOCAL_ANSWER, json: { status: true } }
          : {
              headers: LOCAL_ANSWER,
              status: 400,
              json: { code: 'E2E_REJECTED', message: 'rejected' },
            },
      )
    })
    await page.goto(`${WEST}${address}`)
    await hydrated(page)
    await navigateToPricing(page)
    await page.reload()
    await hydrated(page)
    await expect.poll(all).toMatch(/"location":"[^"]*\/pricing"/)
    await expect.poll(all).toMatch(/"clarity":"start","at":"[^"]*\/pricing"/)

    await markDocument(page)
    await page.evaluate(() => history.back())
    const passwords = page.locator('form input[type="password"]')
    await expect(passwords.first()).toBeVisible()
    for (const [field, value] of Object.entries(account))
      await page.locator(`form input[name="${field}"]`).fill(value)
    for (const field of await passwords.all()) {
      await field.click()
      await page.keyboard.type('synthetic-input-1')
    }
    await page.waitForTimeout(1500)
    for (const field of await passwords.all()) await expect(field).toHaveValue('synthetic-input-1')
    await page.locator('form button[type="submit"]').click()
    await expect.poll(() => posted).not.toBe('')
    expect(JSON.parse(posted)).toMatchObject(
      address === RESET
        ? { newPassword: 'synthetic-input-1', token: TOKEN }
        : { ...account, password: 'synthetic-input-1' },
    )
    if (address === RESET)
      await expect(
        page.getByText(message('auth_your_password_has_been_updated_other_signed_in')),
      ).toBeVisible()
    await expectStoppedUntilFullLoad(page, all)
  })

/** 来源里不能有的几种地址，两站各语言；西方站重置密码页在合并前冒烟（token-address-smoke.spec.ts）另测一遍真实点击 */
for (const [name, origin, address] of [
  ['西方站重置密码', WEST, RESET],
  ['东方站重置密码', EAST, RESET],
  ['东方站繁中重置密码', EAST, `/zh-hant${RESET}`],
  ['邀请页', WEST, INVITE],
  ['登录页套着邀请', WEST, NESTED],
  ['解锁回跳', WEST, UNLOCK],
  ['分享页', WEST, SHARE],
] as const)
  test(`${name}：水合前后整页离开，下一页的来源都只有域名`, async ({ page }) => {
    const { all } = await setup(page)
    const next = `${address.startsWith('/zh-hant') ? '/zh-hant' : ''}/faq`
    const restore = await servePrerendered(page, `${origin}${address}`, { unhydrated: true })
    await page.goto(`${origin}${address}`)
    expect(await leave(page, next)).toBe(`${origin}/`)
    await restore()

    await page.goto(`${origin}${address}`)
    // 解锁卡水合后会自己清掉 ?unlock=，清掉之前离开也要干净
    await page.waitForFunction(() => '__TSR_ROUTER__' in window, undefined, { timeout: 60_000 })
    expect(await leave(page, next)).toBe(`${origin}/`)
    await hydrated(page)
    await expect.poll(all).toContain('"n":"pageview"')
    expectClean(await all())
  })

test('工具页带着 ?unlock= 打开：Cloudflare 与 Clarity 都不上报，参数清掉后也不恢复', async ({
  page,
}) => {
  const { all } = await setup(page)
  await page.goto(`${WEST}${UNLOCK}`)
  await hydrated(page)
  await expect.poll(all).toContain('"n":"pageview"')
  await hide(page)
  // 合成令牌解不开，解锁卡不会挂载；这里做和它相同的清理（features/readings/unlock-card.tsx）
  await page.evaluate(() => {
    const url = new URL(location.href)
    url.searchParams.delete('unlock')
    history.replaceState(history.state, '', url)
  })
  expect(page.url()).not.toContain(TOKEN)
  await hide(page)
  await page.waitForTimeout(1500)
  expect(await counts(all)).toEqual({ cloudflare: 0, clarity: 0 })
  expectClean(await all())
})
