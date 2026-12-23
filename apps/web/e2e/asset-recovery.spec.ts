import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import type { AddressInfo } from 'node:net'
import { expect, type Page, test } from '@playwright/test'
import { assetRecoveryScript } from '../src/features/routing/asset-recovery.ts'

/**
 * 发版时脚本短暂 404（features/routing/asset-recovery.ts、chunk-reload.ts）：真实 Chromium 与真实 HTTP 缓存，
 * 本机服务端按次数返回 404，页面用线上同一份内联脚本。本地开发服务器没有 /assets/ 构建产物，测不到这里。
 */
const YEAR = 'public, max-age=31536000, immutable'
const chunkReload = stripTypeScriptTypes(
  readFileSync(new URL('../src/features/routing/chunk-reload.ts', import.meta.url), 'utf8'),
)
const ASSETS: Record<string, string> = {
  '/assets/app.css': 'body{color:rgb(1, 2, 3)}',
  // 与 client.tsx 一样：静态依赖之外还动态加载启动分块，它也到了才算水合
  '/assets/entry.js': `import"./dep.js";import{installChunkReload}from"./chunk-reload.js";installChunkReload();
    document.querySelector('button').onclick=()=>import('./next.js').catch((payload)=>{
      const event=Object.assign(new Event('vite:preloadError',{cancelable:true}),{payload});
      dispatchEvent(event);if(!event.defaultPrevented)document.title='original-error'});
    import('./start.js')`,
  '/assets/start.js': "document.documentElement.dataset.hydrated=''",
  '/assets/dep.js': 'export{}',
  '/assets/chunk-reload.js': chunkReload,
  '/assets/next.js': "document.title='next-loaded'",
  '/assets/extra.js': 'export{}',
}

/** 脚本执行之前就有人在表单里填了内容 */
const TYPED = `<script>{const input=document.querySelector('input');input.value='1990-01-01';
  input.dispatchEvent(new Event('input',{bubbles:true}))}</script>`

