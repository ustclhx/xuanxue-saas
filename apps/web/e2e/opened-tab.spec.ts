import { type BrowserContext, expect, test } from '@playwright/test'
import { expectOpenedTab } from './opened-tab.ts'

/** expectOpenedTab 自己的回归：只认当前页面开出的、地址完全相同的标签。请求全部在用例里应答或中断，不访问网络。 */
const START = 'https://start.test/'
const TARGET = 'https://target.test/path?a=1#part'
const HTML = `<a id="plain" href="${TARGET}">plain</a><a id="blank" target="_blank" href="${TARGET}">blank</a>`

async function openStart(context: BrowserContext) {
  // 目标页的请求中断，与年度入口用例相同。⌘／Ctrl 点击跨站链接时若就地应答，Chromium 登记的地址停在 about:blank
  await context.route('https://*.test/**', (route) =>
    route.request().url() === START
      ? route.fulfill({ contentType: 'text/html', body: HTML })
      : route.abort(),
  )
  const page = await context.newPage()
  await page.goto(START)
  return page
}

const LINKS = [
  { name: '⌘／Ctrl 点击', selector: '#plain', modifiers: ['ControlOrMeta'] },
  { name: 'target=_blank', selector: '#blank', modifiers: [] },
] satisfies { name: string; selector: string; modifiers: 'ControlOrMeta'[] }[]

for (const { name, selector, modifiers } of LINKS) {
  test(`${name}：地址完全相同才通过`, async ({ context }) => {
    const page = await openStart(context)
    const click = () => page.click(selector, { modifiers })
    await expectOpenedTab(page, TARGET, click)
    for (const wrong of [
      TARGET.replace('target.test', 'other.test'),
      TARGET.replace('/path', '/other'),
      TARGET.replace('a=1', 'a=2'),
    ])
      await expect(expectOpenedTab(page, wrong, click, 1500), wrong).rejects.toThrow()
  })

  test(`${name}：只有无关标签打开时失败，且不关闭它`, async ({ context, browser }) => {
    const page = await openStart(context)
    const otherContext = await browser.newContext()
    try {
      for (const unrelated of [await openStart(context), await openStart(otherContext)]) {
        const click = async () => {
          await unrelated.click(selector, { modifiers })
        }
        await expect(expectOpenedTab(page, TARGET, click, 1500)).rejects.toThrow()
        // 同一个标签按它自己的来源页面核对时仍然通过：上面失败是因为归属，不是没开出来
        await expectOpenedTab(unrelated, TARGET, click)
        const cdp = await browser.newBrowserCDPSession()
        const { targetInfos } = await cdp.send('Target.getTargets')
        expect(targetInfos.filter(({ url }) => url === TARGET)).toHaveLength(1)
        for (const { targetId, url } of targetInfos)
          if (url === TARGET) await cdp.send('Target.closeTarget', { targetId })
        await cdp.detach()
      }
    } finally {
      await otherContext.close()
    }
  })
}
