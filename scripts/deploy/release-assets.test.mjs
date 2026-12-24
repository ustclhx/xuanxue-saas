import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  LIFECYCLE_RULE_ID,
  lifecycleState,
  MAX_RELEASE_ASSET_BYTES,
  main,
  RELEASE_ASSET_NAME,
  RETENTION_DAYS,
  releaseBucket,
} from './release-assets.mjs'

const BUCKET = 'acme-release-assets-staging'
const DAY = 86_400_000
const MULTIPART_RULE = {
  id: 'Default Multipart Abort Rule',
  enabled: true,
  conditions: { prefix: '' },
  abortMultipartUploadsTransition: { condition: { type: 'Age', maxAge: 604_800 } },
}
const expireRule = (days, prefix = 'assets/', extra = {}) => ({
  id: 'expire',
  enabled: true,
  conditions: { prefix },
  deleteObjectsTransition: { condition: { type: 'Age', maxAge: days * 86_400 } },
  ...extra,
})
const FILES = {
  'index-AbCd_123.js': 'console.log(1)',
  'main-0a1B2c3D.css': 'body{}',
  '每日运势-CaBWpHAM.js': 'export {}',
  'inter-latin-Zz9-_abc.woff2': 'font',
}

const roots = []
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** 一份构建产物：部署配置、客户端文件与一个 source map */
function project({
  files = FILES,
  buckets = [{ binding: 'RELEASE_ASSETS', bucket_name: BUCKET }],
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'release-assets-'))
  roots.push(root)
  const web = join(root, 'apps/web/dist')
  mkdirSync(join(web, 'server'), { recursive: true })
  mkdirSync(join(web, 'client/assets'), { recursive: true })
  mkdirSync(join(root, 'packages'))
  symlinkSync(
    fileURLToPath(new URL('../../packages/storage', import.meta.url)),
    join(root, 'packages/storage'),
  )
  writeFileSync(join(web, 'server/wrangler.json'), JSON.stringify({ r2_buckets: buckets }))
  for (const [name, body] of Object.entries({ ...files, 'index-AbCd_123.js.map': '{}' }))
    writeFileSync(join(web, 'client/assets', name), body)
  return root
}

/**
 * 假 Cloudflare：REST 的桶、生命周期与令牌校验，加 S3 的 HEAD / PUT。`s3` 可按请求改写回应。
 * 与真实 R2 一致的两点：没要求 identity 时，可压缩类型的 HEAD 返回弱 ETag（`alwaysWeak` 时要求了也返回）；
 * If-Match 按强比较判定，弱 ETag 必然 412。
 */
function cloud({
  exists = true,
  rules = [expireRule(RETENTION_DAYS)],
  accountToken,
  alwaysWeak = false,
  s3,
} = {}) {
  const state = { exists, rules, objects: new Map(), puts: [], calls: [], auth: new Set() }
  const json = (status, result) =>
    Response.json({ success: status < 400, result, errors: [] }, { status })
  state.fetch = async (input, init = {}) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url)
    state.calls.push(`${request.method} ${url.hostname}${url.pathname}`)
    if (url.hostname === 'api.cloudflare.com') {
      if (url.pathname.endsWith('/user/tokens/verify'))
        return accountToken ? json(401, null) : json(200, { id: 'user-token-id' })
      if (url.pathname.endsWith('/accounts/acct/tokens/verify'))
        return json(200, { id: 'account-token-id' })
      if (url.pathname.endsWith('/lifecycle')) {
        if (request.method === 'PUT') state.rules = (await request.json()).rules
        return json(200, { rules: state.rules })
      }
      if (request.method === 'POST') state.exists = true
      return json(200, { buckets: state.exists ? [{ name: BUCKET }] : [] })
    }
    assert.equal(url.hostname, 'acct.r2.cloudflarestorage.com')
    state.auth.add(request.headers.get('authorization').match(/Credential=([^/]+)/)[1])
    const key = decodeURIComponent(url.pathname).replace(`/${BUCKET}/`, '')
    const replaced = s3?.(request.method, key)
    if (replaced) return replaced
    if (request.method === 'PUT') {
      const body = Buffer.from(await request.arrayBuffer())
      const current = state.objects.get(key)
      const match = request.headers.get('if-match')
      // 每次写入都必须带条件，不符就是 412
      if (
        match
          ? match !== `"${current?.md5}"`
          : request.headers.get('if-none-match') !== '*' || current
      )
        return new Response(null, { status: 412 })
      assert.equal(
        request.headers.get('x-amz-content-sha256'),
        createHash('sha256').update(body).digest('hex'),
      )
      state.objects.set(key, {
        md5: createHash('md5').update(body).digest('hex'),
        type: request.headers.get('content-type'),
        at: Date.now(),
      })
      state.puts.push(key)
      return new Response(null)
    }
    const object = state.objects.get(key)
    if (!object) return new Response(null, { status: 404 })
    const weak =
      alwaysWeak ||
      (/javascript|css/.test(object.type) && request.headers.get('accept-encoding') !== 'identity')
    return new Response(null, {
      headers: {
        etag: `${weak ? 'W/' : ''}"${object.md5}"`,
        'last-modified': new Date(object.at).toUTCString(),
      },
    })
  }
  return state
}

