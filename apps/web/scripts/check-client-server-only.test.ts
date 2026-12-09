import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  findServerOnlyModules,
  isBundlerRuntime,
  isForwardOnly,
  isStringConstant,
  sourcePackages,
} from './check-client-server-only.mjs'

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

function script(path: string, code: string, map?: string[] | string) {
  mkdirSync(join(dir, path, '..'), { recursive: true })
  writeFileSync(join(dir, path), code)
  if (map !== undefined)
    writeFileSync(
      join(dir, `${path}.map`),
      typeof map === 'string' ? map : JSON.stringify({ version: 3, sources: map }),
    )
}

const POSTGRES = '../../../../node_modules/.pnpm/postgres@3.4.9/node_modules/postgres/src/bytes.js'

describe('客户端包不得打包服务端依赖', () => {
  it('常规分包混入真实驱动模块时按 sourcemap 来源报出，不依赖代码里的字符串；子目录与 .mjs 同样扫描', () => {
    dir = mkdtempSync(join(tmpdir(), 'client-server-only-'))
    // 模拟账单路由分包只打包了 postgres 的 src/bytes.js：代码里只有 Buffer.allocUnsafe，没有类名特征
    script('assets/billing-Abc123.js', 'const b=Buffer.allocUnsafe(1);export{b};', [
      '../../src/routes/app/$slug/billing.tsx',
      POSTGRES,
    ])
    script('assets/nested/billing.js', 'const b=Buffer.allocUnsafe(1);export{b};', [POSTGRES])
    script('scripts/billing.js', 'const b=Buffer.allocUnsafe(1);export{b};', [POSTGRES])
    script('assets/billing.mjs', 'const b=Buffer.allocUnsafe(1);export{b};', [POSTGRES])
    script('scripts/nested/pay-Def456.js', 'export const x=1;', [
      '../../../../../node_modules/.pnpm/stripe@23.0.0/node_modules/stripe/esm/stripe.esm.worker.js',
    ])
    // 有映射、来源全是项目自身模块：说明文字里提到 api.stripe.com / PostgresError 也不算
    script('assets/clean-Ghi789.js', 'const t="see api.stripe.com, PostgresError";export{t};', [
      '../../../../node_modules/.pnpm/react@19.2.0/node_modules/react/index.js',
      '../../src/features/billing/stripe-copy.ts',
    ])
    expect(findServerOnlyModules(dir).map(({ file, package: name }) => [file, name])).toEqual([
      [join('assets', 'billing-Abc123.js'), 'postgres'],
      [join('assets', 'billing.mjs'), 'postgres'],
      [join('assets', 'nested', 'billing.js'), 'postgres'],
      [join('scripts', 'billing.js'), 'postgres'],
      [join('scripts', 'nested', 'pay-Def456.js'), 'stripe'],
    ])
  })

  it('缺少、无法解析或来源列表为空的 sourcemap：只放行纯转发，含实际代码时报出', () => {
    dir = mkdtempSync(join(tmpdir(), 'client-server-only-'))
    script('assets/forward-1.js', 'import{p as e}from"./client-1.js";export{e as getCount};')
    script('assets/code-2.js', 'const b=Buffer.allocUnsafe(1);export{b};')
    script('assets/broken-3.js', 'const b=Buffer.allocUnsafe(1);export{b};', '{not json')
    script('assets/forward-broken-4.js', 'export{a}from"./a.js";', '{not json')
    // 能读成 JSON、但来源列表为空或含 null / 空字符串的映射同样无法核对来源
    script('assets/empty-5.js', 'const b=Buffer.allocUnsafe(1);export{b};', [])
    script(
      'assets/null-6.js',
      'const b=Buffer.allocUnsafe(1);export{b};',
      JSON.stringify({ version: 3, sources: [null], mappings: 'AAAA' }),
    )
    script('assets/blank-7.js', 'const b=Buffer.allocUnsafe(1);export{b};', [''])
    script('assets/forward-empty-8.js', 'export{a}from"./a.js";', [])
    expect(findServerOnlyModules(dir)).toEqual([
      { file: join('assets', 'blank-7.js'), reason: 'invalid-sourcemap' },
      { file: join('assets', 'broken-3.js'), reason: 'invalid-sourcemap' },
      { file: join('assets', 'code-2.js'), reason: 'missing-sourcemap' },
      { file: join('assets', 'empty-5.js'), reason: 'invalid-sourcemap' },
      { file: join('assets', 'null-6.js'), reason: 'invalid-sourcemap' },
    ])
  })

  it('项目：只放行无来源的打包器运行时分包；同名但引入模块或体积过大时照常报出', () => {
    dir = mkdtempSync(join(tmpdir(), 'client-server-only-'))
    const runtime = 'var e=Object.create,t=Object.defineProperty;export{e as n,t as r};'
    script('assets/rolldown-runtime-A1.js', runtime)
    script('assets/rolldown-runtime-B2.js', `import"./pg-1.js";${runtime}`)
    script('assets/rolldown-runtime-C3.js', `${runtime}/*${'x'.repeat(5000)}*/`)
    script('assets/other-runtime-D4.js', runtime)
    expect(isBundlerRuntime('rolldown-runtime-A1.js', runtime)).toBe(true)
    expect(findServerOnlyModules(dir)).toEqual([
      { file: join('assets', 'other-runtime-D4.js'), reason: 'missing-sourcemap' },
      { file: join('assets', 'rolldown-runtime-B2.js'), reason: 'missing-sourcemap' },
      { file: join('assets', 'rolldown-runtime-C3.js'), reason: 'missing-sourcemap' },
    ])
  })

  it('项目：只放行来源为空的纯字符串常量块（?raw 文本）；带插值、引入或其他语句时照常报出', () => {
    dir = mkdtempSync(join(tmpdir(), 'client-server-only-'))
    const raw = 'var e=`## 标题\n\n正文 \\` 与 $5、\\${x}`;export{e as default};'
    const emptyMap: string[] = []
    script('assets/sample-A1.js', raw, emptyMap)
    script(
      'assets/sample-B2.js',
      'var e=`${Buffer.allocUnsafe(1)}`;export{e as default};',
      emptyMap,
    )
    script('assets/sample-C3.js', `import"./pg-1.js";${raw}`, emptyMap)
    script('assets/sample-D4.js', 'var e="a";Buffer.allocUnsafe(1);export{e as default};', emptyMap)
    expect(isStringConstant(raw)).toBe(true)
    expect(isStringConstant(`var e="a\\"b";export{e as default}`)).toBe(true)
    expect(isStringConstant('var e="a";export{f as default};')).toBe(false)
    expect(findServerOnlyModules(dir)).toEqual([
      { file: join('assets', 'sample-B2.js'), reason: 'invalid-sourcemap' },
      { file: join('assets', 'sample-C3.js'), reason: 'invalid-sourcemap' },
      { file: join('assets', 'sample-D4.js'), reason: 'invalid-sourcemap' },
    ])
  })

  it('包名按 pnpm 路径取真实包，带作用域的包也认得', () => {
    expect(sourcePackages(POSTGRES)).toEqual(['postgres'])
    expect(
      sourcePackages(
        '../node_modules/.pnpm/@neondatabase+serverless@1.0.0/node_modules/@neondatabase/serverless/index.mjs',
      ),
    ).toContain('@neondatabase/serverless')
    expect(isForwardOnly('import"./a.js";export{b as c}from"./b.js";/* x */')).toBe(true)
    expect(
      isForwardOnly('import{a as b,c}from"./d.js";import e,{f}from"./g.js";export*from"./h.js";'),
    ).toBe(true)
    expect(isForwardOnly('export const a=Buffer.allocUnsafe(1);')).toBe(false)
    expect(isForwardOnly('export default function(){}')).toBe(false)
    expect(isForwardOnly('Buffer.allocUnsafe(1);export{}')).toBe(false)
  })
})
