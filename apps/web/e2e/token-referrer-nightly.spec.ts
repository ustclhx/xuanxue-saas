import {
  ADDRESSES,
  expect,
  expectClean,
  hydrated,
  leave,
  navigate,
  serveUnhydrated,
  setup,
  test,
} from './token-referrer.ts'

// 默认配置的用例，由每周全量运行，不进合并前冒烟（公共步骤与说明见 token-referrer.ts）
const WEST = 'https://arcanumber.com'
const EAST = 'https://ganjiday.com'

let unproxied: string[] = []
test.beforeEach(async ({ proxySite }) => {
  test.setTimeout(150_000)
  unproxied = []
  await proxySite('arcanumber.com', unproxied)
  await proxySite('ganjiday.com', unproxied)
})
test.afterEach(() => {
  expect(unproxied, '站点请求必须经本地代理，不能直连生产').toEqual([])
})

for (const [name, origin, address] of [
  ['东方站繁中重置密码', EAST, ADDRESSES.localized],
  ['接受邀请', WEST, ADDRESSES.invitation],
  ['登录页嵌套回跳', WEST, ADDRESSES.nested],
  ['解锁回跳', WEST, ADDRESSES.unlock],
  ['分享页', WEST, ADDRESSES.share],
] as const)
  test(`${name}：水合前后离开，下一页的来源都只有域名`, async ({ page }) => {
    const { reports, referrers } = await setup(page)
    const restore = await serveUnhydrated(page, `${origin}${address}`)
    await page.goto(`${origin}${address}`)
    await leave(
      page,
      `${new URL(page.url()).pathname.startsWith('/zh-hant') ? '/zh-hant' : ''}/faq`,
    )
    expect(await referrers()).toEqual(['', `${origin}/`])
    await restore()

    await page.goto(`${origin}${address}`)
    // 解锁卡水合后会自己清掉 ?unlock=，清掉之前离开也要干净
    await page.waitForFunction(() => '__TSR_ROUTER__' in window, undefined, { timeout: 60_000 })
    await leave(page)
    expectClean([...reports, ...(await referrers())])
  })

test('站内跳进带令牌的地址再整页离开，来源只有域名；跳走后恢复默认；服务端函数仍带完整来源', async ({
  page,
}) => {
  const { reports, referrers } = await setup(page)
  await page.goto(`${WEST}/pricing`)
  await hydrated(page)
  await navigate(page, ADDRESSES.reset)
  const serverFns: string[] = []
  page.on('request', async (request) => {
    if (request.url().includes('/_serverFn/'))
      serverFns.push((await request.allHeaders()).referer ?? '')
  })
  await navigate(page, ADDRESSES.nested)
  await expect.poll(() => serverFns.length).toBeGreaterThan(0)
  for (const referer of serverFns) expect(new URL(referer).pathname).not.toBe('/')
  await leave(page)
  expect((await referrers()).at(-1)).toBe(`${WEST}/`)

  await page.goto(`${WEST}${ADDRESSES.reset}`)
  await hydrated(page)
  await navigate(page, '/pricing')
  await leave(page)
  expect((await referrers()).at(-1)).toBe(`${WEST}/pricing`)
  expectClean([...reports, ...(await referrers())])
})

test('普通页刷新后水合前后退到带令牌的地址：离开与重载的来源都没有令牌', async ({ page }) => {
  const { reports, referrers } = await setup(page)
  await page.goto(`${WEST}${ADDRESSES.reset}`)
  await hydrated(page)
  await navigate(page, '/pricing')
  // 刷新得到停在水合前的新文档，再后退（同一份文档，地址变成带令牌的）
  await page.route(/\.(?:tsx?|js|mjs)(?:\?|$)|\/@/, (route) => route.abort())
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.evaluate(() => history.back())
  await expect.poll(() => page.url()).toContain('token=')
  await leave(page)
  expect((await referrers()).at(-1)).toBe(`${WEST}/`)
  expectClean([...reports, ...(await referrers())])
})