const run = (root, fake, options = {}) =>
  main({
    root,
    env: 'staging',
    token: 'secret-token',
    accountId: 'acct',
    fetch: fake.fetch,
    wait: async () => {},
    log: () => {},
    ...options,
  })

test('首次全部上传，source map 不传，类型正确；再传一次一个也不重复', async () => {
  const root = project()
  const fake = cloud()
  const first = await run(root, fake)
  assert.equal(first.added, 4)
  assert.deepEqual(
    [...fake.objects.keys()].sort(),
    Object.keys(FILES)
      .map((name) => `assets/${name}`)
      .sort(),
  )
  assert.equal(
    fake.objects.get('assets/每日运势-CaBWpHAM.js').type,
    'text/javascript; charset=utf-8',
  )
  assert.equal(fake.objects.get('assets/inter-latin-Zz9-_abc.woff2').type, 'font/woff2')
  assert.deepEqual([...fake.auth], ['user-token-id'])
  fake.puts.length = 0
  assert.deepEqual(await run(root, fake), { added: 0, refreshed: 0, kept: 4, bytes: 0 })
  assert.deepEqual(fake.puts, [])
})

test('一直在用的旧文件重新上传续期，内容不变', async () => {
  const root = project()
  const fake = cloud()
  await run(root, fake)
  fake.puts.length = 0
  fake.objects.get('assets/inter-latin-Zz9-_abc.woff2').at -= 31 * DAY
  fake.objects.get('assets/main-0a1B2c3D.css').at -= 29 * DAY
  const result = await run(root, fake)
  assert.deepEqual([result.added, result.refreshed, result.kept], [0, 1, 3])
  assert.deepEqual(fake.puts, ['assets/inter-latin-Zz9-_abc.woff2'])
})

test('HEAD 返回弱 ETag：未到期不上传，到期能续期，内容不同仍停止', async () => {
  const key = 'assets/index-AbCd_123.js'
  const root = project()
  const fake = cloud({ alwaysWeak: true })
  await run(root, fake)
  fake.puts.length = 0
  assert.equal((await run(root, fake)).kept, 4)
  assert.deepEqual(fake.puts, [])

  fake.objects.get(key).at -= 31 * DAY
  const result = await run(root, fake)
  assert.deepEqual([result.added, result.refreshed, result.kept], [0, 1, 3])
  assert.deepEqual(fake.puts, [key])
  assert.ok(Date.now() - fake.objects.get(key).at < DAY)

  fake.puts.length = 0
  fake.objects.get(key).md5 = 'other'
  await assert.rejects(run(root, fake), /index-AbCd_123\.js 与桶里的同名文件内容不同（桶里 other，/)
  assert.deepEqual(fake.puts, [])
})

