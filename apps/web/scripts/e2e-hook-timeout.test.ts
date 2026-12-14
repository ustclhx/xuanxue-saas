import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * beforeAll 不受 `test.describe.configure({ timeout })` 与用例里 `test.setTimeout` 管，默认只有项目超时（30 秒）。
 * 在钩子里开浏览器页面的，开发服务器上很容易超过（Nightly #448：hydration-query 的 beforeAll 31 秒被关掉全部页面）。
 * 要求这类钩子在自己的函数体里调用 `test.setTimeout` / `testInfo.setTimeout` 给出上限。
 */
const e2eRoot = fileURLToPath(new URL('../e2e/', import.meta.url))

function specFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return specFiles(path)
    return name.endsWith('.spec.ts') ? [path] : []
  })
}

/** 每个 beforeAll 的参数列表与函数体 */
function beforeAllHooks(text: string) {
  const hooks: { params: string; body: string }[] = []
  for (const match of text.matchAll(/\btest\.beforeAll\(\s*async\s*\(([^)]*)\)\s*=>\s*\{/g)) {
    let depth = 1
    let i = (match.index ?? 0) + match[0].length
    const start = i
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === '{') depth++
      else if (text[i] === '}') depth--
    }
    hooks.push({ params: match[1] ?? '', body: text.slice(start, i) })
  }
  return hooks
}

describe('e2e 的 beforeAll 上限', () => {
  it('在 beforeAll 里开浏览器页面时，钩子自己设置超时', () => {
    const missing = specFiles(e2eRoot).flatMap((file) =>
      beforeAllHooks(readFileSync(file, 'utf8'))
        .filter(({ params }) => /\b(browser|page|context)\b/.test(params))
        .filter(({ body }) => !/\b(test|testInfo)\.setTimeout\(/.test(body))
        .map(() => relative(e2eRoot, file)),
    )
    expect(
      missing,
      '在这些 beforeAll 的开头调用 test.setTimeout(<毫秒>)：钩子默认只有项目超时 30 秒，describe.configure 的 timeout 不管钩子',
    ).toEqual([])
  })

  it('扫描能识别钩子（防止正则失效后静默通过）', () => {
    const hooks = beforeAllHooks(readFileSync(join(e2eRoot, 'hydration-query.spec.ts'), 'utf8'))
    expect(
      hooks.some(({ params, body }) => params.includes('browser') && body.includes('setTimeout')),
    ).toBe(true)
  })
})
