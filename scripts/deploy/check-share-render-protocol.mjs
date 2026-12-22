/**
 * 生产发布在部署分享卡渲染 Worker 之前运行（web-worker-slim 审查第 1 轮）：目标提交的请求协议版本
 * （apps/share-renderer/src/protocol.ts 的 SHARE_RENDER_VERSION）必须与线上渲染 Worker 的相同，否则先停。
 * 线上 web 发的是它自己那一版协议；先把渲染 Worker 换成另一版，web 在更新前的每次卡片渲染都会 503。
 * 线上版本取当前部署唯一版本的 workers/message（发布流水线以 --message 写入的完整提交 SHA），
 * 再从目标 checkout 的 git 历史读那次提交的 protocol.ts。渲染 Worker 还没有部署（首次上线）时直接通过：
 * 部署列表为空，或接口明确回答 Worker 不存在（HTTP 404 且错误码 10007）；权限错误与其他异常照旧失败。
 * 工作流在生产数据库迁移和 jobs 部署之前运行它，停下时生产还没有任何变化。
 * 只读：只查 Cloudflare 部署与版本信息、读本地 git，不写任何东西。
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { isMain } from '../lib/is-main.mjs'
import { parseJsonc } from '../production/check-wrangler-envs.mjs'
import { createCloudflareApi } from './cloudflare-api.mjs'

export const PROTOCOL_FILE = 'apps/share-renderer/src/protocol.ts'

/** 从 protocol.ts 源码读 SHARE_RENDER_VERSION；读不出时返回 null。 */
export function protocolVersion(source) {
  const match = /export const SHARE_RENDER_VERSION\s*=\s*(\d+)/.exec(source ?? '')
  return match ? Number(match[1]) : null
}

/** Cloudflare 错误码 10007：This Worker does not exist on your account. */
export const WORKER_NOT_FOUND_CODE = 10007

/** 部署列表接口明确回答 Worker 不存在：HTTP 404 且错误码含 10007。只认这一种，其他 404 与权限错误都不算。 */
export function isWorkerMissing(error) {
  return (
    error?.name === 'CloudflareApiError' &&
    error.status === 404 &&
    Array.isArray(error.codes) &&
    error.codes.includes(WORKER_NOT_FOUND_CODE)
  )
}

const HINT =
  '跨协议版本时先单独处理 web（回滚时先回滚 web 并核实激活，见 docs/runbooks/production-xuanxue.md「分享卡渲染 Worker 的上线与回滚顺序」），' +
  '协议升级须先发布同时接受新旧两版的渲染 Worker；整条旧 tag 重发只适用于协议版本相同的 tag。'

/**
 * 返回 `{ ok, message }`。`readAt(sha)` 返回该提交的 protocol.ts 源码，读不到时返回 null。
 * 当前部署分流（多个版本）、版本没有提交说明或读不到那次提交都按无法确认处理，停下。
 */
export async function checkShareRenderProtocol({ api, workerName, targetSource, readAt }) {
  const target = protocolVersion(targetSource)
  if (target === null)
    return { ok: false, message: `目标提交的 ${PROTOCOL_FILE} 里读不到 SHARE_RENDER_VERSION` }
  let deployment
  try {
    deployment = await api.currentDeployment(workerName)
  } catch (error) {
    if (!isWorkerMissing(error)) throw error
    deployment = null
  }
  if (!deployment || deployment.versions.length === 0)
    return { ok: true, message: `${workerName} 还没有部署，首次上线（协议版本 ${target}）` }
  if (deployment.versions.length !== 1)
    return {
      ok: false,
      message: `${workerName} 当前部署在多个版本间分流，无法确认线上协议版本。${HINT}`,
    }
  const [{ versionId }] = deployment.versions
  const sha = await api.versionMessage(workerName, versionId)
  if (!sha || !/^[0-9a-f]{7,40}$/.test(sha))
    return {
      ok: false,
      message: `${workerName} 当前版本 ${versionId} 没有发布流水线写入的提交 SHA（可能是手工部署），无法确认线上协议版本。${HINT}`,
    }
  const live = protocolVersion(readAt(sha))
  if (live === null)
    return { ok: false, message: `读不到线上版本所在提交 ${sha} 的 ${PROTOCOL_FILE}。${HINT}` }
  if (live !== target)
    return {
      ok: false,
      message: `线上渲染 Worker（提交 ${sha}）的协议版本是 ${live}，本次目标是 ${target}，不能直接切换。${HINT}`,
    }
  return { ok: true, message: `协议版本一致（${target}），线上渲染 Worker 来自提交 ${sha}` }
}

function gitShow(root, sha) {
  try {
    return execFileSync('git', ['-C', root, 'show', `${sha}:${PROTOCOL_FILE}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return null
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      root: { type: 'string', default: '.' },
      env: { type: 'string', default: 'production' },
    },
  })
  try {
    const config = parseJsonc(
      readFileSync(join(values.root, 'apps/share-renderer/wrangler.jsonc'), 'utf8'),
    )
    const workerName = config.env?.[values.env]?.name
    if (!workerName)
      throw new Error(`apps/share-renderer/wrangler.jsonc 没有 env.${values.env}.name`)
    const api = createCloudflareApi({
      token: process.env.CLOUDFLARE_API_TOKEN,
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    })
    const result = await checkShareRenderProtocol({
      api,
      workerName,
      targetSource: readFileSync(join(values.root, PROTOCOL_FILE), 'utf8'),
      readAt: (sha) => gitShow(values.root, sha),
    })
    console.error(result.ok ? result.message : `::error::${result.message}`)
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exitCode = 1
  }
}
