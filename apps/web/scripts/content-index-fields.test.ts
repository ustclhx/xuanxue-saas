import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CONTENT_INDEX_FIELDS,
  contentDataPath,
  contentKey,
  indexEntry,
  readingEmailDataPath,
} from './content-index-fields.ts'

const GENERATED = new URL('../.content-collections/generated/', import.meta.url)

async function generated(name: string): Promise<Record<string, unknown>[]> {
  const code = readFileSync(new URL(`${name}.js`, GENERATED), 'utf8')
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
  return (await import(/* @vite-ignore */ url)).default
}

/** 正文类长字段：不得登记为索引字段（留在 Worker 包里） */
const BODY_FIELDS = [
  'html',
  'sections',
  'faq',
  'lede',
  'content',
  'items',
  'focus',
  'annual',
  'positions',
  'templates',
  'days',
  'events',
  'periods',
  'neighbors',
  'try_prompt',
  'related_note',
  'relations_note',
  'years_note',
  'compat_note',
  'sample_note',
  'table_note',
  'terms_note',
  'termsNote',
  'intro',
  'questions',
]

describe('内容索引字段白名单', () => {
  const collections = readdirSync(GENERATED)
    .filter((file) => /^all\w+\.js$/.test(file))
    .map((file) => file.replace(/\.js$/, ''))

  it('每个内容集合都已登记（新增集合要先登记索引字段），没有多余登记', () => {
    expect(collections.length).toBeGreaterThan(20)
    expect(Object.keys(CONTENT_INDEX_FIELDS).sort()).toEqual([...collections].sort())
  })

  it('正文类长字段不在任何白名单里', () => {
    for (const [name, fields] of Object.entries(CONTENT_INDEX_FIELDS))
      for (const field of BODY_FIELDS) expect(fields, `${name}.${field}`).not.toContain(field)
  })

  it('每条条目都能定位正文，索引保留 _meta 或 id', async () => {
    // 字段名是否存在于集合由 server/content-store.ts 的类型检查对照生成类型（可选字段在现有内容里可能都没写）
    for (const name of collections) {
      const entries = await generated(name)
      const fields: readonly string[] =
        CONTENT_INDEX_FIELDS[name as keyof typeof CONTENT_INDEX_FIELDS]
      for (const entry of entries) expect(() => contentKey(entry), name).not.toThrow()
      expect(fields.includes('_meta') || fields.includes('id'), name).toBe(true)
    }
  })

  it('索引只保留登记字段且键顺序不变；正文地址按段编码', () => {
    expect(
      indexEntry({ html: 'x', slug: 'a', title: 't', _meta: { path: 'en/a' } }, ['_meta', 'slug']),
    ).toEqual({
      slug: 'a',
      _meta: { path: 'en/a' },
    })
    expect(Object.keys(indexEntry({ b: 1, a: 2, c: 3 }, ['a', 'b']))).toEqual(['b', 'a'])
    expect(contentDataPath('allConcepts', 'ko/대운')).toBe(
      `/_data/content/allConcepts/ko/${encodeURIComponent('대운')}.json`,
    )
    expect(contentKey({ id: 'moon-table' })).toBe('moon-table')
    expect(() => contentKey({ slug: 'x' })).toThrow(/_meta\.path/)
    expect(readingEmailDataPath('zh-Hant')).toBe('/_data/readings-email/zh-Hant.json')
  })
})
