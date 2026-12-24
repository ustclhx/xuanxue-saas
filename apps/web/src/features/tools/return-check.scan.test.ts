import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// 工具页上每一张让访客填写的表单都要接上按返回键的核对（return-check.ts）：用 ToolForm，或自己在 onInput 里调用 pageFilled()。
const FEATURES = fileURLToPath(new URL('../', import.meta.url))
const DIRS = [
  'tools',
  'daily',
  'readings',
  'east-content',
  'east-en',
  'west-content',
  'profiles',
  'marketing',
]
/** 不涉及个人内容、或所在页面不进浏览器缓存的表单与原因 */
const ALLOWED: Record<string, string> = {
  'east-content/almanac/tool-page.tsx': '只选要查的日期，不是出生资料',
  'profiles/profile-editor.tsx': '在应用区，登录后的页面不进浏览器的前进后退缓存',
}

/** 每张原生表单各看自己的开始标签，返回没有登记的有几张 */
function unregisteredForms(source: string): number {
  return [...source.matchAll(/<form(?=[\s>])/g)].filter(({ index }) => {
    let depth = 0
    let end = index
    for (; end < source.length; end++) {
      const char = source[end]
      if (char === '{') depth++
      else if (char === '}') depth--
      else if (char === '>' && depth === 0) break
    }
    return !source.slice(index, end).includes('pageFilled(')
  }).length
}

it('工具页的原生表单都登记了填写内容', () => {
  const missing = DIRS.flatMap((dir) =>
    readdirSync(`${FEATURES}${dir}`, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
      .map((file) => `${dir}/${file}`),
  ).filter(
    (file) =>
      !(file in ALLOWED) && unregisteredForms(readFileSync(`${FEATURES}${file}`, 'utf8')) > 0,
  )
  expect(missing, '改用 ToolForm，或在 <form> 的 onInput 里调用 pageFilled()').toEqual([])
})

it('同一文件里第一张登记了，第二张漏掉也查得出来', () => {
  const first = '<form onSubmit={(e) => void go(e)} onInput={() => pageFilled()}><i /></form>'
  expect(unregisteredForms(first)).toBe(0)
  expect(unregisteredForms(`${first}<form onSubmit={(e) => void go(e)}><i /></form>`)).toBe(1)
})
