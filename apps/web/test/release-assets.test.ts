import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { staticDirectoryResponse } from '../src/server/cloudflare/assets.ts'
import {
  MAX_IN_FLIGHT,
  MAX_RELEASE_ASSET_BYTES,
  releaseAsset,
} from '../src/server/cloudflare/release-assets.ts'

const bucket = env.RELEASE_ASSETS as R2Bucket
const SCRIPT = 'assets/index-AbCd_123.js'
const KOREAN = 'assets/오늘의-운세-BI90s3yL.js'
const js = { httpMetadata: { contentType: 'text/javascript; charset=utf-8' } }
/** 还没有这些文件的旧版本 */
const oldVersion = { fetch: async () => new Response('missing', { status: 404 }) } as never

const at = (path: string, from: R2Bucket | undefined = bucket, init?: RequestInit) =>
  staticDirectoryResponse(new Request(`https://a.example${path}`, init), oldVersion, from)

async function expectMissing(response: Response | null, label?: string) {
  expect(response?.status, label).toBe(404)
  expect(response?.headers.get('cache-control'), label).toBe('no-store')
  expect(await response?.text(), label).toBe('Not Found')
}

beforeEach(async () => {
  await bucket.put(SCRIPT, 'new version', js)
  await bucket.put(KOREAN, 'korean', js)
})
afterEach(() => vi.restoreAllMocks())

