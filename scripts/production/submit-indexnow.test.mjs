import assert from 'node:assert/strict'
import test from 'node:test'
import {
  changedUrls,
  hasNoindexMeta,
  parseSitemap,
  snapshotSitemaps,
  submitChanged,
} from './submit-indexnow.mjs'

const SITE = 'https://own.example'
const url = (path, lastmod) =>
  `<url><loc>${SITE}${path}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}</url>`
const urlset = (...entries) => `<?xml version="1.0"?><urlset>${entries.join('')}</urlset>`

/**
 * 假站点：sitemap.xml 为索引，列出 children 里的子地图（另加一个他站子地图）；
 * maps 为子地图路径到内容（字符串）或 [状态码, 内容]；其余路径返回页面，noindex 的带 meta robots。
 */
function site({
  maps,
  children = Object.keys(maps),
  noindex = [],
  headerNoindex = [],
  missing = [],
  post = 200,
  delay = 0,
}) {
  const posts = []
  const pages = []
  const fetchImpl = async (input, init) => {
    const { origin, pathname } = new URL(input)
    if (init?.method === 'POST') {
      posts.push(JSON.parse(init.body))
      if (post === 'hang') throw Object.assign(new Error('aborted'), { name: 'TimeoutError' })
      return new Response('', { status: post })
    }
    if (origin !== SITE) throw new Error(`fetched other site ${input}`)
    if (pathname === '/sitemap.xml')
      return new Response(
        `<sitemapindex>${children.map((path) => `<sitemap><loc>${SITE}${path}</loc></sitemap>`).join('')}<sitemap><loc>https://other.example/sitemap/en.xml</loc></sitemap></sitemapindex>`,
      )
    if (pathname in maps) {
      const [status, body] = Array.isArray(maps[pathname]) ? maps[pathname] : [200, maps[pathname]]
      return new Response(body, { status })
    }
    pages.push(pathname)
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    if (missing.includes(pathname)) return new Response('', { status: 404 })
    const meta = noindex.includes(pathname) ? '<meta name="robots" content="noindex, follow">' : ''
    return new Response(`<html><head>${meta}</head></html>`, {
      headers: headerNoindex.includes(pathname) ? { 'x-robots-tag': 'noindex' } : {},
    })
  }
  return { fetchImpl, posts, pages }
}

const snapshot = async (fetchImpl) => {
  const lines = []
  const result = await snapshotSitemaps({
    baseUrls: [SITE],
    fetchImpl,
    write: (line) => lines.push(line),
  })
  return { before: result[SITE], log: lines.join('\n') }
}

const run = async (options) => {
  const lines = []
  const result = await submitChanged({
    baseUrl: SITE,
    key: 'secret-key',
    write: (line) => lines.push(line),
    ...options,
  })
  const log = lines.join('\n')
  // 每站恰好一行结果，且不泄露密钥
  assert.equal(log.match(/indexnow: own\.example result: /g)?.length, 1, log)
  assert.equal(log.includes('secret-key'), false)
  return { result, log }
}

test('changedUrls: new and lastmod-changed URLs; unchanged and blank<->date switches left out', () => {
  assert.deepEqual(
    changedUrls(
      { a: '2026-11-01', b: '2026-11-01', c: '', d: '', e: '2026-11-01', gone: '' },
      { a: '2026-11-01', b: '2026-12-04', c: '', d: '2026-12-01', e: '', new: '' },
    ),
    { added: ['new'], updated: ['b'] },
  )
})

test('a fix-only release with an unchanged sitemap submits nothing', async () => {
  const { fetchImpl, posts } = site({
    maps: { '/en.xml': urlset(url('/a', '2026-11-01'), url('/b')) },
  })
  const { before } = await snapshot(fetchImpl)
  const { result, log } = await run({ before, fetchImpl })
  assert.deepEqual(result, { status: 'submitted', count: 0 })
  assert.equal(posts.length, 0)
  assert.match(log, /result: submitted 0 URLs \(0 new, 0 updated\)/)
})

