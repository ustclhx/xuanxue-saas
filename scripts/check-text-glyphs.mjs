#!/usr/bin/env node
// 我们自己输出的星座符号（♈–♓、⛎）与 ♀ ♂ 必须紧跟 U+FE0E（文字样式选择符），否则苹果等平台会画成彩色表情，
// 与 ☉ ☽ ℞ 等线条字形不是一套；跟 U+FE0F 等于明确要表情样式，同样报错。
// 只扫源码与文案里的代码（注释不算），测试、内容正文不扫：正文里的符号由全局样式 font-variant-emoji: text 处理。
// 改法：常量用 @xuanxue/ui/text-glyph 的 ZODIAC_GLYPHS / textGlyphs，或直接在符号后写 ︎。
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { LanguageVariant, SyntaxKind } from 'typescript/unstable/ast'
import { createScanner } from 'typescript/unstable/ast/scanner'
import { isMain } from './lib/is-main.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const SCOPE =
  /^(?:apps\/[^/]+\/(?:src|messages)|packages\/[^/]+\/src|plugins\/[^/]+\/(?:src|messages))\//
const SOURCE = /\.(?:ts|tsx|mts|mjs|js|jsx|json)$/
const TEST = /(?:^|\/)(?:test|tests|__tests__|__fixtures__|e2e)\/|\.test\.[^/]+$/
// 定义处本身要列出这些符号（Biome 会把 \u 转义写回原字符），不查
const DEFINITION = 'packages/ui/src/text-glyph.ts'
// 符号后面不是 U+FE0E，也不是源码里的 ︎ 转义（跟 U+FE0F 也算没带）
const BARE_GLYPH = /[♈-♓⛎♀♂](?!︎|\\u[fF][eE]0[eE])/g

export function inScope(path) {
  return path !== DEFINITION && SCOPE.test(path) && SOURCE.test(path) && !TEST.test(path)
}

const TRIVIA = new Set([
  SyntaxKind.WhitespaceTrivia,
  SyntaxKind.NewLineTrivia,
  SyntaxKind.SingleLineCommentTrivia,
  SyntaxKind.MultiLineCommentTrivia,
])
const EXPRESSION_END = new Set([
  SyntaxKind.Identifier,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateTail,
  SyntaxKind.CloseParenToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.CloseBraceToken,
  SyntaxKind.ThisKeyword,
  SyntaxKind.SuperKeyword,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
  SyntaxKind.PlusPlusToken,
  SyntaxKind.MinusMinusToken,
])

/** 把注释换成等长空白（保留换行，行号不变）；JSON 没有注释，原样返回 */
export function stripComments(source, path = 'x.tsx') {
  if (path.endsWith('.json')) return source
  const scanner = createScanner(false, LanguageVariant.JSX, source)
  // 模板字符串 `${` 里的花括号层数：遇到匹配的 } 时让扫描器接着读模板文字，避免把模板里的 // 当成注释
  const templates = []
  let out = ''
  let last = 0
  // 前一个有效记号：它之后的 / 是正则开头还是除号（表达式结尾之后才是除号）
  let previous = SyntaxKind.Unknown
  for (let position = -1; ; ) {
    let kind = scanner.scan()
    if (kind === SyntaxKind.EndOfFile) break
    // 扫描器没有前进（不完整的语法）时停止，后面按原文检查
    if (scanner.getTokenEnd() <= position) break
    position = scanner.getTokenEnd()
    if (kind === SyntaxKind.CloseBraceToken && templates.length && templates.at(-1) === 0) {
      kind = scanner.reScanTemplateToken(false)
      position = scanner.getTokenEnd()
      if (kind === SyntaxKind.TemplateTail) templates.pop()
      previous = kind
      continue
    }
    if (
      (kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) &&
      !EXPRESSION_END.has(previous)
    ) {
      kind = scanner.reScanSlashToken()
      position = scanner.getTokenEnd()
    }
    if (!TRIVIA.has(kind)) previous = kind
    if (kind === SyntaxKind.TemplateHead) templates.push(0)
    else if (kind === SyntaxKind.OpenBraceToken && templates.length)
      templates[templates.length - 1] += 1
    else if (kind === SyntaxKind.CloseBraceToken && templates.length)
      templates[templates.length - 1] -= 1
    else if (
      kind === SyntaxKind.SingleLineCommentTrivia ||
      kind === SyntaxKind.MultiLineCommentTrivia
    ) {
      const start = scanner.getTokenFullStart()
      const end = scanner.getTokenEnd()
      out += source.slice(last, start) + source.slice(start, end).replace(/[^\n]/g, ' ')
      last = end
    }
  }
  return out + source.slice(last)
}

/** 一段代码里没带文字样式选择符的符号：[{ line, glyph }] */
export function bareGlyphs(source, path) {
  const found = []
  for (const [index, line] of stripComments(source, path).split('\n').entries())
    for (const match of line.matchAll(BARE_GLYPH)) found.push({ line: index + 1, glyph: match[0] })
  return found
}

export function checkTextGlyphs(root, files) {
  const failures = []
  for (const file of files.filter(inScope)) {
    const path = resolve(root, file)
    // 已删除但未暂存的文件仍在 git ls-files 里
    if (!existsSync(path)) continue
    for (const { line, glyph } of bareGlyphs(readFileSync(path, 'utf8'), file))
      failures.push(`${file}:${line} 「${glyph}」没带 U+FE0E`)
  }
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
        '改用 @xuanxue/ui/text-glyph 的 ZODIAC_GLYPHS / textGlyphs，或在符号后写 \\uFE0E（不要用 U+FE0F）。',
    )
    process.exit(1)
  }
  console.log('星座符号文字样式检查通过')
}
