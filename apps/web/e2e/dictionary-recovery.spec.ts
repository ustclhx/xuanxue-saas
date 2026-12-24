import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import { expect, type Page, test } from '@playwright/test'
import { build, type Rolldown } from 'vite'
import { localeSplit } from '../scripts/locale-split.ts'
import { assetRecoveryScript } from '../src/features/routing/asset-recovery.ts'
import { tarotIndexSeo } from '../src/features/tools/tarot/meaning-routes.ts'

/**
 * 拆分语言的字典取不到时（client.tsx、features/i18n/split-messages.ts）：用真实入口、真实拆分插件与真实西语文案表
 * 单独打一个小包，只把路由应用换成一页标题加按钮。开发服务器不拆分字典，测不到这里。
 */
const YEAR = 'public, max-age=31536000, immutable'
const file = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const TITLE = tarotIndexSeo('es').title

const assets = new Map<string, string>()
let entry = ''
let dictionary = ''

test.beforeAll(async () => {
  const result = (await build({
    configFile: false,
    logLevel: 'error',
    root: file('..'),
    base: '/',
    publicDir: false,
    resolve: { alias: { '@tanstack/react-start/client': file('./dictionary-start-client.tsx') } },
    plugins: [
      localeSplit({
        locales: ['es'],
        paraglideDir: file('../src/paraglide'),
        runtimeFile: file('../src/features/i18n/split-messages.ts'),
      }),
    ],
    build: {
      write: false,
      modulePreload: false,
      rolldownOptions: { input: file('../src/client.tsx') },
    },
  })) as Rolldown.RolldownOutput
  for (const chunk of result.output) {
    if (chunk.type !== 'chunk') continue
    assets.set(`/${chunk.fileName}`, chunk.code)
    if (chunk.isEntry) entry = `/${chunk.fileName}`
    else if (chunk.code.includes(TITLE)) dictionary = `/${chunk.fileName}`
  }
  expect(dictionary, '西语标题应在单独的字典分包里').not.toBe('')
})

/** 打开西语页面；字典先返回 failures 次 404，cache404 为 404 的缓存头 */
async function site(
  page: Page,
  failures: number,
  cache404: string,
  run: (origin: string, visits: () => number) => Promise<void>,
) {
  let visits = 0
  let left = failures
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname
    const code = assets.get(path)
    if (code === undefined) {
      if (path.startsWith('/es/')) visits++
      response
        .setHeader('content-type', 'text/html; charset=utf-8')
        .setHeader('cache-control', 'no-store')
        .end(
          path === '/warm'
            ? `<script type="module">import('${dictionary}').catch(()=>{document.title='cached'})</script>`
            : `<!doctype html><html lang="es"><head><script>${assetRecoveryScript()}</script><script type="module" async src="${entry}"></script></head><body><button type="button">0</button></body></html>`,
        )
      return
    }
    response.setHeader('content-type', 'text/javascript')
    if (path === dictionary && left > 0) {
      left--
      response.writeHead(404, { 'cache-control': cache404 }).end()
    } else response.setHeader('cache-control', YEAR).end(code)
  }).listen(0)
  try {
    await new Promise((resolve) => server.once('listening', resolve))
    await run(`http://localhost:${(server.address() as AddressInfo).port}`, () => visits)
  } finally {
    await page.close()
    server.closeAllConnections()
    server.close()
  }
}

async function usable(page: Page) {
  await expect(page.locator('html[data-hydrated]')).toBeAttached()
  await page.locator('button').click()
  await expect(page.locator('button')).toHaveText('1')
}

test('西语字典只失败一次：刷新一次后显示西语标题、能点', async ({ page }) =>
  site(page, 1, 'no-store', async (origin, visits) => {
    await page.goto(`${origin}/es/tarot`)
    await expect.poll(visits).toBe(2)
    await usable(page)
    await expect(page.locator('h1')).toHaveText(TITLE)
    expect(visits()).toBe(2)
  }))

test('西语字典的 404 已被缓存一年：刷新一次后显示西语标题、能点', async ({ page }) =>
  site(page, 1, YEAR, async (origin, visits) => {
    await page.goto(`${origin}/warm`)
    await expect(page).toHaveTitle('cached')
    await page.goto(`${origin}/es/tarot`)
    await expect.poll(visits).toBe(2)
    await usable(page)
    await expect(page.locator('h1')).toHaveText(TITLE)
    expect(visits()).toBe(2)
  }))

test('西语字典一直取不到：只刷新一次，页面照样能点', async ({ page }) =>
  site(page, 999, 'no-store', async (origin, visits) => {
    await page.goto(`${origin}/es/tarot`)
    await expect.poll(visits).toBe(2)
    await usable(page)
    await expect(page.locator('h1')).toHaveText('missing')
    await page.waitForTimeout(3_000)
    await expect(page.locator('button')).toHaveText('1')
    expect(visits()).toBe(2)
  }))

test('不能刷新时（离线状态）字典取不到：不刷新，页面照样能点', async ({ page }) =>
  site(page, 999, 'no-store', async (origin, visits) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }))
    await page.goto(`${origin}/es/tarot`)
    await usable(page)
    await page.waitForTimeout(1_000)
    expect(visits()).toBe(1)
  }))
