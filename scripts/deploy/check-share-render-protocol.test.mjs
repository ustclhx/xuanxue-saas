import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkShareRenderProtocol, protocolVersion } from './check-share-render-protocol.mjs'
import { createCloudflareApi } from './cloudflare-api.mjs'

const source = (version) => `export const SHARE_RENDER_VERSION = ${version}\n`
const SHA = 'a'.repeat(40)
const WORKER = 'share-renderer-production'

/** 假 Cloudflare：当前部署与版本详情按官方响应形状返回。 */
function fakeApi({ versions = [['v1', 100]], message = SHA } = {}) {
  const fetch = async (input) => {
    const { pathname } = new URL(input)
    const json = (body) => new Response(JSON.stringify(body))
    if (pathname.endsWith('/deployments'))
      return json({
        success: true,
        result: {
          deployments: versions
            ? [
                {
                  id: 'd',
                  versions: versions.map(([version_id, percentage]) => ({
                    version_id,
                    percentage,
                  })),
                },
              ]
            : [],
        },
      })
    if (/\/versions\/v1$/.test(pathname))
      return json({
        success: true,
        result: { id: 'v1', annotations: message ? { 'workers/message': message } : {} },
      })
    return new Response(JSON.stringify({ success: false, errors: [{ code: 10007 }] }), {
      status: 404,
    })
  }
  return createCloudflareApi({ token: 't', accountId: 'a', fetch })
}

const run = (api, { target = 1, live = 1 } = {}) =>
  checkShareRenderProtocol({
    api,
    workerName: WORKER,
    targetSource: source(target),
    readAt: (sha) => (sha === SHA ? source(live) : null),
  })

test('protocol.ts 里读出协议版本', () => {
  assert.equal(protocolVersion('/** x */\nexport const SHARE_RENDER_VERSION = 3\n'), 3)
  assert.equal(protocolVersion('const OTHER = 1'), null)
})

test('协议版本相同或首次上线时通过', async () => {
  assert.equal((await run(fakeApi())).ok, true)
  const first = await run(fakeApi({ versions: null }))
  assert.equal(first.ok, true)
  assert.match(first.message, /首次上线/)
})

test('部署列表回答 Worker 不存在（HTTP 404、错误码 10007）按首发放行；权限错误、其他 404 照旧失败', async () => {
  // 按 Cloudflare 对不存在的 Worker 的真实响应形状
  const respond = (status, body) => {
    const fetch = async () => new Response(JSON.stringify(body), { status })
    return createCloudflareApi({ token: 't', accountId: 'a', fetch })
  }
  const missing = await run(
    respond(404, {
      result: null,
      success: false,
      errors: [{ code: 10007, message: 'This Worker does not exist on your account.' }],
      messages: [],
    }),
  )
  assert.equal(missing.ok, true)
  assert.match(missing.message, /首次上线/)
  await assert.rejects(
    run(
      respond(403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }] }),
    ),
    /HTTP 403/,
  )
  await assert.rejects(
    run(respond(404, { success: false, errors: [{ code: 7003, message: 'Could not route' }] })),
    /HTTP 404/,
  )
  await assert.rejects(run(respond(500, { success: false, errors: [{ code: 10007 }] })), /HTTP 500/)
})

test('目标与线上渲染 Worker 协议版本不同即停，并指向先处理 web 的回滚说明', async () => {
  const result = await run(fakeApi(), { target: 1, live: 2 })
  assert.equal(result.ok, false)
  assert.match(result.message, /协议版本是 2，本次目标是 1/)
  assert.match(result.message, /先回滚 web/)
})

test('线上版本无法确认时停下：分流、没有提交 SHA、读不到那次提交', async () => {
  const split = await run(
    fakeApi({
      versions: [
        ['v1', 50],
        ['v2', 50],
      ],
    }),
  )
  assert.match(split.message, /分流/)
  const manual = await run(fakeApi({ message: null }))
  assert.match(manual.message, /没有发布流水线写入的提交 SHA/)
  const unknown = await checkShareRenderProtocol({
    api: fakeApi(),
    workerName: WORKER,
    targetSource: source(1),
    readAt: () => null,
  })
  assert.match(unknown.message, /读不到线上版本所在提交/)
  for (const result of [split, manual, unknown]) assert.equal(result.ok, false)
})
