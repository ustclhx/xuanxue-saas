// 内容正文移出 Worker 包（openspec web-worker-slim design 决策 1，tasks 2.2）。本文件归项目所有。
//
// content-collections 生成的每个集合模块（.content-collections/generated/allX.js）默认把全部字段打进服务端包，
// 正文（html、sections、faq 等）占九成以上。本插件只在 `vite build` 的 ssr 环境生效：
//   1. transform：把集合模块改写为只含索引字段（scripts/content-index-fields.ts 登记）的数组；
//   2. writeBundle：把每条内容的完整数据写到客户端产物 `dist/client/_data/content/<集合>/<_meta.path>.json`，
//      随同一 Worker 版本作为静态资源发布，服务端经 `loadContent()`（src/server/content-store.ts）按条读取；
//   3. 为 ssr 环境定义 `__CONTENT_SPLIT__ = true`，读取层据此从 ASSETS 读正文；
//   4. 解锁邮件六语文案（messages/<locale>/readings-email.json）同样不进包：ssr 中加载为空对象，
//      原文写到 `dist/client/_data/readings-email/<locale>.json`，optin-email.ts 经同一读取层读取。
// 客户端环境不处理（客户端不导入内容集合）；`vite dev` 与单元测试不经过本插件，读取层直接用生成目录里的同一份数据。
// 正文文件早于预渲染写出（预渲染的 preview 服务读取同一个 dist/client）。内部路径对外一律 404（isInternalSitePath）。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Plugin } from 'vite'
import {
  CONTENT_DATA_PREFIX,
  CONTENT_INDEX_FIELDS,
  type ContentCollectionName,
  contentDataPath,
  contentKey,
  indexEntry,
  READING_EMAIL_DATA_PREFIX,
  readingEmailDataPath,
} from './content-index-fields.ts'

const GENERATED_MODULE = /[\\/]\.content-collections[\\/]generated[\\/](all\w+)\.js$/
const READING_EMAIL_MODULE = /[\\/]messages[\\/]([\w-]+)[\\/]readings-email\.json$/

type Entry = Readonly<Record<string, unknown>>

/**
 * 求值 content-collections 生成的集合模块（`export default [ … ];`，数字等按 JS 字面量序列化，不是严格 JSON）。
 * 生成模块不导入其他模块，按 data: URL 作为独立 ES 模块求值。
 */
export async function parseGeneratedModule(code: string): Promise<Entry[]> {
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
  const value: unknown = (await import(/* @vite-ignore */ url)).default
  if (!Array.isArray(value)) throw new Error('content-split：集合模块的默认导出不是数组')
  return value as Entry[]
}

export interface SplitCollection {
  /** 留在 Worker 包里的索引模块源码 */
  readonly code: string
  /** 正文文件：相对客户端产物目录的路径 → JSON（完整条目，与生成数据逐字段相同、键顺序不变） */
  readonly files: ReadonlyMap<string, string>
}

/** 拆分一个集合：未登记的集合直接报错，新增集合必须先登记索引字段 */
export function splitCollection(name: string, entries: readonly Entry[]): SplitCollection {
  if (!Object.hasOwn(CONTENT_INDEX_FIELDS, name))
    throw new Error(
      `content-split：集合 ${name} 未登记索引字段，请在 apps/web/scripts/content-index-fields.ts 中登记`,
    )
  const fields = CONTENT_INDEX_FIELDS[name as ContentCollectionName]
  const files = new Map<string, string>()
  for (const entry of entries) {
    // 文件名按未编码的路径写出；ASSETS 按解码后的路径匹配
    const path = decodeURIComponent(contentDataPath(name, contentKey(entry)).slice(1))
    if (files.has(path)) throw new Error(`content-split：集合 ${name} 中有重复的条目 ${path}`)
    files.set(path, JSON.stringify(entry))
  }
  const index = entries.map((entry) => indexEntry(entry, fields))
  return { code: `export default ${JSON.stringify(index)};\n`, files }
}

export function contentSplit(): Plugin {
  const collections = new Map<string, SplitCollection>()
  /** 解锁邮件文案：语言 → 源文件 */
  const readingEmails = new Map<string, string>()
  let clientOutDir = ''
  return {
    name: 'xuanxue:content-split',
    apply: 'build',
    configEnvironment(name) {
      if (name === 'ssr') return { define: { __CONTENT_SPLIT__: 'true' } }
      return undefined
    },
    configResolved(config) {
      const client = config.environments.client?.build.outDir ?? 'dist/client'
      clientOutDir = resolve(config.root, client)
    },
    load: {
      filter: { id: READING_EMAIL_MODULE },
      handler(id) {
        if (this.environment.name !== 'ssr') return null
        const locale = READING_EMAIL_MODULE.exec(id)?.[1]
        if (!locale) return null
        readingEmails.set(locale, id)
        return '{}'
      },
    },
    transform: {
      filter: { id: GENERATED_MODULE },
      async handler(code, id) {
        if (this.environment.name !== 'ssr') return null
        const name = GENERATED_MODULE.exec(id)?.[1]
        if (!name) return null
        const split = splitCollection(name, await parseGeneratedModule(code))
        collections.set(name, split)
        return { code: split.code, map: null }
      },
    },
    writeBundle() {
      if (this.environment.name !== 'ssr') return
      const root = join(clientOutDir, CONTENT_DATA_PREFIX.slice(1))
      rmSync(root, { recursive: true, force: true })
      rmSync(join(clientOutDir, READING_EMAIL_DATA_PREFIX.slice(1)), {
        recursive: true,
        force: true,
      })
      let count = 0
      for (const [locale, source] of readingEmails) {
        const file = join(clientOutDir, readingEmailDataPath(locale).slice(1))
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(source, 'utf8'))))
        count += 1
      }
      for (const { files } of collections.values())
        for (const [path, json] of files) {
          const file = join(clientOutDir, path)
          mkdirSync(dirname(file), { recursive: true })
          writeFileSync(file, json)
          count += 1
        }
      this.environment.logger.info(`[content-split] 写出 ${count} 个正文文件到 ${root}`)
    },
  }
}
