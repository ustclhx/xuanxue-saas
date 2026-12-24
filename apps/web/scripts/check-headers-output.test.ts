import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseJsonc } from '../../../scripts/production/check-wrangler-envs.mjs'
import {
  ALLOWED_RULES,
  DIRECT_FILES,
  findConfigProblems,
  findHeadersProblems,
  findRoutingProblems,
  rulesOverlap,
} from './check-headers-output.mjs'

const PUBLIC_HEADERS = new URL('../public/_headers', import.meta.url)

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

function file(path: string, content = '') {
  mkdirSync(join(dir, path, '..'), { recursive: true })
  writeFileSync(join(dir, path), content)
}

async function publicHeaders() {
  const { readFileSync } = await import('node:fs')
  return readFileSync(PUBLIC_HEADERS, 'utf8')
}

describe('构建产物的 _headers 与 /assets/', () => {
  it('仓库的 public/_headers 原样复制后满足全部规则', async () => {
    dir = mkdtempSync(join(tmpdir(), 'headers-'))
    file('client/_headers', await publicHeaders())
    file('client/assets/main-Ab3_x-9Z.js')
    file('client/assets/main-Ab3_x-9Z.js.map')
    expect(findHeadersProblems(dir)).toEqual([])
  })

  it('第二份 _headers（如构建插件另行输出）构建失败', async () => {
    dir = mkdtempSync(join(tmpdir(), 'headers-'))
    file('client/_headers', await publicHeaders())
    file('client/og/_headers', '/og/*\n  Cache-Control: public, max-age=86400\n')
    expect(findHeadersProblems(dir).join('\n')).toMatch(/恰好有一份/)
  })

  it('缺少玄学自有规则或 /assets/ 规则时构建失败', () => {
    dir = mkdtempSync(join(tmpdir(), 'headers-'))
    file('client/_headers', '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n')
    const problems = findHeadersProblems(dir).join('\n')
    expect(problems).toMatch(/\/og\/\*/)
    expect(problems).toMatch(/\/geo\/\*/)
    expect(problems).toMatch(/\/fonts\/share-card\/\*/)
  })

  it('/assets/ 下固定文件名的文件构建失败', async () => {
    dir = mkdtempSync(join(tmpdir(), 'headers-'))
    file('client/_headers', await publicHeaders())
    file('client/assets/logo.svg')
    expect(findHeadersProblems(dir).join('\n')).toMatch(/assets\/logo\.svg/)
  })

  it('/assets/ 下类型没有登记的文件构建失败，不等到发版才停；source map 不算', async () => {
    dir = mkdtempSync(join(tmpdir(), 'headers-'))
    file('client/_headers', await publicHeaders())
    file('client/assets/index-AbCd_123.js.map')
    expect(findHeadersProblems(dir)).toEqual([])
    file('client/assets/data-AbCd_123.xyz')
    expect(findHeadersProblems(dir).join('\n')).toMatch(/data-AbCd_123\.xyz 的类型没有登记/)
    file('client/assets/big-AbCd_123.js', 'x'.repeat(1024 * 1024 + 1))
    expect(findHeadersProblems(dir).join('\n')).toMatch(/big-AbCd_123\.js 超过/)
  })

  it('静态目录 public/assets/ 下的文件即使名字像指纹也构建失败', async () => {
    dir = mkdtempSync(join(tmpdir(), 'headers-'))
    file('dist/client/_headers', await publicHeaders())
    file('public/assets/notice-20261213.txt')
    file('dist/client/assets/notice-20261213.txt')
    expect(findHeadersProblems(join(dir, 'dist')).join('\n')).not.toMatch(/notice/)
    expect(findHeadersProblems(join(dir, 'dist'), join(dir, 'public')).join('\n')).toMatch(
      /public\/assets\/notice-20261213\.txt/,
    )
  })
})

