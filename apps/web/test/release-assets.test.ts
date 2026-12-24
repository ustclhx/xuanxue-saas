import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { staticDirectoryResponse } from '../src/server/cloudflare/assets.ts'
import { releaseAsset } from '../src/server/cloudflare/release-assets.ts'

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

  it('桶报错或迟迟不回应：不缓存的 404，不抛错', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const broken = { get: async () => Promise.reject(new Error('R2 down')) } as never
    await expectMissing(await at(`/${SCRIPT}`, broken))
    const throwing = {
      get: () => {
        throw new Error('R2 down')
      },
    } as never
    await expectMissing(await at(`/${SCRIPT}`, throwing))
    const hanging = { get: () => new Promise(() => undefined) } as never
    const request = new Request(`https://a.example/${SCRIPT}`)
    expect(await releaseAsset(request, hanging, 20)).toBeNull()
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
