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

/** 假 Cloudflare：REST 的桶、生命周期与令牌校验，加 S3 的 HEAD / PUT。`s3` 可按请求改写回应。 */
function cloud({ exists = true, rules = [expireRule(RETENTION_DAYS)], accountToken, s3 } = {}) {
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
    return new Response(null, {
      headers: { etag: `"${object.md5}"`, 'last-modified': new Date(object.at).toUTCString() },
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

test('一直在用的旧文件重新上传续期，同名不同内容的换成这一版的', async () => {
  const root = project()
  const fake = cloud()
  await run(root, fake)
  fake.puts.length = 0
  fake.objects.get('assets/inter-latin-Zz9-_abc.woff2').at -= 31 * DAY
  fake.objects.get('assets/main-0a1B2c3D.css').at -= 29 * DAY
  fake.objects.get('assets/index-AbCd_123.js').md5 = 'other'
  const result = await run(root, fake)
  assert.deepEqual([result.added, result.refreshed, result.kept], [1, 1, 2])
  assert.deepEqual(fake.puts.sort(), [
    'assets/index-AbCd_123.js',
    'assets/inter-latin-Zz9-_abc.woff2',
  ])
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

test('桶名必须属于目标环境，且不与别的绑定共用', () => {
  const config = (name, extra = []) => ({
    r2_buckets: [{ binding: 'RELEASE_ASSETS', bucket_name: name }, ...extra],
  })
  assert.throws(() => releaseBucket(config(BUCKET), 'production'), /不属于 production/)
  assert.throws(
    () => releaseBucket(config(BUCKET, [{ binding: 'FILES', bucket_name: BUCKET }]), 'staging'),
    /单独一个桶/,
  )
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
})

test('Worker 会去桶里取的文件名范围与这里另存的范围一致', () => {
  const worker = readFileSync(
    new URL('../../apps/web/src/server/cloudflare/release-assets.ts', import.meta.url),
    'utf8',
  )
  assert.ok(
    worker.includes(`export const RELEASE_ASSET_NAME = ${RELEASE_ASSET_NAME}\n`),
    '两处 RELEASE_ASSET_NAME 要一起改',
  )
})