/** failures：各文件先返回几次 404；cache404：404 的缓存头（旧线上为一年） */
async function site(
  page: Page,
  failures: Record<string, number>,
  cache404: string,
  run: (origin: string, visits: () => number) => Promise<void>,
) {
  let visits = 0
  const left = { ...failures }
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname
    const body = ASSETS[path]
    if (body === undefined) {
      if (path.startsWith('/page')) visits++
      // /plain：没有恢复脚本的旧页面
      const guard = path === '/plain' ? '' : `<script>${assetRecoveryScript()}</script>`
      response
        .setHeader('content-type', 'text/html; charset=utf-8')
        .setHeader('cache-control', 'no-store')
        .end(`<!doctype html><head><link rel="stylesheet" href="/assets/app.css">${guard}</head><body>
          <form><input></form><button>next</button>${path === '/page-typed' ? TYPED : ''}
          ${path === '/page-extra' ? '<script type="module" src="/assets/extra.js"></script>' : ''}
          <script type="module" async src="/assets/entry.js"></script></body>`)
      return
    }
    response.setHeader('content-type', path.endsWith('.css') ? 'text/css' : 'text/javascript')
    if ((left[path] ?? 0) > 0) {
      left[path] = (left[path] ?? 0) - 1
      response.writeHead(404, { 'cache-control': cache404 }).end()
    } else response.setHeader('cache-control', YEAR).end(body)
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

const ready = (page: Page) => expect(page.locator('html[data-hydrated]')).toBeAttached()

for (const [name, file] of [
  ['入口脚本', '/assets/entry.js'],
  ['入口的静态依赖', '/assets/dep.js'],
] as const) {
  test(`${name}首次 404 且被缓存一年：页面自己恢复`, async ({ page }) =>
    site(page, { [file]: 1 }, YEAR, async (origin, visits) => {
      await page.goto(`${origin}/page`)
      await ready(page)
      expect(visits()).toBe(2)
    }))

  test(`${name}的 404 早已在浏览器缓存里：打开新页面能恢复`, async ({ page }) =>
    site(page, { [file]: 1 }, YEAR, async (origin, visits) => {
      // 对照：没有恢复脚本时，服务器已经正常，再打开、刷新仍用缓存里的 404
      await page.goto(`${origin}/plain`)
      await page.goto(`${origin}/plain`)
      await page.reload()
      await expect(page.locator('html[data-hydrated]')).not.toBeAttached()
      await page.goto(`${origin}/page`)
      await ready(page)
      expect(visits()).toBe(2)
    }))
}

test('入口与启动分块都坏着：一次刷新全部恢复', async ({ page }) =>
  site(
    page,
    { '/assets/entry.js': 1, '/assets/dep.js': 1, '/assets/start.js': 1 },
    YEAR,
    async (origin, visits) => {
      await page.goto(`${origin}/page`)
      await ready(page)
      expect(visits()).toBe(2)
    },
  ))

test('新旧版本混用几秒：重取到脚本之后才刷新，只刷一次', async ({ page }) =>
  // 打开 1 次，之后每轮重取查两次（先读缓存、再绕过缓存）：第三轮（约 6 秒）取到
  site(page, { '/assets/entry.js': 5 }, 'no-store', async (origin, visits) => {
    await page.goto(`${origin}/page`)
    await expect(page.locator('html[data-hydrated]')).toBeAttached({ timeout: 15_000 })
    expect(visits()).toBe(2)
  }))

const styled = (page: Page) =>
  expect(page.locator('body')).toHaveCSS('color', 'rgb(1, 2, 3)', { timeout: 15_000 })

test('样式表的 404 已在缓存里：换上样式，不刷新', async ({ page }) =>
  site(page, { '/assets/app.css': 1 }, YEAR, async (origin, visits) => {
    await page.goto(`${origin}/plain`)
    await page.goto(`${origin}/page`)
    await styled(page)
    expect(visits()).toBe(1)
  }))

test('样式表几秒后才取到、此时正在结账：样式换上，页面不刷新', async ({ page }) =>
  // 打开 1 次、重取 2 次都没有，约 6 秒后第三次取到
  site(page, { '/assets/app.css': 3 }, 'no-store', async (origin, visits) => {
    await page.goto(`${origin}/page`)
    await ready(page)
    // 结账流程走到一半；刷新会把它清掉
    await page.evaluate(() => {
      document.title = 'checking-out'
    })
    await styled(page)
    await page.waitForTimeout(500)
    await expect(page).toHaveTitle('checking-out')
    expect(visits()).toBe(1)
  }))

test('脚本失败、等待重取期间页面已经可用：不刷新', async ({ page }) =>
  // 与启动无关的脚本先失败，页面照常水合；取到后也不刷新
  site(page, { '/assets/extra.js': 5 }, 'no-store', async (origin, visits) => {
    await page.goto(`${origin}/page-extra`)
    await ready(page)
    await page.waitForTimeout(8_000)
    expect(visits()).toBe(1)
  }))

test('脚本没到之前已经填了表单：不刷新、内容还在；再次打开就好', async ({ page }) =>
  site(page, { '/assets/entry.js': 3 }, YEAR, async (origin, visits) => {
    const healed = page.waitForResponse(
      (response) => response.url().endsWith('/assets/entry.js') && response.ok(),
      { timeout: 15_000 },
    )
    await page.goto(`${origin}/page-typed`)
    await healed
    await page.waitForTimeout(500)
    await expect(page.locator('input')).toHaveValue('1990-01-01')
    expect(visits()).toBe(1)
    await page.goto(`${origin}/page`)
    await ready(page)
  }))

test('点链接时分块被缓存成 404：刷新一次后可用', async ({ page }) =>
  site(page, { '/assets/next.js': 1 }, YEAR, async (origin, visits) => {
    await page.goto(`${origin}/page`)
    await ready(page)
    await page.locator('button').click()
    await expect.poll(visits).toBe(2)
    await ready(page)
    await page.locator('button').click()
    await expect(page).toHaveTitle('next-loaded')
  }))

test('分块一直取不到：五分钟内只刷一次，之后交回原错误', async ({ page }) =>
  site(page, { '/assets/next.js': 99 }, 'no-store', async (origin, visits) => {
    await page.goto(`${origin}/page`)
    await ready(page)
    await page.locator('button').click()
    await expect.poll(visits).toBe(2)
    await ready(page)
    await page.locator('button').click()
    await expect(page).toHaveTitle('original-error')
    await page.waitForTimeout(1_000)
    expect(visits()).toBe(2)
  }))
