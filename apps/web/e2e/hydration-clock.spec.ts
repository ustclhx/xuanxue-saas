import { expect, test } from '@playwright/test'

/**
 * 旧 HTML 跨年、跨月后水合不报错：服务端按当天渲染（等同于去年构建的预渲染页），
 * 浏览器时钟停在下一年的元旦或 3 月 1 日（洛杉矶时间）。页脚版权年份、首页季节位与「新」小标都取构建日期，
 * 首帧与服务端输出一致；访客本地日期只在水合后的 effect 里使用。
 * 控制台 error 与未捕获异常都必须为零（不只水合错误），观察 10 秒以上。
 * 唯一例外是 React 开发版才有的 use() 告警：冒烟跑在 vite dev 上，不改时钟时主分支同样出现，生产版 React 不输出告警。
 */
test.use({ timezoneId: 'America/Los_Angeles' })

const DEV_ONLY = /This library called use\(\) to suspend in a previous render/
// 第三方统计脚本不发真实请求，返回空脚本（中断请求会在控制台留下资源加载失败）
const THIRD_PARTY = /static\.cloudflareinsights\.com|stats\.ganjiday\.com|plausible|pvuv\.ai/

// 冒烟配置把构建日期固定在季节窗口内（playwright.smoke.config.ts），页脚年份随它
const NEXT_YEAR = Number((process.env.BUILD_DATE ?? new Date().toISOString()).slice(0, 4)) + 1
const CLOCKS = [
  ['跨年', `${NEXT_YEAR}-01-01T00:00:30-08:00`],
  ['跨月', `${NEXT_YEAR}-03-01T00:00:30-08:00`],
] as const

const PAGES = [
  ['localhost', '/'],
  ['localhost', '/es'],
  ['localhost', '/zodiac-compatibility'],
  ['east.localhost', '/ko'],
  ['east.localhost', '/zh-hant'],
] as const

// 两站分别计时，避免五个页面并发下载开发模块，挤掉水合后完整的 10 秒观察期。
for (const [label, time] of CLOCKS)
  for (const host of ['localhost', 'east.localhost'])
    test(`旧 HTML ${label}后首页与页脚水合无报错（${time}，${host}）`, async ({
      context,
      baseURL,
    }) => {
      const base = new URL(baseURL ?? 'http://localhost:3000')
      await context.route(THIRD_PARTY, (route) =>
        route.fulfill({ status: 200, contentType: 'text/javascript', body: '' }),
      )
      await context.clock.setFixedTime(new Date(time))
      const open = async ([host, path]: (typeof PAGES)[number]) => {
        const page = await context.newPage()
        const url = `${base.protocol}//${host}:${base.port}${path}`
        const errors: string[] = []
        page.on('pageerror', (error) => errors.push(`pageerror: ${error.message.slice(0, 300)}`))
        page.on('console', (message) => {
          if (message.type() === 'error' && !DEV_ONLY.test(message.text()))
            errors.push(`console: ${message.text().slice(0, 300)}`)
        })
        // 控制台的「Failed to load resource」不带地址：另记出错响应的方法、地址与响应体开头，失败时一并打印
        page.on('response', async (response) => {
          if (response.status() < 400) return
          const body = await response.text().catch(() => '')
          errors.push(
            `response ${response.status()}: ${response.request().method()} ${response.url()} ${body.slice(0, 500)}`,
          )
        })
        const response = await page.goto(url, { waitUntil: 'load' })
        expect(response?.status(), url).toBe(200)
        await expect
          .poll(
            () =>
              page.evaluate(() => {
                const main = document.querySelector('main')
                return !!main && Object.keys(main).some((key) => key.startsWith('__reactFiber'))
              }),
            { timeout: 30_000 },
          )
          .toBe(true)
        return { page, url, errors }
      }
      // 先单独打开第一页并等它的后台请求（页头的访客读取服务端函数）全部返回，再同时打开其余各页。
      // 冒烟跑在 vite dev 上，服务端函数模块在第一次调用时才加载；几页同时第一次调用同一个服务端函数时，
      // Vite 模块运行器可能把还没执行完的模块交给后到的请求（vite module-runner cachedRequest 的循环引用判断），
      // 框架取到的函数为空，返回 500「Cannot read properties of undefined (reading 'method')」。
      // 生产构建的服务端函数是打包好的静态模块，不经这条路径，与时钟无关（跨月用例在模块已加载后从不出现）。
      const pages = PAGES.filter(([domain]) => domain === host)
      const [initial, ...rest] = pages
      if (!initial) throw new Error(`No hydration pages configured for ${host}`)
      const first = await open(initial)
      await first.page.waitForLoadState('networkidle')
      // 其余各页同时打开、一起观察 10 秒：冒烟总时限有限，不逐页等待
      const opened = [first, ...(await Promise.all(rest.map(open)))]
      await first.page.waitForTimeout(10_000)
      for (const { page, url, errors } of opened) {
        // 页脚仍是服务端输出的构建年份，没有被首帧改写
        await expect(page.locator('footer').getByText(`© ${NEXT_YEAR - 1}`), url).toBeVisible()
        expect(errors, `${label} ${url}`).toEqual([])
      }
    })
