import { writeFileSync } from 'node:fs'
import type { SiteId } from '@xuanxue/config'
import { describe, expect, it, vi } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { localizedPath, pageAlternates, pageSite } from '../seo/metadata.ts'
import { getPublicPages } from '../seo/pages.server.ts'
import { siteGateDecision } from './gate.ts'
import { LEGACY_EXACT_PATHS, legacyPath } from './legacy-paths.ts'
import { ZH_PAGE_PATHS } from './legacy-zh-pages.gen.ts'

// 生成的内容集合（typecheck / build 前生成）整体替换虚拟模块，与构建时的清单相同
vi.mock('content-collections', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const dir = new URL('../../../.content-collections/generated/', import.meta.url)
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => /^all\w+\.js$/.test(file))
      .map((file) => [
        file.replace(/\.js$/, ''),
        JSON.parse(
          readFileSync(new URL(file, dir), 'utf8')
            .replace(/^\s*export default\s*/, '')
            .trim()
            .replace(/;$/, ''),
        ),
      ]),
  )
})

const pages = getPublicPages()
/** 各站真实页面的对外路径（解码） */
const real: Record<SiteId, Set<string>> = { east: new Set(['/']), west: new Set(['/']) }
for (const page of pages) real[pageSite(page)].add(localizedPath(page.path, page.locale))

const ORIGIN: Record<SiteId, string> = {
  east: 'https://ganjiday.com',
  west: 'https://arcanumber.com',
}

/**
 * 增长官 2026-12-03 交来的站外落地地址（AI 推荐、访客落地、GSC 404 示例）：每条要么 301 到真实页面，
 * 要么是有意的 404（写明原因）。新的站外旧地址按同样方式加在这里。
 */
const REPORTED: readonly (readonly [SiteId, string, string | { readonly notFound: string }])[] = [
  ['east', '/ko/manseryeok', '/ko/만세력'],
  ['east', '/en.html', '/'],
  ['east', '/zh-hant/tarot', '/zh-hant/塔羅'],
  ['east', '/zh-hant/塔罗', '/zh-hant/塔羅'],
  ['east', '/zh-hant/塔罗/是非', '/zh-hant/塔羅/是非'],
  ['east', '/zh-hant/八字/大运', '/zh-hant/八字/大運'],
  ['east', '/zh-hant/八字/身强身弱', '/zh-hant/八字/身強身弱'],
  ['east', '/zh-hans/紫微斗數排盤', '/zh-hans/紫微斗数排盘'],
  ['east', '/zh-hans/命盤查詢', '/zh-hans/命盘查询'],
  ['east', '/zh-hant/about', { notFound: '东方站没有关于页' }],
  ['east', '/zh-hant/docs', { notFound: '东方站没有文档页' }],
  ['east', '/zh-hant/numerology-calculator', { notFound: '数字命理只在西方站，两站不互相跳转' }],
  ['east', '/zh-hant/x', { notFound: '无意义地址' }],
  ['east', '/zh-hant/blog/welcome', { notFound: '模板示例博客已删除' }],
  ['east', '/ko/blog/tags/guide', { notFound: '模板示例博客已删除' }],
  ['west', '/x', { notFound: '无意义地址' }],
  ['west', '/blog/welcome', { notFound: '模板示例博客已删除' }],
  ['west', '/blog/tags/announcement', { notFound: '模板示例博客已删除' }],
  ['west', '/(auth)/login', { notFound: '路由文件名，不是页面' }],
  ['west', '/s/sample/PVUV-LEAK-TEST-SHARE-DGL51B', { notFound: '测试用分享地址' }],
]

describe('站外引用的错误地址', () => {
  it.each(REPORTED)('%s %s', (site, from, expected) => {
    expect(real[site].has(from), '来源不能是真实页面').toBe(false)
    if (typeof expected === 'string') {
      expect(legacyPath(site, from)).toBe(expected)
      expect(real[site].has(expected), `${expected} 应是真实页面`).toBe(true)
    } else expect(legacyPath(site, from)).toBeNull()
  })

  it('整条地址对应表：目标都是真实页面，来源都不是', () => {
    for (const site of ['east', 'west'] as const)
      for (const [from, to] of Object.entries(LEGACY_EXACT_PATHS[site])) {
        expect(real[site].has(from), `${site} ${from}`).toBe(false)
        expect(real[site].has(to), `${site} ${from} → ${to}`).toBe(true)
      }
  })

  it('简繁混写：每个繁中 / 简中页面用另一种写法的路径都跳到它自己；真实页面不被改写', () => {
    const prefix = { 'zh-Hant': '/zh-hant', 'zh-Hans': '/zh-hans' } as const
    let checked = 0
    for (const page of pages) {
      if (page.locale !== 'zh-Hant' && page.locale !== 'zh-Hans') continue
      const own = localizedPath(page.path, page.locale)
      expect(legacyPath('east', own), own).toBeNull()
      const other = pageAlternates(page)?.[page.locale === 'zh-Hant' ? 'zh-Hans' : 'zh-Hant']
      if (!other || other === page.path) continue
      const mixed = `${prefix[page.locale]}${other}`
      expect(legacyPath('east', mixed), mixed).toBe(own)
      checked++
    }
    expect(checked).toBeGreaterThan(50)
  })

  it('简繁改写后没有对应页面的保持 404，不先跳一次', () => {
    for (const path of [
      '/zh-hant/塔罗/nonexistent',
      '/zh-hant/塔罗/是非/typo',
      '/zh-hans/命盤查詢/x',
    ])
      expect(legacyPath('east', path), path).toBeNull()
  })

  it('繁中 / 简中页面清单（legacy-zh-pages.gen.ts）与公开页面一致', () => {
    const expected = [...real.east].filter((path) => /^\/zh-han[st]\//.test(path)).sort()
    if (process.env.UPDATE_ZH_PAGES) {
      writeFileSync(
        new URL('./legacy-zh-pages.gen.ts', import.meta.url),
        `// 由 legacy-paths.test.ts 生成（UPDATE_ZH_PAGES=1 运行该测试即更新），不要手改。\n` +
          `// 东方站繁中 / 简中的全部公开页面路径：简繁混写的旧地址只在改写后命中这里时 301（legacy-paths.ts）。\n` +
          `export const ZH_PAGE_PATHS: ReadonlySet<string> = new Set([\n${expected.map((path) => `  '${path}',\n`).join('')}])\n`,
      )
      return
    }
    expect(
      [...ZH_PAGE_PATHS].sort(),
      '页面有增减：用 UPDATE_ZH_PAGES=1 重新运行本测试更新 legacy-zh-pages.gen.ts',
    ).toEqual(expected)
  })

  it('经站点闸门 301，保留查询参数，目标地址已编码', () => {
    const result = siteGateDecision(
      new Request(`${ORIGIN.east}/ko/manseryeok?utm_source=chatgpt.com`),
      templateConfig,
    )
    expect(result.kind).toBe('redirect')
    if (result.kind !== 'redirect') return
    expect(result.response.status).toBe(301)
    expect(result.response.headers.get('location')).toBe(
      `${ORIGIN.east}${encodeURI('/ko/만세력')}?utm_source=chatgpt.com`,
    )
    // 已编码的来源同样识别
    const encoded = siteGateDecision(
      new Request(`${ORIGIN.east}${encodeURI('/zh-hant/八字/大运')}`),
      templateConfig,
    )
    expect(encoded.kind === 'redirect' && encoded.response.headers.get('location')).toBe(
      `${ORIGIN.east}${encodeURI('/zh-hant/八字/大運')}`,
    )
  })
})
