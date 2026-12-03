import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { TOJEONG_SHARE_PARAMS } from '../east-content/tojeong/paths.ts'
import { MOON_YEAR_PARAM } from '../west-content/moon/paths.ts'
import {
  CONTENT_SEARCH_KEYS,
  contentLoaderDeps,
  optionalEnum,
  optionalString,
  optionalUuid,
  requiredUuid,
} from './search.ts'

describe('路由 search 校验', () => {
  it('optionalString 接受字符串，数字与布尔值转为字符串，其他视为未提供', () => {
    expect(optionalString('x')).toBe('x')
    expect(optionalString(123)).toBe('123')
    expect(optionalString(true)).toBe('true')
    expect(optionalString(undefined)).toBeUndefined()
    expect(optionalString({ a: 1 })).toBeUndefined()
    expect(optionalString('a'.repeat(256), 255)).toBeUndefined()
  })

  it('optionalEnum 只接受列出的值', () => {
    expect(optionalEnum('stripe', ['stripe', 'paypal'])).toBe('stripe')
    expect(optionalEnum('other', ['stripe', 'paypal'])).toBeUndefined()
  })

  it('requiredUuid 不合法时抛错', () => {
    expect(requiredUuid('0195f3b2-6c1e-7d4a-9b2f-1a2b3c4d5e6f', 'id')).toBe(
      '0195f3b2-6c1e-7d4a-9b2f-1a2b3c4d5e6f',
    )
    expect(() => requiredUuid('nope', 'id')).toThrow('id')
  })

  it('UUID 规则与 z.uuid() 一致：校验版本与变体', () => {
    expect(optionalUuid('0195F3B2-6C1E-7D4A-9B2F-1A2B3C4D5E6F')).toBeDefined()
    expect(optionalUuid('00000000-0000-0000-0000-000000000000')).toBeDefined()
    expect(optionalUuid('0195f3b2-6c1e-0d4a-9b2f-1a2b3c4d5e6f')).toBeUndefined()
    expect(optionalUuid('0195f3b2-6c1e-7d4a-cb2f-1a2b3c4d5e6f')).toBeUndefined()
    expect(optionalUuid(42)).toBeUndefined()
    expect(() => requiredUuid('0195f3b2-6c1e-9d4a-9b2f-1a2b3c4d5e6f', 'id')).toThrow('id')
  })
})

describe('内容路由 loaderDeps', () => {
  it('只取 loader 读的参数，无关参数（utm 等）不改变依赖', () => {
    expect(contentLoaderDeps({ utm_source: 'x', fbclid: 'y' })).toEqual({})
    expect(contentLoaderDeps({ utm_source: 'x', date: '2026-12-03' })).toEqual({
      date: '2026-12-03',
    })
    expect(contentLoaderDeps({ gwae: 463, year: 2027, ref: 'a' })).toEqual({
      gwae: 463,
      year: 2027,
    })
  })

  it('键名覆盖各集合 loader 读取的查询参数', () => {
    expect(CONTENT_SEARCH_KEYS).toEqual(
      expect.arrayContaining(['date', ...TOJEONG_SHARE_PARAMS, MOON_YEAR_PARAM]),
    )
  })

  it.each(['$slug.tsx', '$section/$item.tsx'])('%s 的 loaderDeps 经 contentLoaderDeps', (file) => {
    // 整串 search 作依赖会让带 utm 参数的预渲染页水合失败、canonical 与 hreflang 各多一份；改用 contentLoaderDeps
    const source = readFileSync(new URL(`../../routes/${file}`, import.meta.url), 'utf8')
    expect(source).toContain('loaderDeps: ({ search }) => contentLoaderDeps(search)')
  })
})
