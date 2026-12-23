import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// 工具页上每一张让访客填写的表单都要接上按返回键的核对（return-check.ts）：用 ToolForm，或自己在 onInput 里调用 pageFilled()。
const FEATURES = fileURLToPath(new URL('../', import.meta.url))
const DIRS = ['tools', 'daily', 'readings', 'east-content', 'east-en', 'west-content']
/** 不涉及个人内容的表单与原因 */
const ALLOWED: Record<string, string> = {
  'east-content/almanac/tool-page.tsx': '只选要查的日期，不是出生资料',
}

it('工具页的原生表单都登记了填写内容', () => {
  const missing = DIRS.flatMap((dir) =>
    readdirSync(`${FEATURES}${dir}`, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
      .map((file) => `${dir}/${file}`),
  ).filter((file) => {
    const source = readFileSync(`${FEATURES}${file}`, 'utf8')
    return /<form[\s>]/.test(source) && !source.includes('pageFilled(') && !(file in ALLOWED)
  })
  expect(missing, '改用 ToolForm，或在 <form> 的 onInput 里调用 pageFilled()').toEqual([])
})
