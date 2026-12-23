import { type Browser, type BrowserContext, expect, test } from '@playwright/test'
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

/** 确认恰好有 count 个标签开着 TARGET（地址可能晚一点才登记），再全部关掉 */
async function closeTargets(browser: Browser, count: number) {
  const cdp = await browser.newBrowserCDPSession()
  const targets = async () =>
    (await cdp.send('Target.getTargets')).targetInfos.filter(({ url }) => url === TARGET)
  await expect.poll(async () => (await targets()).length).toBe(count)
  for (const { targetId } of await targets()) await cdp.send('Target.closeTarget', { targetId })
  await expect.poll(async () => (await targets()).length).toBe(0)
  await cdp.detach()
}

const MISMATCH = /当前页面应当恰好开出一个新标签/
const AMBIGUOUS = /同一上下文还有别的页面，无法确认新标签是谁开的/

const LINKS = [
  { name: '⌘／Ctrl 点击', selector: '#plain', modifiers: ['ControlOrMeta'] },
  { name: 'target=_blank', selector: '#blank', modifiers: [] },
] satisfies { name: string; selector: string; modifiers: 'ControlOrMeta'[] }[]

for (const { name, selector, modifiers } of LINKS) {
  test(`${name}：地址完全相同才通过`, async ({ context, browser }) => {
    const page = await openStart(context)
    const click = () => page.click(selector, { modifiers })
    await expectOpenedTab(page, TARGET, click)
    for (const wrong of [
      TARGET.replace('target.test', 'other.test'),
      TARGET.replace('/path', '/other'),
      TARGET.replace('a=1', 'a=2'),
    ]) {
      await expect(expectOpenedTab(page, wrong, click, 1500), wrong).rejects.toThrow(MISMATCH)
      await closeTargets(browser, 1)
    }
  })

  test(`${name}：只有无关标签打开时失败，且不关闭它`, async ({ context, browser }) => {
    const page = await openStart(context)
    const otherContext = await browser.newContext()
    const noOpener = selector === '#plain'
    try {
      for (const unrelatedContext of [context, otherContext]) {
        const unrelated = await openStart(unrelatedContext)
        const click = async () => {
          await unrelated.click(selector, { modifiers })
        }
        await expect(expectOpenedTab(page, TARGET, click, 1500)).rejects.toThrow(
          noOpener && unrelatedContext === context ? AMBIGUOUS : MISMATCH,
        )
        if (noOpener) {
          // 上面留下的标签也是别的页面，来源页面自己核对同样分不清
          await expect(expectOpenedTab(unrelated, TARGET, click, 1500)).rejects.toThrow(AMBIGUOUS)
          await closeTargets(browser, 2)
          // 只剩来源页面一个时通过：上面失败是因为归属，不是没开出来
          if (unrelatedContext === otherContext) await expectOpenedTab(unrelated, TARGET, click)
        } else {
          // 同一个标签按它自己的来源页面核对时仍然通过：上面失败是因为归属，不是没开出来
          await expectOpenedTab(unrelated, TARGET, click)
          await closeTargets(browser, 1)
        }
      }
    } finally {
      await otherContext.close()
    }
  })
}

for (const closeOther of [false, true])
  test(`自己的标签已消失、别的页面开了同一地址时报错，且不关闭它${closeOther ? '（那个页面随后关闭）' : ''}`, async ({
    context,
    browser,
  }) => {
    const page = await openStart(context)
    const other = await openStart(context)
    const click = (from: typeof page) => from.click('#plain', { modifiers: ['ControlOrMeta'] })
    const action = async () => {
      await click(page)
      await closeTargets(browser, 1)
      await click(other)
      if (closeOther) await other.close()
    }
    await expect(expectOpenedTab(page, TARGET, action, 1500)).rejects.toThrow(AMBIGUOUS)
    await closeTargets(browser, 1)
  })
