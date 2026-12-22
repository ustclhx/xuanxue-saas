import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { compareDirs, formatResult, normalize, sitemapLocs } from './compare-prerender.mjs'

function tree(files) {
  const dir = mkdtempSync(join(tmpdir(), 'compare-prerender-'))
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  return dir
}

test('相同的两份输出零差异；脚本与样式不参与比对', () => {
  const files = {
    'index.html': '<p>a</p>',
    'tarot/x.html': '<p>b</p>',
    '_dynamic/s/robots.txt': 'r',
  }
  const a = tree({ ...files, 'assets/a.js': '1' })
  const b = tree({ ...files, 'assets/a.js': '2' })
  try {
    const result = compareDirs(a, b)
    assert.equal(result.compared, 3)
    assert.deepEqual([result.onlyOld, result.onlyNew, result.changed], [[], [], []])
    assert.match(formatResult(result), /零差异/)
  } finally {
    rmSync(a, { recursive: true })
    rmSync(b, { recursive: true })
  }
})

test('内容不同、缺少或多出的文件都列出', () => {
  const a = tree({ 'index.html': '<p>same</p><p>old</p>', 'gone.html': 'x', 'sitemap.xml': 's' })
  const b = tree({ 'index.html': '<p>same</p><p>new</p>', 'added.html': 'y', 'sitemap.xml': 's' })
  try {
    const result = compareDirs(a, b)
    assert.deepEqual(result.onlyOld, ['gone.html'])
    assert.deepEqual(result.onlyNew, ['added.html'])
    assert.equal(result.changed.length, 1)
    assert.equal(result.changed[0].file, 'index.html')
    assert.equal(result.changed[0].index, '<p>same</p><p>'.length)
    assert.match(formatResult(result), /共 3 处差异/)
  } finally {
    rmSync(a, { recursive: true })
    rmSync(b, { recursive: true })
  }
})

test('构建日期不替换：日期不同的两份快照拒绝比对，同一天构建时内容里的日期变化照常算差异', () => {
  assert.equal(
    normalize('built 2026-12-22, updated 2026-01-01'),
    'built 2026-12-22, updated 2026-01-01',
  )
  const a = tree({ 'meta.json': '{"buildDate":"2026-12-21"}', 'a.html': 'd=2026-12-21' })
  const b = tree({
    'meta.json': '{"buildDate":"2026-12-22"}',
    'a.html': 'd=2026-12-22 u=2026-01-01',
  })
  const c = tree({
    'meta.json': '{"buildDate":"2026-12-22"}',
    'a.html': 'd=2026-12-22 u=2026-02-01',
  })
  try {
    assert.throws(() => compareDirs(a, b), /构建日期不同/)
    assert.equal(compareDirs(b, b).changed.length, 0)
    assert.equal(compareDirs(b, c).changed.length, 1)
  } finally {
    for (const dir of [a, b, c]) rmSync(dir, { recursive: true })
  }
})

test('预渲染随机生成的 CSP nonce 不算差异', () => {
  assert.equal(
    normalize(
      '<meta nonce="54ab0684-bf60-4e89-89b3-f2ab6a76b40d"/><meta property="csp-nonce" content="54ab0684-bf60-4e89-89b3-f2ab6a76b40d"/><script>{n:"54ab0684-bf60-4e89-89b3-f2ab6a76b40d"}</script> id=11111111-2222-3333-4444-555555555555',
    ),
    '<meta nonce="__NONCE__"/><meta property="csp-nonce" content="__NONCE__"/><script>{n:"__NONCE__"}</script> id=11111111-2222-3333-4444-555555555555',
  )
})

test('路由脱水脚本里的渲染时间戳不算差异，正文里同形的文字照常比对', () => {
  const tsr = (body) => `<script nonce="x" data-tsr-stream-part="">self.$_TSR={};${body}</script>`
  assert.equal(
    normalize(tsr('$R[11]={i:"__root__\\u0000",u:1797910514087,s:"success"} u:1797910514087')),
    tsr('$R[11]={i:"__root__\\u0000",u:__UPDATED_AT__,s:"success"} u:1797910514087'),
  )
  assert.equal(normalize(tsr('asOf:"x",nowMs:1797910515888,')), tsr('asOf:"x",nowMs:__NOW_MS__,'))
  // 正文与其他脚本里的同形文字不替换
  assert.equal(normalize('<p>nowMs:1797910515888</p>'), '<p>nowMs:1797910515888</p>')
  assert.equal(
    normalize('<script>var a={i:"x",u:1797910514087,s:1}</script>'),
    '<script>var a={i:"x",u:1797910514087,s:1}</script>',
  )
})

test('站点地图中的 loc 地址', () => {
  assert.deepEqual(
    sitemapLocs(
      '<sitemapindex><sitemap><loc>https://a.com/sitemap/en.xml</loc></sitemap><sitemap><loc> https://a.com/x?a=1&amp;b=2 </loc></sitemap></sitemapindex>',
    ),
    ['https://a.com/sitemap/en.xml', 'https://a.com/x?a=1&b=2'],
  )
})
