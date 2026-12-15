import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { signedToken } from '../session-fixture.ts'

// 数据库挂起（接受连接不握手）时，首页与 /pricing 的首屏只等可选数据各自的截止时间（公告 1 秒；
// 定价目录在内存与共享缓存都没有时直接用构建快照并显示加载态，读库交给后台），整页很快返回。
// 带会话 Cookie 时根加载不读会话，模拟登录横幅在水合后自行读取，页面不陪着等。
// 开发服务器首次请求要编译模块，先各预热一次（不计时，但也不能一直挂着）。
const FAST_MS = 4000
const PAGES = ['/', '/pricing'] as const

async function timed(
  request: import('@playwright/test').APIRequestContext,
  path: string,
  cookie?: string,
) {
  const started = Date.now()
  const response = await request.get(path, {
    headers: cookie ? { cookie } : {},
    timeout: 30_000,
  })
  return { response, elapsed: Date.now() - started }
}

test.describe('数据库挂起时公开页不被根布局拖住', () => {
  test.beforeAll(async ({ request }) => {
    for (const path of PAGES) await request.get(path, { timeout: 120_000 })
  })

  for (const path of PAGES) {
    test(`匿名访问 ${path} 很快返回`, async ({ request }) => {
      const { response, elapsed } = await timed(request, path)
      expect(response.status()).toBe(200)
      expect(elapsed).toBeLessThan(FAST_MS)
    })

    test(`带会话 Cookie 访问 ${path} 也不等会话与模拟登录读取`, async ({ request }) => {
      // 签名有效的随机令牌：会话读取会真正去查（挂起的）数据库
      const token = await signedToken(randomUUID().replaceAll('-', ''))
      const { response, elapsed } = await timed(request, path, `better-auth.session_token=${token}`)
      expect(response.status()).toBe(200)
      expect(elapsed).toBeLessThan(FAST_MS)
    })
  }
})
