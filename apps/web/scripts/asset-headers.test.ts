import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { unstable_readConfig, unstable_startWorker } from 'wrangler'
import { withSecurityHeaders } from '../src/security-headers.ts'
import { DIRECT_FILES } from './check-headers-output.mjs'

const path = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const policy = withSecurityHeaders({}, { https: true }).get('Referrer-Policy')

it('来源策略只在 /* 规则里写一次：命中多条规则时同名头会拼接成无效值', () => {
  let rule = ''
  const found: string[][] = []
  for (const line of readFileSync(path('../public/_headers'), 'utf8').split('\n')) {
    if (/^[^\s#]/.test(line)) rule = line.trim()
    const value = line.match(/^\s+Referrer-Policy:\s*(.*)/i)?.[1]
    if (value) found.push([rule, value.trim()])
  }
  expect(found, 'public/_headers 只在 /* 下写 Referrer-Policy').toEqual([['/*', policy]])
})

it('直出目录的文件由静态层直接返回时都带来源策略与原有缓存头，不存在的才到 Worker', async () => {
  const { assets } = unstable_readConfig({ config: path('../wrangler.jsonc') })
  const rules = assets?.run_worker_first
  if (!Array.isArray(rules)) throw new Error('wrangler.jsonc 没有 assets.run_worker_first 列表')
  // 每个直出目录取一个会命中它的文件；目录清单与 wrangler.jsonc 是否相容由 check-headers-output.mjs 核对
  const files = DIRECT_FILES.map((rule) => rule.replace('*', 'probe'))
  const root = mkdtempSync(join(tmpdir(), 'asset-headers-'))
  try {
    // 用真实规则和占位文件启动 workerd；Worker 只回 worker，读到文件内容就说明没有经过它
    for (const name of files) {
      const file = join(root, 'public', name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, 'asset')
    }
    cpSync(path('../public/_headers'), join(root, 'public/_headers'))
    writeFileSync(join(root, 'worker.js'), 'export default { fetch: () => new Response("worker") }')
    writeFileSync(
      join(root, 'wrangler.json'),
      JSON.stringify({
        name: 'asset-headers-test',
        main: 'worker.js',
        compatibility_date: '2026-10-01',
        assets: {
          directory: 'public',
          binding: 'ASSETS',
          html_handling: 'none',
          run_worker_first: rules,
        },
      }),
    )
    const worker = await unstable_startWorker({
      config: join(root, 'wrangler.json'),
      dev: { server: { port: 0 }, inspector: false, logLevel: 'error', watch: false },
    })
    try {
      const get = (url: string) => worker.fetch(`http://localhost${url}`)
      expect(await (await get('/probe.txt')).text()).toBe('worker')
      for (const name of files) {
        const response = await get(name)
        expect(await response.text(), name).toBe('asset')
        expect(response.headers.get('Referrer-Policy'), name).toBe(policy)
        expect(response.headers.get('Cache-Control'), name).toMatch(/^public, max-age=\d+/)
        expect(await (await get(name.replace('probe', 'missing'))).text(), name).toBe('worker')
      }
    } finally {
      await worker.dispose()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)
