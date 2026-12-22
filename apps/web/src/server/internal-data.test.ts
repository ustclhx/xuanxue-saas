import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindContentAssets } from './content-assets.ts'
import {
  createDataStore,
  createFifoCache,
  type Loaded,
  loadInternalData,
  readAsset,
} from './internal-data.ts'

const loaded = (value: unknown): Loaded => ({ value, bytes: JSON.stringify(value).length })

afterEach(() => bindContentAssets(undefined))

describe('内部数据读取层', () => {
  it('读完的值缓存在隔离区：命中不再读取，每次命中也记读日志', async () => {
    const store = createDataStore()
    const source = vi.fn(async () => loaded({ html: '<p>x</p>' }))
    const info = vi.spyOn(log, 'info')
    const a = await store.read('/_data/content/allTarots/en/a.json', 'allTarots', source)
    expect(a).toEqual({ html: '<p>x</p>' })
    expect(await store.read('/_data/content/allTarots/en/a.json', 'allTarots', source)).toBe(a)
    expect(source).toHaveBeenCalledTimes(1)
    expect(
      info.mock.calls.map(([event, fields]) => [event, (fields as { source: string }).source]),
    ).toEqual([
      ['content.read', 'assets'],
      ['content.read', 'memory'],
    ])
    info.mockRestore()
  })

  it('未完成的读取不跨请求共享：同批一条失败、另一条没读完被丢下，之后再读同一条仍能读到', async () => {
    const store = createDataStore()
    // 第一个请求并读两条：表格读取失败，页面随即 503 结束；正文那条的 I/O 属于已结束的请求，永远不会完成
    const abandoned = new Promise<Loaded>(() => {})
    const first = Promise.all([
      store.read('/_data/content/allMoonData/moon-table.json', 'allMoonData', async () => {
        throw new Error('asset 500')
      }),
      store.read('/_data/content/allMoons/en/january.json', 'allMoons', () => abandoned),
    ])
    await expect(first).rejects.toMatchObject({ code: 'CONTENT_UNAVAILABLE' })
    // 后来的请求自己读，不等前一个请求留下的读取
    const later = store.read('/_data/content/allMoons/en/january.json', 'allMoons', async () =>
      loaded({ title: 'January' }),
    )
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('挂起')), 500))
    await expect(Promise.race([later, timeout])).resolves.toEqual({ title: 'January' })
  })

  it('缓存按条数与字节数双上限先进先出', async () => {
    const store = createDataStore({ entries: 2, bytes: 1000 })
    for (const key of ['a', 'b', 'c'])
      await store.read(key, 'x', async () => ({ value: key, bytes: 10 }))
    expect(store.stats()).toMatchObject({ entries: 2, bytes: 20 })
    const source = vi.fn(async () => ({ value: 'a', bytes: 10 }))
    await store.read('a', 'x', source)
    expect(source).toHaveBeenCalledTimes(1)
    const bytes = createDataStore({ entries: 10, bytes: 25 })
    for (const key of ['a', 'b', 'c'])
      await bytes.read(key, 'x', async () => ({ value: key, bytes: 10 }))
    expect(bytes.stats()).toMatchObject({ entries: 2, bytes: 20 })
  })

  it('同一路径五次并发冷读只计一份字节，之后原路径和另一条路径都命中内存（审查 #460 第 2 轮）', async () => {
    const store = createDataStore({ entries: 10, bytes: 100 })
    const value = { html: 'x'.repeat(30) }
    const size = loaded(value).bytes
    const source = vi.fn(async () => loaded(value))
    await Promise.all(Array.from({ length: 5 }, () => store.read('/a', 'c', source)))
    expect(source).toHaveBeenCalledTimes(5)
    expect(store.stats()).toEqual({ entries: 1, bytes: size, sum: size })
    const other = vi.fn(async () => loaded({ html: 'y' }))
    await store.read('/b', 'c', other)
    await store.read('/a', 'c', source)
    await store.read('/b', 'c', other)
    expect(source).toHaveBeenCalledTimes(5)
    expect(other).toHaveBeenCalledTimes(1)
    expect(store.stats().entries).toBe(2)
  })

  it('随机写入与淘汰后，总字节恒等于当前各条目字节之和且不超上限', () => {
    const limits = { entries: 5, bytes: 200 }
    const cache = createFifoCache(limits)
    let seed = 20261222
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      return seed
    }
    for (let i = 0; i < 2000; i++) {
      cache.put(`/k${next() % 12}`, { value: i, bytes: next() % 260 })
      const stats = cache.stats()
      expect(stats.bytes).toBe(stats.sum)
      expect(stats.bytes).toBeLessThanOrEqual(limits.bytes)
      expect(stats.entries).toBeLessThanOrEqual(limits.entries)
    }
  })

  it('读取失败映射为 503 AppError，不缓存失败结果', async () => {
    const store = createDataStore()
    const failing = vi.fn(async (): Promise<Loaded> => {
      throw new Error('asset 500')
    })
    const error = await store.read('p', 'allTarots', failing).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ code: 'CONTENT_UNAVAILABLE', status: 503 })
    await store.read('p', 'allTarots', failing).catch(() => undefined)
    expect(failing).toHaveBeenCalledTimes(2)
  })

  it('生产来源经 ASSETS 读同版本文件；文件缺失或绑定缺失时报错', async () => {
    await expect(readAsset('/_data/content/allTarots/en/a.json')).rejects.toThrow(/ASSETS/)
    const fetch = vi.fn(async (request: Request) =>
      new URL(request.url).pathname === '/_data/content/allTarots/en/a.json'
        ? Response.json({ title: 'A' })
        : new Response('Not Found', { status: 404 }),
    )
    bindContentAssets({ fetch })
    expect(await readAsset('/_data/content/allTarots/en/a.json')).toMatchObject({
      value: { title: 'A' },
    })
    await expect(readAsset('/_data/content/allTarots/en/missing.json')).rejects.toThrow(/404/)
  })

  it('缓存按 UTF-8 实际字节计量（中文、日文一个字 3 字节）', async () => {
    const value = { subject: '解読の結果が届きました', body: '你的八字解读已生成' }
    bindContentAssets({ fetch: async () => Response.json(value) })
    const asset = await readAsset('/_data/readings-email/ja.json')
    const utf8 = new TextEncoder().encode(JSON.stringify(value)).byteLength
    expect(asset.bytes).toBe(utf8)
    expect(asset.bytes).toBeGreaterThan(JSON.stringify(value).length)
    const store = createDataStore()
    await store.read('/_data/readings-email/ja.json', 'readings-email', async () => asset)
    expect(store.stats()).toMatchObject({ entries: 1, bytes: utf8 })
  })

  it('dev 与单元测试使用打包前的同一份数据', async () => {
    const value = { subject: 'Hello' }
    expect(
      await loadInternalData('/_data/readings-email/en.json', 'readings-email', () => value),
    ).toBe(value)
  })
})