describe('本版缺的构建文件从发版时另存的桶里取', () => {
  it('旧版本缺文件：原样返回内容、类型与一年缓存；HEAD 同样可用', async () => {
    for (const [path, body] of [
      [`/${SCRIPT}`, 'new version'],
      [encodeURI(`/${KOREAN}`), 'korean'],
    ] as const) {
      const response = await at(path)
      expect(response?.status).toBe(200)
      expect(await response?.text()).toBe(body)
      expect(response?.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
      expect(response?.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    }
    const head = await at(`/${SCRIPT}`, bucket, { method: 'HEAD' })
    expect(head?.status).toBe(200)
    expect(await head?.text()).toBe('')
  })

  it('本版有的文件不去桶里取', async () => {
    const get = vi.spyOn(bucket, 'get')
    const current = { fetch: async () => new Response('current') } as never
    const request = new Request(`https://a.example/${SCRIPT}`)
    const response = await staticDirectoryResponse(request, current, bucket)
    expect(await response?.text()).toBe('current')
    expect(get).not.toHaveBeenCalled()
  })

  it('桶里没有、没有绑定：不缓存的 404', async () => {
    await expectMissing(await at('/assets/gone-AbCd_123.js'))
    const request = new Request(`https://a.example/${SCRIPT}`)
    await expectMissing(await staticDirectoryResponse(request, oldVersion, undefined))
  })

  /** 桶已经给出对象，正文由 arrayBuffer 决定 */
  const withBody = (arrayBuffer: () => Promise<ArrayBuffer>, size = 11) =>
    ({
      get: async () => ({
        size,
        body: {},
        httpEtag: '"x"',
        httpMetadata: js.httpMetadata,
        arrayBuffer,
      }),
    }) as never
  const script = (init?: RequestInit) => new Request(`https://a.example/${SCRIPT}`, init)

  it('桶报错、正文报错、正文残缺或文件过大：不缓存的 404，不抛错', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const read = vi.fn(async () => new ArrayBuffer(0))
    for (const [label, from] of Object.entries({
      拒绝: { get: async () => Promise.reject(new Error('R2 down')) } as never,
      直接抛错: {
        get: () => {
          throw new Error('R2 down')
        },
      } as never,
      正文报错: withBody(async () => Promise.reject(new Error('stream broke'))),
      正文残缺: withBody(async () => new ArrayBuffer(5)),
      过大: withBody(read, MAX_RELEASE_ASSET_BYTES + 1),
    }))
      await expectMissing(await at(`/${SCRIPT}`, from), label)
    expect(read).not.toHaveBeenCalled()
  })

  it('找对象卡住、正文卡住：到时限就放弃，之后还能正常读', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const never = () => new Promise<never>(() => undefined)
    for (const from of [{ get: never } as never, withBody(never)])
      expect(await releaseAsset(script(), from, undefined, 20)).toBeNull()
    expect(await (await at(`/${SCRIPT}`))?.text()).toBe('new version')
  })

  it('HEAD 不读正文', async () => {
    const get = vi.spyOn(bucket, 'get')
    expect((await at(`/${SCRIPT}`, bucket, { method: 'HEAD' }))?.status).toBe(200)
    expect(get).not.toHaveBeenCalled()
  })

  it('同名并发请求共用一次读取，每个都拿到完整内容；发起者断开也继续读完', async () => {
    const get = vi.spyOn(bucket, 'get')
    const waitUntil = vi.fn()
    const all = await Promise.all(
      Array.from({ length: 64 }, () => releaseAsset(script(), bucket, { waitUntil })),
    )
    for (const response of all) expect(await response?.text()).toBe('new version')
    expect(get).toHaveBeenCalledTimes(1)
    expect(waitUntil).toHaveBeenCalledTimes(1)
    await at(`/${SCRIPT}`)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('不同文件同时在途的读取有上限：超过的直接 404，卡住的过了时限就让出名额', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const get = vi.fn(() => new Promise<never>(() => undefined))
    const hanging = { get } as never
    const request = (index: number) => new Request(`https://a.example/assets/x${index}-AbCd_123.js`)
    const pending = Array.from({ length: MAX_IN_FLIGHT }, (_, index) =>
      releaseAsset(request(index), hanging, undefined, 100),
    )
    expect(await releaseAsset(request(999), hanging, undefined, 100)).toBeNull()
    expect(get).toHaveBeenCalledTimes(MAX_IN_FLIGHT)
    await Promise.all(pending)
    expect(await (await at(`/${SCRIPT}`))?.text()).toBe('new version')
  })

  it('失败日志每个实例每分钟最多一条，带上没记的条数', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const clock = vi.spyOn(Date, 'now')
    const broken = { get: async () => Promise.reject(new Error('R2 down')) } as never
    clock.mockReturnValue(9e12)
    for (let count = 0; count < 5; count += 1) await releaseAsset(script(), broken)
    expect(warn).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(9e12 + 60_000)
    await releaseAsset(script(), broken)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(String(warn.mock.calls[1])).toContain('"unlogged":4')
  })

  it('路径穿越、非指纹文件名、source map 与其他目录都读不到桶里的东西', async () => {
    const secrets = [
      'secret-AbCd_123.js',
      'ws/user-AbCd_123.js',
      'assets/logo.js',
      'assets/sub/x-AbCd_123.js',
      'assets/index-AbCd_123.js.map',
      'assets/a%2Fb-AbCd_123.js',
    ]
    for (const key of secrets) await bucket.put(key, 'private', js)
    const get = vi.spyOn(bucket, 'get')
    for (const path of [
      '/assets/../secret-AbCd_123.js',
      '/assets/..%2Fsecret-AbCd_123.js',
      '/assets/%2e%2e%2fws%2fuser-AbCd_123.js',
      '/assets/..%5Csecret-AbCd_123.js',
      '/assets/logo.js',
      '/assets/sub/x-AbCd_123.js',
      '/assets/sub%2Fx-AbCd_123.js',
      '/assets/a%252Fb-AbCd_123.js',
      '/assets/index-AbCd_123.js.map',
      '/assets/bad%E0%A4%A-AbCd_123.js',
      '/images/index-AbCd_123.js',
      '/assets/',
    ]) {
      const response = await at(path)
      // `/assets/../` 在解析地址时就已折叠成站点根下的地址，不归静态目录
      if (response) await expectMissing(response, path)
    }
    expect(get).not.toHaveBeenCalled()
    await expectMissing(await at(`/${SCRIPT}`, bucket, { method: 'POST' }))
  })
})
