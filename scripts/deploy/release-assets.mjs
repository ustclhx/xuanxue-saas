/**
 * 发版前把这一版 `/assets/` 下带指纹的文件另存一份到私有 R2 桶（openspec store-release-assets）。
 * 发版后约一分钟新旧版本混用，页面引用的脚本可能落到没有它的那一版；web Worker 在本版静态资源里找不到时，
 * 从这个桶取（apps/web/src/server/cloudflare/release-assets.ts）。
 *
 * 用法（工作流在构建之后、部署任何 Worker 之前运行；脚本取自 main 的发布工具，以 --root 指向目标提交）：
 *   node scripts/deploy/release-assets.mjs --env staging --setup --root .   # 桶或清理规则缺失时创建
 *   node scripts/deploy/release-assets.mjs --env production --root .        # 只核对，缺失即失败
 *
 * - 目标构建产物没有 RELEASE_ASSETS 绑定（回滚到旧 tag）时跳过。
 * - 逐个文件 HEAD：缺失或上次上传超过 REFRESH_DAYS 天的才上传，其余不动。
 * - 同一地址浏览器会缓存一年，所以桶里已有的内容绝不替换：同名但 MD5 不同就报出文件名并停止；
 *   写入都带条件（If-None-Match / If-Match），并发补传也覆盖不了。
 * - 清理由桶自带的生命周期规则完成：上传满 RETENTION_DAYS 天删除。规则只看上传时间，不看是否在用；
 *   内容长期不变的文件（字体）靠上面的重新上传续期，所以每一版的文件从最近一次发布起至少保留
 *   RETENTION_DAYS - REFRESH_DAYS 天。
 * - 任何失败都以非零退出，后面的部署步骤不会执行。
 *
 * 不用 wrangler 或 REST 接口传对象：REST 接口全账号每 5 分钟限 1,200 次，一版约 1,300 个文件会超；S3 接口不受此限。
 * S3 凭据由现有的 CLOUDFLARE_API_TOKEN 推导（Access Key ID 为令牌 ID，Secret 为令牌值的 SHA-256），不新建密钥。
 * 出处（核对于 2026-12-24）：
 * - https://developers.cloudflare.com/r2/platform/limits/#rate-limiting-on-cloudflare-rest-api
 * - https://developers.cloudflare.com/r2/api/tokens/#get-s3-api-credentials-from-an-api-token
 * - https://developers.cloudflare.com/r2/buckets/object-lifecycles/
 * - https://developers.cloudflare.com/r2/reference/consistency/ （条件写入与写入同时判定）
 * - https://developers.cloudflare.com/r2/api/s3/conditional-operations/ （If-Match 强比较，弱 ETag 永远不符）
 * - https://developers.cloudflare.com/cache/reference/etag-headers/ （途中压缩会把强 ETag 变弱）
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { isMain } from '../lib/is-main.mjs'
import { createCloudflareApi } from './cloudflare-api.mjs'

export const RELEASE_ASSETS_BINDING = 'RELEASE_ASSETS'
/** 桶里的对象都在这个前缀下，与页面地址 `/assets/<文件名>` 一一对应 */
export const KEY_PREFIX = 'assets/'
export const RETENTION_DAYS = 120
export const REFRESH_DAYS = 30
export const LIFECYCLE_RULE_ID = 'expire-release-assets'
const DAY_MS = 86_400_000
const RETENTION_SECONDS = RETENTION_DAYS * 86_400
const CONCURRENCY = 20
const REQUEST_TIMEOUT_MS = 30_000
const ATTEMPTS = 4

/** 带内容指纹、可以另存的文件名；Worker 里的同名常量要一致（release-assets.test.mjs 核对） */
export const RELEASE_ASSET_NAME = /^[^/\\%\p{Cc}]+-[A-Za-z0-9_-]{8}\.(?!map$)[A-Za-z0-9]+$/u

/** 单个文件上限：Worker 要整份读进内存才返回，那里的同名常量要一致；现在最大的约 0.5 MB */
export const MAX_RELEASE_ASSET_BYTES = 1024 * 1024