test('submits new and updated pages, excluding noindex and non-200 pages', async () => {
  const { fetchImpl, posts } = site({
    maps: {
      '/en.xml': urlset(
        url('/a', '2026-11-01'),
        url('/b', '2026-12-04'),
        url('/new'),
        url('/pair/ox-and-dragon'),
        url('/tarot-feelings/ten-of-swords'),
        url('/moved'),
      ),
    },
    noindex: ['/pair/ox-and-dragon'],
    headerNoindex: ['/tarot-feelings/ten-of-swords'],
    missing: ['/moved'],
  })
  const before = {
    children: [`${SITE}/en.xml`],
    urls: { [`${SITE}/a`]: '2026-11-01', [`${SITE}/b`]: '2026-11-01' },
  }
  const { result, log } = await run({ before, fetchImpl })
  assert.deepEqual(result, { status: 'submitted', count: 2 })
  assert.deepEqual(posts, [
    {
      host: 'own.example',
      key: 'secret-key',
      keyLocation: `${SITE}/indexnow.txt`,
      urlList: [`${SITE}/new`, `${SITE}/b`],
    },
  ])
  assert.match(log, /result: submitted 2 URLs \(4 new, 1 updated; 3 noindex or non-200 excluded\)/)
})

test('noindex meta is read as HTML attributes, whatever the spacing and quoting', () => {
  for (const tag of [
    '<meta name="robots" content="noindex, follow">',
    '<meta name = "robots" content = "noindex">',
    "<meta content='noindex' name='robots'>",
    '<meta name=robots content=noindex>',
    '<META NAME="Robots" CONTENT="NOINDEX">',
    '<meta name="bingbot" content="noindex">',
  ])
    assert.equal(hasNoindexMeta(`<head>${tag}</head>`), true, tag)
  for (const tag of [
    '<meta name="robots" content="index, follow">',
    '<meta name="description" content="noindex is discussed here">',
    '<meta property="og:title" content="noindex">',
  ])
    assert.equal(hasNoindexMeta(`<head>${tag}</head>`), false, tag)
})

test('caps the submission at the limit and says so in the log', async () => {
  const entries = Array.from({ length: 8 }, (_, i) => url(`/p${i}`, '2026-12-04'))
  const { fetchImpl, posts } = site({ maps: { '/en.xml': urlset(...entries) } })
  const before = { children: [`${SITE}/en.xml`], urls: { [`${SITE}/p0`]: '2026-11-01' } }
  const { result, log } = await run({ before, limit: 3, fetchImpl })
  assert.deepEqual(result, { status: 'submitted', count: 3 })
  assert.deepEqual(posts[0].urlList, [`${SITE}/p1`, `${SITE}/p2`, `${SITE}/p3`])
  assert.match(log, /8 changed URLs exceed the limit of 3, submitting the first 3 only/)
})

test('sitemaps that are not complete XML are rejected', () => {
  assert.throws(() => parseSitemap('<!doctype html><html>error</html>', '/en.xml'), /not a sitemap/)
  assert.throws(
    () => parseSitemap(`<urlset>${url('/a')}<url><loc>${SITE}/b</loc>`, '/en.xml'),
    /incomplete/,
  )
  assert.throws(
    () => parseSitemap('<urlset><url><lastmod>x</lastmod></url></urlset>', '/en.xml'),
    /malformed/,
  )
  assert.equal(parseSitemap(urlset(url('/a', '2026-11-01')), '/en.xml').entries.length, 1)
})

