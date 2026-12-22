import { describe, expect, it, vi } from 'vitest'
import { CONTENT_INDEX_FIELDS } from '../../scripts/content-index-fields.ts'

vi.mock('content-collections', () => import('../../.content-collections/generated/index.js'))
const response = vi.hoisted(() => ({ setResponseStatus: vi.fn(), setResponseHeader: vi.fn() }))
vi.mock('@tanstack/react-start/server', () => response)

const store = await import('./content-store.ts')
const generated = await import('../../.content-collections/generated/index.js')

describe('内容集合读取（content-store）', () => {
  it('索引只含登记字段，与生产构建中的索引模块一致', () => {
    for (const entry of store.allTarots)
      for (const key of Object.keys(entry))
        expect(CONTENT_INDEX_FIELDS.allTarots).toContain(key as never)
    expect(store.allTarots).toHaveLength(generated.allTarots.length)
  })

  it('loadContent 取回与生成数据相同的完整条目', async () => {
    for (const [name, index, full] of [
      ['allTarots', store.allTarots, generated.allTarots],
      ['allZodiacPairs', store.allZodiacPairs, generated.allZodiacPairs],
      ['allMoonData', store.allMoonData, generated.allMoonData],
    ] as const) {
      const entry = index.at(-1)
      expect(entry, name).toBeDefined()
      const loaded = await store.loadContent(name, entry as never)
      expect(loaded).toEqual(full.at(-1))
      expect(Object.keys(loaded)).toEqual(Object.keys(full.at(-1) ?? {}))
    }
  })

  it('正文读取失败：抛 503 AppError，本次响应标为 503 + no-store（tasks 2.7）', async () => {
    const missing = { ...store.allTarots[0], _meta: { path: 'en/not-a-card' } }
    await expect(store.loadContent('allTarots', missing as never)).rejects.toMatchObject({
      code: 'CONTENT_UNAVAILABLE',
      status: 503,
    })
    expect(response.setResponseStatus).toHaveBeenCalledWith(503)
    expect(response.setResponseHeader).toHaveBeenCalledWith('cache-control', 'no-store')
  })
})