test('每个对象请求都要求不压缩，且这个头不参与签名（途中被改写也不会验签失败）', async () => {
  const fake = cloud()
  const seen = []
  await run(project(), {
    fetch: (input, init) => {
      if (input instanceof Request && input.url.includes('.r2.')) seen.push(input.headers)
      return fake.fetch(input, init)
    },
  })
  assert.equal(seen.length, 8)
  for (const headers of seen) {
    assert.equal(headers.get('accept-encoding'), 'identity')
    assert.doesNotMatch(headers.get('authorization'), /accept-encoding/)
  }
})

test('同名不同内容：报出文件名并停止，桶里原文件不动，到了续期时间也一样', async () => {
  for (const age of [0, 31 * DAY]) {
    const root = project({ files: { 'index-AbCd_123.js': 'new' } })
    const fake = cloud()
    const original = { md5: 'original', type: 'text/javascript', at: Date.now() - age }
    fake.objects.set('assets/index-AbCd_123.js', original)
    await assert.rejects(run(root, fake), /index-AbCd_123\.js 与桶里的同名文件内容不同/)
    assert.deepEqual(fake.puts, [])
    assert.equal(fake.objects.get('assets/index-AbCd_123.js'), original)
  }
})

test('并发补传不会覆盖：核对之后别处写入了同名文件，内容相同算完成，不同则停止', async () => {
  const key = 'assets/index-AbCd_123.js'
  const md5 = createHash('md5').update('mine').digest('hex')
  for (const [other, expected] of [
    [md5, null],
    ['other', /内容不同/],
  ]) {
    const root = project({ files: { 'index-AbCd_123.js': 'mine' } })
    const fake = cloud({
      s3: (method) => {
        // 在本次 HEAD 之后、PUT 之前写入
        if (method === 'PUT' && !fake.objects.has(key))
          fake.objects.set(key, { md5: other, type: 'text/javascript', at: Date.now() })
      },
    })
    if (expected) await assert.rejects(run(root, fake), expected)
    else assert.equal((await run(root, fake)).added, 1)
    assert.deepEqual(fake.puts, [])
    assert.equal(fake.objects.get(key).md5, other)
  }
})

test('旧版本没有绑定时跳过，不发任何请求', async () => {
  const fake = cloud()
  const root = project({ buckets: [{ binding: 'FILES', bucket_name: 'acme-files-staging' }] })
  assert.equal(await run(root, fake), null)
  assert.deepEqual(fake.calls, [])
})

test('缺桶或缺清理规则：预发补齐并保留原有规则，生产与未带 --setup 的只报出要执行的命令', async () => {
  const root = project()
  const fake = cloud({ exists: false, rules: [MULTIPART_RULE] })
  await assert.rejects(run(root, fake), /r2 bucket create acme-release-assets-staging/)
  assert.equal(fake.exists, false)
  await run(root, fake, { setup: true })
  assert.equal(fake.exists, true)
  assert.deepEqual(
    fake.rules.map((rule) => rule.id),
    [MULTIPART_RULE.id, LIFECYCLE_RULE_ID],
  )
  assert.equal(lifecycleState(fake.rules), 'ok')

  await assert.rejects(run(root, cloud({ rules: [MULTIPART_RULE] })), /r2 bucket lifecycle add/)
  await assert.rejects(
    run(root, cloud(), { env: 'production', setup: true }),
    /生产的桶由维护者创建/,
  )
})

test('会提前删文件的规则直接停下，不自动改', async () => {
  for (const rule of [
    expireRule(90),
    expireRule(7, ''),
    expireRule(1, 'assets/index'),
    {
      ...expireRule(1),
      deleteObjectsTransition: { condition: { type: 'Date', date: '2027-01-01' } },
    },
  ]) {
    const fake = cloud({ rules: [expireRule(RETENTION_DAYS), rule] })
    await assert.rejects(run(project(), fake, { setup: true }), /天之前删除文件/)
    assert.deepEqual(fake.puts, [])
  }
  const others = [
    expireRule(1, 'logs/'),
    expireRule(1, 'assets/', { enabled: false }),
    MULTIPART_RULE,
  ]
  assert.equal(lifecycleState(others), 'missing')
})

