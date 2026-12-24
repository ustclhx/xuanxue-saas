/**
 * 生成登录 Worker 的部署配置（openspec move-sign-in-near-database）：登录 Worker 与 web 是同一份构建产物，
 * 配置也从 web 的构建产物（apps/web/dist/server/wrangler.json）推出来，不另外维护一份，两边的绑定不会各改各的。
 * 与 web 的差别只有：名字取自 web 的 AUTH_NEAR_DB 绑定；固定在数据库所在地；没有路由、公开地址与静态资源；
 * 带 AUTH_WORKER 变量（代码据此只接受 web 转来的登录请求）；自己不再绑定登录 Worker。
 *
 * 用法：node scripts/deploy/auth-worker-config.mjs --root <仓库根>
 * 写出 apps/web/dist/server/wrangler.auth.json；web 没有该绑定（回滚到旧 tag）时删掉旧文件并跳过，部署步骤随之跳过。
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { isMain } from '../lib/is-main.mjs'

export const AUTH_WORKER_BINDING = 'AUTH_NEAR_DB'
/**
 * 预发与生产的 Neon 都在 aws-us-east-2。放置选到它往返最短的地区，而不是同名地区：2026-12-24 在预发 Hyperdrive 上实测，
 * aws:us-east-1 落在 IAD、每次查库约 15 ms；aws:us-east-2 落在 ORD、约 40 ms（docs/07-infrastructure.md §8）。数据库换地区时重测。
 * 写法见 https://developers.cloudflare.com/workers/configuration/placement/ （2026-12-24 核对）
 */
export const AUTH_WORKER_REGION = 'aws:us-east-1'

/** web 的部署配置 → 登录 Worker 的部署配置；web 没有绑定登录 Worker 时返回 null */
export function authWorkerConfig(web) {
  const binding = (web.services ?? []).find((item) => item.binding === AUTH_WORKER_BINDING)
  if (!binding) return null
  if (!binding.service || binding.service === web.name)
    throw new Error(`${AUTH_WORKER_BINDING} 要指向登录 Worker，不能是 web 自己`)
  const { routes: _routes, route: _route, assets: _assets, triggers: _triggers, ...shared } = web
  return {
    ...shared,
    name: binding.service,
    workers_dev: false,
    preview_urls: false,
    placement: { region: AUTH_WORKER_REGION },
    services: web.services.filter((item) => item !== binding),
    vars: { ...web.vars, AUTH_WORKER: 'true' },
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { root: { type: 'string', default: '.' } } })
  const dir = join(resolve(values.root), 'apps/web/dist/server')
  const output = join(dir, 'wrangler.auth.json')
  const config = authWorkerConfig(JSON.parse(readFileSync(join(dir, 'wrangler.json'), 'utf8')))
  if (config) {
    writeFileSync(output, `${JSON.stringify(config, null, 2)}\n`)
    console.log(`登录 Worker ${config.name}：部署到 ${config.placement.region}`)
  } else {
    if (existsSync(output)) rmSync(output)
    console.log('web 没有绑定登录 Worker（回滚到旧版本），跳过')
  }
}