const CONTENT_TYPES = {
  avif: 'image/avif',
  css: 'text/css; charset=utf-8',
  gif: 'image/gif',
  ico: 'image/x-icon',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  otf: 'font/otf',
  png: 'image/png',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  txt: 'text/plain; charset=utf-8',
  wasm: 'application/wasm',
  webm: 'video/webm',
  webp: 'image/webp',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

/** 文件的 Content-Type；没有登记的扩展名返回 undefined（构建检查 check-headers-output.mjs 会先报出） */
export const contentTypeOf = (name) => CONTENT_TYPES[name.split('.').at(-1).toLowerCase()]

/** 这一版要另存的文件名；source map 不存 */
export function releaseAssetNames(dir) {
  if (!existsSync(dir)) throw new Error(`找不到构建产物 ${dir}，先构建 web`)
  const names = readdirSync(dir).filter((name) => !name.endsWith('.map'))
  const bad = names.filter((name) => !RELEASE_ASSET_NAME.test(name) || !contentTypeOf(name))
  if (bad.length) throw new Error(`有 ${bad.length} 个文件没有内容指纹或类型未登记（如 ${bad[0]}）`)
  const large = names.find((name) => statSync(join(dir, name)).size > MAX_RELEASE_ASSET_BYTES)
  if (large) throw new Error(`${large} 超过单个文件上限 ${MAX_RELEASE_ASSET_BYTES} 字节`)
  if (!names.length) throw new Error(`${dir} 里没有带指纹的文件`)
  return names
}

/** 从构建产物的部署配置读桶名；没有绑定时返回 null */
export function releaseBucket(config, env) {
  const buckets = config.r2_buckets ?? []
  const name = buckets.find((item) => item.binding === RELEASE_ASSETS_BINDING)?.bucket_name
  if (!name) return null
  // 这个桶会按期清空：只认专用名字，误填成用户文件桶或备份桶在这里就停下
  if (!new RegExp(`^(?:[a-z0-9-]+-)?release-assets-${env}$`).test(name))
    throw new Error(`桶 ${name} 不是 ${env} 的发版文件专用桶，名称应为 <前缀>release-assets-${env}`)
  const shared = buckets.find(
    (item) => item.binding !== RELEASE_ASSETS_BINDING && item.bucket_name === name,
  )
  if (shared) throw new Error(`桶 ${name} 还绑定给 ${shared.binding}，发版文件要单独一个桶`)
  return name
}

/**
 * 生命周期规则核对：'ok'、'missing'，或会提前删掉在用文件的规则说明。
 * 规则形状：https://developers.cloudflare.com/api/resources/r2/subresources/buckets/subresources/lifecycle/methods/get/
 * （2026-12-24 核对；Age 的 maxAge 单位是秒）
 */
export function lifecycleState(rules) {
  let found = false
  for (const rule of rules) {
    const prefix = rule.conditions?.prefix ?? ''
    const condition = rule.deleteObjectsTransition?.condition
    if (rule.enabled === false || !condition) continue
    if (!KEY_PREFIX.startsWith(prefix) && !prefix.startsWith(KEY_PREFIX)) continue
    if (condition.type !== 'Age' || condition.maxAge < RETENTION_SECONDS)
      return `规则 ${rule.id} 会在 ${RETENTION_DAYS} 天之前删除文件`
    if (KEY_PREFIX.startsWith(prefix) && condition.maxAge === RETENTION_SECONDS) found = true
  }
  return found ? 'ok' : 'missing'
}

const setupCommands = (bucket) =>
  [
    `pnpm --dir apps/web exec wrangler r2 bucket create ${bucket}`,
    `pnpm --dir apps/web exec wrangler r2 bucket lifecycle add ${bucket} ${LIFECYCLE_RULE_ID} ${KEY_PREFIX} --expire-days ${RETENTION_DAYS}`,
  ].join('\n  ')

/** 桶与清理规则就绪；setup 时补齐缺的，否则缺失即失败。会提前删除的规则任何时候都不自动改。 */
export async function ensureBucket({ api, bucket, setup, log }) {
  const exists = (await api.list('r2')).some((item) => item.name === bucket)
  if (!exists) {
    if (!setup)
      throw new Error(`没有桶 ${bucket}。由维护者创建后重跑：\n  ${setupCommands(bucket)}`)
    await api.create('r2', bucket)
    log(`已创建桶 ${bucket}`)
  }
  const rules = await api.bucketLifecycle(bucket)
  const state = lifecycleState(rules)
  if (state === 'ok') return
  if (state !== 'missing') throw new Error(`桶 ${bucket} 的${state}，先在桶设置里改正`)
  if (!setup)
    throw new Error(
      `桶 ${bucket} 没有 ${RETENTION_DAYS} 天的清理规则。由维护者执行第二条后重跑：\n  ${setupCommands(bucket)}`,
    )
  // PUT 会整体替换，原有规则（含默认的「中止未完成分片」）要一起带上
  await api.putBucketLifecycle(bucket, [
    ...rules,
    {
      id: LIFECYCLE_RULE_ID,
      enabled: true,
      conditions: { prefix: KEY_PREFIX },
      deleteObjectsTransition: { condition: { type: 'Age', maxAge: RETENTION_SECONDS } },
    },
  ])
  log(`已设置清理规则：上传满 ${RETENTION_DAYS} 天删除`)
}

/**
 * R2 的 S3 客户端，只有 HEAD 与 PUT。500 / 503 / 429 与网络错误按官方错误码说明退避重试
 * （https://developers.cloudflare.com/r2/api/error-codes/，2026-12-24 核对）。
 */
export function createObjectStore({
  AwsClient,
  accountId,
  tokenId,
  token,
  bucket,
  fetch = globalThis.fetch,
  wait = (ms) => new Promise((done) => setTimeout(done, ms)),
}) {
  const client = new AwsClient({
    accessKeyId: tokenId,
    secretAccessKey: createHash('sha256').update(token).digest('hex'),
    service: 's3',
    region: 'auto',
  })
  const base = `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${KEY_PREFIX}`

  async function request(method, name, init = {}) {
    let reason
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      if (attempt) await wait(500 * 2 ** attempt)
      try {
        const signed = await client.sign(base + encodeURIComponent(name), { method, ...init })
        // Node 默认带 Accept-Encoding: gzip，R2 会边压缩边回应可压缩的类型，ETag 随之变弱；要求原样返回。
        // 签名之后才加：途中可能改写这个头，不能让它参与签名
        signed.headers.set('accept-encoding', 'identity')
        const response = await fetch(signed, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
        await response.body?.cancel()
        if (response.status < 500 && response.status !== 429) return response
        reason = `HTTP ${response.status}`
      } catch (error) {
        reason = error?.cause?.code ?? error?.name ?? '网络错误'
      }
    }
    throw new Error(`${method} ${name} 失败：${reason}`)
  }
  const refuse = (method, name, status) => {
    const hint = [401, 403].includes(status) ? '，令牌缺少「Workers R2 Storage Write」权限' : ''
    throw new Error(`${method} ${name} 失败：HTTP ${status}${hint}`)
  }

  return {
    /** 已有对象的 MD5 与上传时间；不存在返回 null。ETag 就是内容的 MD5，弱标记 `W/` 只说明这次回应被压缩过 */
    async head(name) {
      const response = await request('HEAD', name)
      if (response.status === 404) return null
      if (!response.ok) refuse('HEAD', name, response.status)
      return {
        md5: response.headers.get('etag')?.replace(/^W\//, '').replaceAll('"', ''),
        uploadedAt: Date.parse(response.headers.get('last-modified') ?? ''),
      }
    },
    /**
     * 只在对象不存在（没给 md5）或内容仍是 md5 那一份时写入；条件不符返回 false。
     * If-Match 按强比较判定，弱 ETag 永远不符，所以由 MD5 拼成带引号的强 ETag
     */
    async put(name, body, md5) {
      const response = await request('PUT', name, {
        body,
        headers: {
          'content-type': contentTypeOf(name),
          'x-amz-content-sha256': createHash('sha256').update(body).digest('hex'),
          ...(md5 ? { 'if-match': `"${md5}"` } : { 'if-none-match': '*' }),
        },
      })
      if (response.status === 412) return false
      if (!response.ok) refuse('PUT', name, response.status)
      return true
    },
  }
}

/** 上传缺失或该续期的文件；返回各类数量。任一文件失败或与桶里同名文件内容不同即抛出。 */
export async function uploadReleaseAssets({ dir, names, store, now = Date.now() }) {
  const result = { added: 0, refreshed: 0, kept: 0, bytes: 0 }
  const queue = [...names]
  const existingOf = async (name, md5) => {
    const existing = await store.head(name)
    if (existing && existing.md5 !== md5)
      throw new Error(
        `${name} 与桶里的同名文件内容不同（桶里 ${existing.md5}，这一版 ${md5}），原文件没有改动。` +
          '同一地址不能换内容：让这个文件的内容变化体现在文件名里再发布',
      )
    return existing
  }
  const worker = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const body = readFileSync(join(dir, name))
      const md5 = createHash('md5').update(body).digest('hex')
      const existing = await existingOf(name, md5)
      // 上传时间读不出来时按该续期处理
      if (existing && now - existing.uploadedAt < REFRESH_DAYS * DAY_MS) {
        result.kept += 1
        continue
      }
      // 条件不符：别处刚写过，或上一次尝试其实已写成功。内容相同就算好了，不同则在核对时报出
      if (!(await store.put(name, body, existing?.md5)) && !(await existingOf(name, md5)))
        throw new Error(`${name} 写入时桶里的文件刚好变化，重跑一次`)
      result[existing ? 'refreshed' : 'added'] += 1
      result.bytes += body.length
    }
  }
  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  } catch (error) {
    // 一个失败就不再取新文件，尽快停下
    queue.length = 0
    throw error
  }
  return result
}