test('只认专用桶：别的环境、用户文件桶与备份桶都报错', () => {
  const read = (name) =>
    releaseBucket({ r2_buckets: [{ binding: 'RELEASE_ASSETS', bucket_name: name }] }, 'staging')
  assert.equal(read(BUCKET), BUCKET)
  assert.equal(read('release-assets-staging'), 'release-assets-staging')
  for (const name of [
    'acme-release-assets-production',
    'acme-files-staging',
    'acme-backups-staging',
    'acme-release-assets-backup-staging',
    'acmerelease-assets-staging',
  ])
    assert.throws(() => read(name), /不是 staging 的发版文件专用桶/, name)
})

test('专用桶还绑了别的用途时，在建桶、设清理规则之前就停下', async () => {
  const root = project({
    buckets: [
      { binding: 'FILES', bucket_name: BUCKET },
      { binding: 'RELEASE_ASSETS', bucket_name: BUCKET },
    ],
  })
  const fake = cloud({ exists: false, rules: [] })
  await assert.rejects(run(root, fake, { setup: true }), /还绑定给 FILES/)
  assert.deepEqual(fake.calls, [])
})

test('桶短暂出错会重试；一直失败或没有权限就停止发布，报错不带令牌', async () => {
  const root = project()
  let failures = 2
  const flaky = cloud({
    s3: () => (failures-- > 0 ? new Response(null, { status: 503 }) : undefined),
  })
  assert.equal((await run(root, flaky)).added, 4)

  const down = cloud({ s3: (method) => method === 'PUT' && new Response(null, { status: 500 }) })
  await assert.rejects(run(root, down), /PUT .* 失败：HTTP 500/)
  const denied = cloud({ s3: () => new Response(null, { status: 403 }) })
  await assert.rejects(run(root, denied), (error) => {
    assert.match(error.message, /Workers R2 Storage Write/)
    assert.doesNotMatch(error.message, /secret-token/)
    return true
  })
})

test('账号级令牌用账号的校验接口取 ID', async () => {
  const fake = cloud({ accountToken: true })
  await run(project(), fake)
  assert.deepEqual([...fake.auth], ['account-token-id'])
})

test('没有指纹或类型未登记的文件不上传，直接报出', async () => {
  for (const name of ['logo.js', 'data-AbCd1234.xyz']) {
    const fake = cloud()
    await assert.rejects(run(project({ files: { [name]: 'x' } }), fake), /没有内容指纹或类型未登记/)
    assert.deepEqual(fake.calls, [])
  }
  await assert.rejects(run(project({ files: {} }), cloud()), /没有带指纹的文件/)
  const large = { 'index-AbCd_123.js': 'x'.repeat(MAX_RELEASE_ASSET_BYTES + 1) }
  await assert.rejects(run(project({ files: large }), cloud()), /超过单个文件上限/)
})

test('Worker 会去桶里取的文件名范围、大小上限与这里一致', () => {
  const worker = readFileSync(
    new URL('../../apps/web/src/server/cloudflare/release-assets.ts', import.meta.url),
    'utf8',
  )
  assert.ok(
    worker.includes(`export const RELEASE_ASSET_NAME = ${RELEASE_ASSET_NAME}\n`),
    '两处 RELEASE_ASSET_NAME 要一起改',
  )
  const limit = worker.match(/MAX_RELEASE_ASSET_BYTES = ([\d* ]+)\n/)[1]
  const bytes = limit.split('*').reduce((total, part) => total * Number(part), 1)
  assert.equal(bytes, MAX_RELEASE_ASSET_BYTES, '两处 MAX_RELEASE_ASSET_BYTES 要一起改')
})
