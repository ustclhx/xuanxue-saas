import { AppError } from '@xuanxue/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindContentAssets } from './content-assets.ts'
import { createDataStore, type Loaded, loadInternalData, readAsset } from './internal-data.ts'

const loaded = (value: unknown): Loaded => ({ value, bytes: JSON.stringify(value).length })

afterEach(() => bindContentAssets(undefined))

describe('内部数据读取层', () => {
  it('同一条只读一次：命中缓存不再读取，并发请求共用一次读取', async () => {
    const store = createDataStore()
    const source = vi.fn(async () => loaded({ html: '<p>x</p>' }))
    const [a, b] = await Promise.all([
      store.read('/_data/content/allTarots/en/a.json', 'allTarots', source),
      store.read('/_data/content/allTarots/en/a.json', 'allTarots', source),
    ])
    expect(a).toEqual({ html: '<p>x</p>' })
    expect(b).toBe(a)
    expect(await store.read('/_data/content/allTarots/en/a.json', 'allTarots', source)).toBe(a)
    expect(source).toHaveBeenCalledTimes(1)
  })

  it('缓存按条数与字节数双上限先进先出', async () => {
    const store = createDataStore({ entries: 2, bytes: 1000 })
    for (const key of ['a', 'b', 'c'])
      await store.read(key, 'x', async () => ({ value: key, bytes: 10 }))
    expect(store.stats()).toEqual({ entries: 2, bytes: 20 })
    const source = vi.fn(async () => ({ value: 'a', bytes: 10 }))
    await store.read('a', 'x', source)
    expect(source).toHaveBeenCalledTimes(1)
    const bytes = createDataStore({ entries: 10, bytes: 25 })
    for (const key of ['a', 'b', 'c'])
      await bytes.read(key, 'x', async () => ({ value: key, bytes: 10 }))
    expect(bytes.stats()).toEqual({ entries: 2, bytes: 20 })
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

  it('dev 与单元测试使用打包前的同一份数据', async () => {
    const value = { subject: 'Hello' }
    expect(
      await loadInternalData('/_data/readings-email/en.json', 'readings-email', () => value),
    ).toBe(value)
  })
})
