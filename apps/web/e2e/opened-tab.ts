import { expect, type Page } from '@playwright/test'

/**
 * 执行 `action`，等它开出新标签，关掉后返回新标签要打开的地址。
 *
 * 不用 Playwright 的 `page` / `popup` 事件：它要等新标签的首次导航提交后才触发，而 Chromium 偶尔漏发这条提交消息
 * （标签已开、请求已发，Page.frameNavigated 不来；2026-12-23 本地几百次里 1 次），事件就永远等不到。
 * 这里直接看浏览器登记的标签，标签一开就有，不依赖那条消息。
 */
export async function openedTab(page: Page, action: () => Promise<unknown>) {
  const browser = page.context().browser()
  if (!browser) throw new Error('新标签检查需要由 Playwright 启动的浏览器')
  const cdp = await browser.newBrowserCDPSession()
  try {
    const tabs = async () =>
      (await cdp.send('Target.getTargets')).targetInfos.filter(({ type }) => type === 'page')
    const before = new Set((await tabs()).map(({ targetId }) => targetId))
    await action()
    let opened: Awaited<ReturnType<typeof tabs>> = []
    await expect
      .poll(
        async () => {
          opened = (await tabs()).filter(({ targetId }) => !before.has(targetId))
          return opened.map(({ url }) => /^https?:/.test(url))
        },
        { message: '应当恰好开出一个新标签', timeout: 10_000 },
      )
      .toEqual([true])
    const [tab] = opened
    if (!tab) throw new Error('没有开出新标签')
    await cdp.send('Target.closeTarget', { targetId: tab.targetId })
    return tab.url
  } finally {
    await cdp.detach()
  }
}
