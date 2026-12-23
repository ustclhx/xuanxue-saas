import { errors, expect, test } from '@playwright/test'
import { readShareFragment } from '../src/features/tools/share.ts'
import { signedInVisitor } from './session-fixture.ts'

// 合并前冒烟（playwright.smoke.config.ts）：外部构造的 unlock 链接只恢复输入、不自动扣费。
// 自动继续只在本标签页 sessionStorage 有同令牌的待办（访客自己点过解锁）时触发；这里用已登录、积分充足的访客
// 打开伪造链接——逻辑一旦放宽就会直接生成并扣费，因此断言生成接口一次都没被调用。
// 不经注册页：会话直接写库并签好 Cookie（session-fixture.ts），只依赖冒烟准备好的详批模型与积分包（smoke-setup.ts）。
// 完整流程（旧首页地址跳转、登录后的行为）见 reading-unlock.spec.ts 同名用例。

const TOOL = '/life-path-number'

test('外部构造的 unlock 链接：已登录且积分充足也只恢复输入，不调用生成接口', async ({
  page,
  context,
  baseURL,
}) => {
  await signedInVisitor(context, new URL(baseURL ?? 'http://localhost:3000').origin, {
    credits: 100,
  })
  expect('故意失败，验证总检查').toBe('')
  let posted = 0
  await page.route(
    (url) => url.pathname === '/api/readings',
    (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      posted++
      return route.abort()
    },
  )
  const body = Buffer.from(
    JSON.stringify({
      v: 1,
      kind: 'numerology-full',
      share: { date: '1990-02-03' },
      returnTo: TOOL,
      exp: Date.now() + 60_000,
    }),
  ).toString('base64url')
  await page.goto(`${TOOL}?unlock=${body}.forged`)

  // 样例卡也可能显示相同的生命灵数，从复现结果的分享链接核对完整日期
  const result = page.locator('#life-path-result')
  await expect(result.getByRole('button', { name: 'Copy share link' })).toBeVisible()
  const shareField = result.getByLabel('Share link')
  await expect(shareField).toHaveValue(/#r=./)
  const shareUrl = new URL(await shareField.inputValue())
  expect(readShareFragment(shareUrl.hash)?.date).toBe('1990-02-03')
  await expect(result.getByRole('heading', { level: 2, name: 'Life Path 6' })).toBeVisible()
  // 等回跳参数清除、已登录报价可用后，再观察一秒以捕捉延迟发出的生成请求
  await expect(page).toHaveURL((url) => url.pathname === TOOL && url.search === '')
  const card = page.getByTestId('reading-unlock')
  await expect(card.getByRole('button', { name: /^AI reading · \d+ credits$/ })).toBeEnabled()
  await expect(card).not.toContainText('Sign in to continue')
  await expect(
    page.waitForRequest(
      (request) =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/readings',
      { timeout: 1_000 },
    ),
    '外部链接不得延迟发出生成请求',
  ).rejects.toBeInstanceOf(errors.TimeoutError)
  expect(posted, '外部链接不得自动生成').toBe(0)
})
