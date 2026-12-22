import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  bodySnippet,
  expectedDataFiles,
  forbiddenClientSources,
  missingSourcemaps,
} from './check-content-split.mjs'
import { CONTENT_INDEX_FIELDS, contentDataPath, contentKey } from './content-index-fields.ts'
import { parseGeneratedModule, splitCollection } from './content-split.ts'

const GENERATED = new URL('../.content-collections/generated/', import.meta.url)
const read = (name: string) => readFileSync(new URL(`${name}.js`, GENERATED), 'utf8')

describe('内容正文拆分（content-split）', () => {
  it('正文文件与生成数据逐条、逐字段相同（键顺序不变），文件数等于条目数', async () => {
    for (const name of ['allTarots', 'allZodiacPairs', 'allMoonData', 'allLegalPages']) {
      const entries = await parseGeneratedModule(read(name))
      const { files } = splitCollection(name, entries)
      expect(files.size, name).toBe(entries.length)
      for (const entry of entries) {
        const path = decodeURIComponent(contentDataPath(name, contentKey(entry)).slice(1))
        const json = files.get(path)
        expect(json, path).toBeDefined()
        expect(JSON.parse(json ?? 'null')).toEqual(entry)
        expect(Object.keys(JSON.parse(json ?? '{}'))).toEqual(Object.keys(entry))
      }
    }
  })

  it('留在包里的索引模块只有登记字段，不含正文', async () => {
    const entries = await parseGeneratedModule(read('allTarots'))
    const { code } = splitCollection('allTarots', entries)
    const index = await parseGeneratedModule(code)
    expect(index).toHaveLength(entries.length)
    for (const entry of index)
      expect(
        Object.keys(entry).every((key) => CONTENT_INDEX_FIELDS.allTarots.includes(key as never)),
      ).toBe(true)
    const sample = String(entries[0]?.html).slice(0, 200)
    expect(sample.length).toBeGreaterThan(100)
    expect(code).not.toContain(sample)
    expect(code.length).toBeLessThan(JSON.stringify(entries).length / 5)
  })

  it('未登记的集合与重复条目直接让构建失败', () => {
    expect(() => splitCollection('allNewThings', [])).toThrow(/content-index-fields\.ts/)
    const entry = { _meta: { path: 'en/a' }, title: 'x' }
    expect(() => splitCollection('allTarots', [entry, entry])).toThrow(/重复/)
  })

  it('构建后检查：正文片段抽样与客户端违规来源', () => {
    expect(
      bodySnippet({ title: 'Short', html: `<p>${'Lorem ipsum dolor sit amet '.repeat(6)}</p>` }, [
        'title',
      ]),
    ).toMatch(/^Lorem ipsum dolor sit amet/)
    expect(bodySnippet({ title: 'A'.repeat(200), html: '<p>short</p>' }, ['title'])).toBeNull()
    expect(
      forbiddenClientSources([
        [
          'a.js.map',
          {
            sources: [
              '../../src/features/x.ts',
              '../../../.content-collections/generated/allTarots.js',
            ],
          },
        ],
        ['b.js.map', { sources: ['../../src/server/content-store.ts'] }],
        ['c.js.map', { sources: ['../../src/features/tools/tarot/meaning-page.tsx'] }],
        ['d.js.map', { sources: ['../../../../packages/shared/src/log.ts'] }],
      ]),
    ).toEqual([
      { file: 'a.js.map', source: '../../../.content-collections/generated/allTarots.js' },
      { file: 'b.js.map', source: '../../src/server/content-store.ts' },
      { file: 'd.js.map', source: '../../../../packages/shared/src/log.ts' },
    ])
  })

  it('构建后检查：应有文件从源头独立计算（各集合逐条 + 六语解锁邮件），客户端 JS 缺 sourcemap 算失败', async () => {
    const { expected } = await expectedDataFiles()
    const emails = [...expected.keys()].filter((path) => path.startsWith('_data/readings-email/'))
    expect(emails.sort()).toEqual(
      ['en', 'es', 'ja', 'ko', 'zh-Hans', 'zh-Hant'].map(
        (locale) => `_data/readings-email/${locale}.json`,
      ),
    )
    expect(
      [...expected.keys()].filter((path) => path.startsWith('_data/content/allTarots/')).length,
    ).toBeGreaterThan(0)
    const code: Record<string, string> = {
      'assets/a.js': 'export const a = 1',
      'assets/b.js': 'export const b = "正文"',
      'assets/_id-x.js': 'import{t as e}from"./_id-y.js";export{e as notFoundComponent};',
      'assets/rolldown-runtime-abc.js': 'var e=Object.create',
      'assets/c.js': 'import{t as e}from"./c-y.js";export{e as c};const body="正文"',
    }
    // 只放行打包器运行时与纯转出门面；带别的代码的同名形态照样算缺 sourcemap
    expect(
      missingSourcemaps(Object.keys(code), ['assets/a.js.map'], (file) => code[file] ?? ''),
    ).toEqual(['assets/b.js', 'assets/c.js'])
  })

  it('服务端源码只经 server/content-store.ts 读取内容集合（不直接导入 content-collections）', () => {
    const root = fileURLToPath(new URL('../src/', import.meta.url))
    const offenders = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(
      (file) =>
        /\.(ts|tsx)$/.test(file) &&
        !/\.test\.tsx?$/.test(file) &&
        file !== join('server', 'content-store.ts') &&
        /from ['"]content-collections['"]/.test(readFileSync(join(root, file), 'utf8')),
    )
    // 改为从 src/server/content-store.ts 导入索引，正文用 await loadContent(集合, 索引条目)
    expect(offenders).toEqual([])
  })
})