export async function main({
  root,
  env,
  setup = false,
  token,
  accountId,
  fetch = globalThis.fetch,
  wait,
  log = console.log,
}) {
  if (!['staging', 'production'].includes(env))
    throw new Error('--env 只能是 staging 或 production')
  if (setup && env === 'production') throw new Error('生产的桶由维护者创建，发布流程只核对')
  const config = JSON.parse(readFileSync(join(root, 'apps/web/dist/server/wrangler.json'), 'utf8'))
  const bucket = releaseBucket(config, env)
  if (!bucket) {
    log(`目标版本没有 ${RELEASE_ASSETS_BINDING} 绑定，跳过`)
    return null
  }
  const dir = join(root, 'apps/web/dist/client/assets')
  const names = releaseAssetNames(dir)
  const api = createCloudflareApi({ token, accountId, fetch })
  await ensureBucket({ api, bucket, setup, log })
  const tokenId = await api.tokenId()
  // 发布工具目录没有安装依赖，签名库从目标提交的依赖里取
  const require = createRequire(join(root, 'packages/storage/package.json'))
  const { AwsClient } = await import(pathToFileURL(require.resolve('aws4fetch')).href)
  const store = createObjectStore({ AwsClient, accountId, tokenId, token, bucket, fetch, wait })
  const result = await uploadReleaseAssets({ dir, names, store })
  log(
    `${bucket}：新增 ${result.added} 个，续期 ${result.refreshed} 个，已有 ${result.kept} 个，共上传 ${(result.bytes / 1e6).toFixed(1)} MB`,
  )
  return result
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      env: { type: 'string' },
      root: { type: 'string', default: '.' },
      setup: { type: 'boolean', default: false },
    },
  })
  try {
    await main({
      root: resolve(values.root),
      env: values.env,
      setup: values.setup,
      token: process.env.CLOUDFLARE_API_TOKEN,
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    })
  } catch (error) {
    console.error(`::error::发版文件没有存好，停止发布：${error.message}`)
    process.exit(1)
  }
}