test('a broken or partial pre-deploy snapshot never turns old pages into new submissions', async () => {
  const full = {
    '/en.xml': urlset(url('/a'), url('/b')),
    '/ko.xml': urlset(url('/ko/a'), url('/ko/b')),
  }
  const deployed = site({ maps: full })
  const cases = {
    'child returns an HTML error page with 200': { ...full, '/ko.xml': '<html>maintenance</html>' },
    'child is truncated': { ...full, '/ko.xml': `<urlset>${url('/ko/a')}<url><loc>${SITE}/ko/b` },
    'child fails': { ...full, '/ko.xml': [503, ''] },
  }
  for (const [name, maps] of Object.entries(cases)) {
    const { before, log } = await snapshot(site({ maps }).fetchImpl)
    assert.equal(before, undefined, name)
    assert.match(log, /snapshot failed .*this site will submit 0 URLs/, name)
    const { result } = await run({ before, fetchImpl: deployed.fetchImpl })
    assert.deepEqual(result, { status: 'skipped', count: 0 }, name)
  }
  // 部署前索引里少了一个子地图：子地图清单不同，整站不提交
  const { before } = await snapshot(site({ maps: full, children: ['/en.xml'] }).fetchImpl)
  const { result, log } = await run({ before, fetchImpl: deployed.fetchImpl })
  assert.deepEqual(result, { status: 'skipped', count: 0 })
  assert.match(log, /compare: sitemap list changed \(1 -> 2 sitemaps\)/)
  // 旧格式、空的或被截断的快照文件
  for (const bad of [
    { [`${SITE}/a`]: '' },
    { children: [], urls: {} },
    { children: [`${SITE}/en.xml`] },
  ])
    assert.deepEqual((await run({ before: bad, fetchImpl: deployed.fetchImpl })).result, {
      status: 'skipped',
      count: 0,
    })
  assert.equal(deployed.posts.length, 0)
})

test('a broken post-deploy sitemap submits nothing, even for the intact child', async () => {
  const before = {
    children: [`${SITE}/en.xml`, `${SITE}/ko.xml`],
    urls: { [`${SITE}/a`]: '', [`${SITE}/ko/a`]: '' },
  }
  const { fetchImpl, posts } = site({
    maps: { '/en.xml': urlset(url('/a'), url('/new')), '/ko.xml': '<html>error</html>' },
  })
  const { result, log } = await run({ before, fetchImpl })
  assert.deepEqual(result, { status: 'failed', count: 0 })
  assert.match(
    log,
    /warning: indexnow: own\.example result: submitted 0 URLs \(read-after-deploy: \/ko\.xml is not a sitemap\)/,
  )
  assert.equal(posts.length, 0)
})

test('page checks stop at the time budget instead of walking every candidate', async () => {
  const entries = Array.from({ length: 60 }, (_, i) => url(`/n${i}`))
  const { fetchImpl, posts, pages } = site({
    maps: { '/en.xml': urlset(...entries) },
    noindex: entries.map((_, i) => `/n${i}`),
    delay: 20,
  })
  const { result, log } = await run({
    before: { children: [`${SITE}/en.xml`], urls: { x: '' } },
    budgetMs: 100,
    fetchImpl,
  })
  assert.equal(result.status, 'failed')
  assert.ok(pages.length < 60, `checked ${pages.length} pages`)
  assert.match(log, /check-pages: time budget of 0\.1s used up, \d+ not checked/)
  assert.equal(posts.length, 0)
})

test('every failure logs the site, the step and the reason', async () => {
  const { fetchImpl } = site({ maps: { '/en.xml': urlset(url('/a'), url('/new')) } })
  const before = { children: [`${SITE}/en.xml`], urls: { [`${SITE}/a`]: '' } }

  const noKey = await run({ before, key: '', fetchImpl })
  assert.deepEqual(noKey.result, { status: 'skipped', count: 0 })
  assert.match(noKey.log, /own\.example result: submitted 0 URLs \(INDEXNOW_KEY not set\)/)

  const noSnapshot = await run({ before: undefined, fetchImpl })
  assert.match(
    noSnapshot.log,
    /submitted 0 URLs \(snapshot: no complete pre-deploy sitemap snapshot/,
  )

  const rejected = await run({
    before,
    fetchImpl: site({ maps: { '/en.xml': urlset(url('/a'), url('/new')) }, post: 500 }).fetchImpl,
  })
  assert.deepEqual(rejected.result, { status: 'failed', count: 0 })
  assert.match(
    rejected.log,
    /warning: indexnow: own\.example result: submitted 0 URLs \(1 new, 0 updated; submit: indexnow status 500\)/,
  )

  const hung = await run({
    before,
    fetchImpl: site({ maps: { '/en.xml': urlset(url('/a'), url('/new')) }, post: 'hang' })
      .fetchImpl,
  })
  assert.deepEqual(hung.result, { status: 'unknown', count: 0 })
  assert.match(
    hung.log,
    /own\.example result: submission result unknown \(1 new, 0 updated; submit: no response \(timed out\), result unknown\)/,
  )
})
