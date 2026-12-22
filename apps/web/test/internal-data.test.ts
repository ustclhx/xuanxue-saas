import { describe, expect, it } from 'vitest'
import { createDataStore, type Loaded } from '../src/server/internal-data.ts'

// workerd 中的内部数据读取层（openspec web-worker-slim 2.3，审查 #460 P1）：
// 一次 I/O 属于发起它的请求，那个请求先结束后，别的请求再等它会一直挂起。读取层因此只缓存读完的值，
// 未完成的读取不跨请求共享。这里在 workerd 里复现「同批一条失败、另一条没读完被丢下」之后再读同一条。

const loaded = (value: unknown): Loaded => ({
  value,
  bytes: new TextEncoder().encode(JSON.stringify(value)).byteLength,
})

describe('workerd 内部数据读取', () => {
  it('同批一条失败、另一条未完成被丢下，之后的请求仍能读到该条', async () => {
    const store = createDataStore()
    const abandoned = new Promise<Loaded>(() => {})
    await expect(
      Promise.all([
        store.read('/_data/content/allMoonData/moon-table.json', 'allMoonData', async () => {
          throw new Error('internal asset 500')
        }),
        store.read('/_data/content/allMoons/en/january.json', 'allMoons', () => abandoned),
      ]),
    ).rejects.toMatchObject({ code: 'CONTENT_UNAVAILABLE', status: 503 })

    const later = store.read('/_data/content/allMoons/en/january.json', 'allMoons', async () =>
      loaded({ title: 'January' }),
    )
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('挂起')), 1000))
    await expect(Promise.race([later, timeout])).resolves.toEqual({ title: 'January' })
    // 失败的那条也能重试
    await expect(
      store.read('/_data/content/allMoonData/moon-table.json', 'allMoonData', async () =>
        loaded({ rows: [] }),
      ),
    ).resolves.toEqual({ rows: [] })
  })
})
