#!/usr/bin/env node
// 页面上显示的星座符号（♈–♓、⛎）与 ♀ ♂ 必须带 U+FE0E（文字样式选择符），否则苹果等平台会画成彩色表情，
// 与 ☉ ☽ ℞ 等线条字形不是一套。扫描源码与文案（测试、内容正文除外：内容正文在构建时经 textGlyphs 统一处理），
// 这些符号后面没跟 U+FE0E（字面字符或 ︎ 转义）就报错。
// 改法：常量用 @xuanxue/ui/text-glyph 的 ZODIAC_GLYPHS，任意文本过一遍 textGlyphs，或直接在符号后写 ︎。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isMain } from './lib/is-main.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const SCOPE =
  /^(?:apps\/[^/]+\/(?:src|messages)|packages\/[^/]+\/src|plugins\/[^/]+\/(?:src|messages))\//
const SOURCE = /\.(?:ts|tsx|mts|mjs|js|jsx|json)$/
const TEST = /(?:^|\/)(?:test|tests|__tests__|__fixtures__|e2e)\/|\.test\.[^/]+$/
// 定义处本身要列出这些符号（Biome 会把 \u 转义写回原字符），不查
const DEFINITION = 'packages/ui/src/text-glyph.ts'
// 符号后面既不是 U+FE0E / U+FE0F，也不是源码里的 ︎ 转义
const BARE_GLYPH = /[♈-♓⛎♀♂](?![︎️]|\\u[fF][eE]0[eE])/g

export function inScope(path) {
  return path !== DEFINITION && SCOPE.test(path) && SOURCE.test(path) && !TEST.test(path)
}

/** 一个文件里没带文字样式选择符的符号：[{ line, glyph }] */
export function bareGlyphs(source) {
  const found = []
  for (const [index, line] of source.split('\n').entries())
    for (const match of line.matchAll(BARE_GLYPH)) found.push({ line: index + 1, glyph: match[0] })
  return found
}

export function checkTextGlyphs(root, files) {
  const failures = []
  for (const file of files.filter(inScope))
    for (const { line, glyph } of bareGlyphs(readFileSync(resolve(root, file), 'utf8')))
      failures.push(`${file}:${line} 「${glyph}」没带 U+FE0E`)
  return failures
}

if (isMain(import.meta.url)) {
  // 含未提交的新文件：本地跑 pnpm check 时新建的文件也要查
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
  const failures = checkTextGlyphs(ROOT, files)
  if (failures.length) {
    console.error(
      `星座符号会在苹果等平台画成彩色表情：\n${failures.map((f) => `  ${f}`).join('\n')}\n` +
        '改用 @xuanxue/ui/text-glyph 的 ZODIAC_GLYPHS / textGlyphs，或在符号后写 \\uFE0E。',
    )
    process.exit(1)
  }
  console.log('星座符号文字样式检查通过')
}
