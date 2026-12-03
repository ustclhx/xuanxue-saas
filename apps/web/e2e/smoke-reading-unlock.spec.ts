import { expect, test } from '@playwright/test'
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
  let posted = 0
  await page.route('**/api/readings', (route) => {
    posted++
    return route.abort()
  })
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

  // 结果按令牌中的日期复现：1990-02-03 → 生命灵数 6。结果区在计算前显示样例卡，只看数字不够：
  // 复现的结果带分享按钮（样例卡没有），计算步骤里是 1990
  const result = page.locator('#life-path-result')
  await expect(result.getByRole('button', { name: 'Copy share link' })).toBeVisible()
  await expect(result).toContainText('1990')
  await expect(result.getByRole('heading', { level: 2, name: 'Life Path 6' })).toBeVisible()
  // 报价加载完成、显示「AI 详批」按钮：自动继续的判断（挂载时）早已做完。访客确实是已登录状态（没有登录提示）
  const card = page.getByTestId('reading-unlock')
  await expect(card.getByRole('button', { name: /^AI reading · \d+ credits$/ })).toBeEnabled()
  await expect(card).not.toContainText('Sign in to continue')
  expect(posted, '外部链接不得自动生成').toBe(0)
})
