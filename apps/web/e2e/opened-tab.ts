import { expect, type Page } from '@playwright/test'

/**
 * 执行 `action`，确认 `page` 恰好开出一个新标签、地址与 `expected` 完全相同（来源站、路径、参数、片段），再关掉它。
 *
 * 不用 Playwright 的 `page` / `popup` 事件：它要等新标签的首次导航提交后才触发，而 Chromium 偶尔漏发这条提交消息
 * （标签已开、请求已发，Page.frameNavigated 不来；2026-12-23 本地几百次里 1 次），事件就永远等不到。
 * 这里直接看浏览器登记的标签，标签一开就有，不依赖那条消息。
 *
 * 登记表包含整个浏览器的标签，所以只认同一上下文里由 `page` 开出的：`target="_blank"` 与 window.open 看 openerId；
 * Ctrl／⌘ 点击和中键点击没有 openerId，只在同一上下文除它之外只有 `page` 时，看 `page` 自己有没有请求在新标签打开
 * 这个地址；还有别的页面（执行期间出现过也算）就分不清是谁开的，直接报错。其他标签不算数，也不关。
 * 用 Ctrl／⌘ 或中键点跨站链接时，不要在用例里就地应答目标页（改为中断）：否则登记的地址停在 about:blank，这里会报失败。
 */
export async function expectOpenedTab(
  page: Page,
  expected: string,
  action: () => Promise<unknown>,
  timeout = 10_000,
) {
  const browser = page.context().browser()
  if (!browser) throw new Error('新标签检查需要由 Playwright 启动的浏览器')
  const cdp = await browser.newBrowserCDPSession()
  const source = await page.context().newCDPSession(page)
  try {
    const requested = new Set<string>()
    source.on('Page.frameRequestedNavigation', ({ url, disposition }) => {
      if (disposition === 'newTab') requested.add(url)
    })
    await source.send('Page.enable')
    const { targetInfo: self } = await source.send('Target.getTargetInfo')
    const tabs = async () => (await cdp.send('Target.getTargets')).targetInfos
    const before = new Set((await tabs()).map(({ targetId }) => targetId))
    // 同一上下文里 action 之前就在、或期间出现过的全部页面；中途关掉的也留着
    const pages = new Set<string>()
    cdp.on('Target.targetCreated', ({ targetInfo: { targetId, type, browserContextId } }) => {
      if (type === 'page' && browserContextId === self.browserContextId) pages.add(targetId)
    })
    await cdp.send('Target.setDiscoverTargets', { discover: true })
    await action()
    let opened: Awaited<ReturnType<typeof tabs>> = []
    await expect
      .poll(
        async () => {
          const added = (await tabs()).filter(
            ({ targetId, type, browserContextId }) =>
              type === 'page' &&
              !before.has(targetId) &&
              browserContextId === self.browserContextId,
          )
          for (const { targetId, openerId } of added)
            if (!openerId && [...pages].some((id) => id !== targetId && id !== self.targetId))
              throw new Error('同一上下文还有别的页面，无法确认新标签是谁开的')
          opened = added.filter(({ openerId, url }) =>
            openerId ? openerId === self.targetId : requested.has(url),
          )
          return opened.map(({ url }) => url)
        },
        { message: '当前页面应当恰好开出一个新标签，地址与预期完全相同', timeout },
      )
      .toEqual([new URL(expected).href])
    for (const { targetId } of opened) await cdp.send('Target.closeTarget', { targetId })
    // closeTarget 不等标签真正消失；留着会被下一次检查当成别的页面
    const closed = new Set(opened.map(({ targetId }) => targetId))
    await expect
      .poll(async () => (await tabs()).some(({ targetId }) => closed.has(targetId)))
      .toBe(false)
  } finally {
    await source.detach()
    await cdp.detach()
  }
}