describe('不存在的静态文件不带长期缓存', () => {
  const { assets } = parseJsonc(
    readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'),
  ) as { assets: { run_worker_first: string[] } }

  it('仓库的 run_worker_first 通过；页面 HTML 与内容正文（含转义写法）都先到 Worker', () => {
    expect(
      findRoutingProblems(assets.run_worker_first, [
        '/assets/main-Ab3_x-9Z.js',
        '/og/zh-hant/%E5%85%AB%E5%AD%97.png',
        '/index.html',
        '/zh-hant/%E5%85%AB%E5%AD%97.html',
        '/_data/readings-email/en.json',
        '/%5Fdata/readings-email/en.json',
        '/zh-hant%2Ehtml',
      ]),
    ).toEqual([])
  })

  it('改回排除写法、整站先到 Worker 或多出未归类的文件时报错', () => {
    expect(findRoutingProblems(['/*', '!/assets/*']).join('\n')).toMatch(/!\/assets\/\*.*删掉这条/)
    expect(findRoutingProblems(['/*']).join('\n')).toMatch(/不要写 "\/\*"/)
    expect(findRoutingProblems(assets.run_worker_first, ['/private.json']).join('\n')).toMatch(
      /private\.json/,
    )
  })

  it.each([
    '!/assets/*.css',
    '!/assets/index-*',
    '!/fonts/*.woff2',
    '!/fonts/share-card/*',
    '!/geo/places/v2/*',
    '!/images/favicon-*',
    '!/og/east/*',
    '!/tarot/cups-*',
    '!/*.css',
    '!/pricing',
    '/assets/*.js',
    '/fonts/*.woff2',
    '/geo/*',
    '/images/*.png',
    '/og/west/*',
    '/tarot/*',
    '/*.webp',
  ])('只覆盖一部分文件的规则也报错：%s', (rule) => {
    const problems = findRoutingProblems([...assets.run_worker_first, rule])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`${rule} `)
    expect(problems[0]).toContain('ALLOWED_RULES')
  })

  it('准许清单与仓库现有规则一致；清单里混进能碰到直出目录的规则也报错', () => {
    expect([...assets.run_worker_first].sort()).toEqual([...ALLOWED_RULES].sort())
    for (const dir of DIRECT_FILES)
      for (const rule of [`!${dir}`, dir])
        expect(findRoutingProblems([rule], [], [rule]).join('\n'), rule).toContain('会碰到直出目录')
    expect(findRoutingProblems(['!/a*'], [], ['!/a*']).join('\n')).toContain('/assets/*')
  })

  it('规则重叠按两边的通配符判断', () => {
    expect(rulesOverlap('/*.css', '/assets/*')).toBe(true)
    expect(rulesOverlap('/tarot/cups-*', '/tarot/*.webp')).toBe(true)
    expect(rulesOverlap('/tarot/SOURCES.md', '/tarot/*.webp')).toBe(false)
    expect(rulesOverlap('/@*', '/assets/*')).toBe(false)
  })

  it('某个环境另写了 assets：一样检查', () => {
    expect(findConfigProblems({ assets, env: { staging: {} } })).toEqual([])
    const production = { assets: { run_worker_first: ['!/assets/*.css'] } }
    expect(findConfigProblems({ assets, env: { production } }).join('\n')).toMatch(
      /\[production\].*!\/assets\/\*\.css/,
    )
    expect(findConfigProblems({ assets, env: { production: { assets: {} } } })).toHaveLength(1)
  })

  it('`!` 规则盖住正向规则的文件仍会直出：报错', () => {
    const page = '/zh-hant/%E5%85%AB%E5%AD%97.html'
    expect(findRoutingProblems(['/*.html'], [page])).toEqual([])
    expect(findRoutingProblems(['/*.html', '!/zh-hant/*'], [page]).join('\n')).toMatch(
      /不经 Worker 直接公开.*zh-hant/,
    )
  })
})
