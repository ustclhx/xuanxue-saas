#!/usr/bin/env node
/**
 * pvuv f.js 传输方式巡检（报警用，不是保护）：
 * 公开页的保护靠客户端传输闸（apps/web/src/features/site/pvuv-transport.ts）——只放行 fetch / sendBeacon 到 `/in`
 * 并改写正文，XHR、WebSocket、EventSource 与图片等元素地址一律拦截。本脚本每晚下载线上 f.js，
 * 发现它改用了传输闸会拦截或不认识的方式时失败，提示复核传输闸与改写规则（届时统计可能已被传输闸丢弃，但不会泄露）。
 *
 * 运行：nightly.yml 的 pvuv-fjs-check job；失败时 notify-failure 开或更新 `nightly-failure` issue。
 * 本地：`node scripts/check-pvuv-fjs.mjs`（需要网络）。离线用例见 check-pvuv-fjs.test.mjs。
 */

export const PVUV_SCRIPT_URL = 'https://www.pvuv.ai/f.js'

/** 传输闸会拦截、或传输闸没有处理过的传输方式与地址来源 */
const FORBIDDEN = [
  ['XMLHttpRequest', /XMLHttpRequest/],
  ['WebSocket', /WebSocket/],
  ['EventSource', /EventSource/],
  ['图片信标', /new\s+Image\b|createElement\(\s*["'`]img["'`]\s*\)/],
  ['iframe', /createElement\(\s*["'`]iframe["'`]\s*\)/],
  ['form 提交', /\.submit\(\)/],
  ['postMessage', /postMessage\(/],
  ['Worker', /new\s+(?:Shared)?Worker\b/],
  ['import()', /\bimport\(/],
]

/**
 * 检查 f.js 源码，返回问题列表（空数组表示与传输闸的假设一致）：
 * - 仍有 `sendBeacon(` 与 `fetch(`；
 * - 拼在上报地址后的路径只有传输闸放行的 `/in` 与已知的 `/v`（adguard，默认关闭，传输闸丢弃）；
 * - 没有出现传输闸拦截或未处理的传输方式。
 */
export function checkPvuvScript(source) {
  const problems = []
  if (typeof source !== 'string' || source.length < 1000) return ['f.js 内容为空或过短']
  if (!/sendBeacon\(/.test(source)) problems.push('不再使用 sendBeacon')
  if (!/\bfetch\(/.test(source)) problems.push('不再使用 fetch')
  const paths = new Set(
    [...source.matchAll(/\+\s*["'`](\/[a-z0-9_-]*)["'`]/gi)].map((match) => match[1]),
  )
  if (!paths.has('/in')) problems.push('上报路径中没有 /in')
  const unknown = [...paths].filter((path) => !['/in', '/v'].includes(path))
  if (unknown.length) problems.push(`出现新的上报路径：${unknown.join(', ')}`)
  for (const [name, pattern] of FORBIDDEN)
    if (pattern.test(source)) problems.push(`出现传输闸拦截或未处理的传输方式：${name}`)
  return problems
}

async function main() {
  const response = await fetch(PVUV_SCRIPT_URL, { signal: AbortSignal.timeout(20_000) })
  if (!response.ok) {
    console.error(`下载 ${PVUV_SCRIPT_URL} 失败：HTTP ${response.status}`)
    process.exit(1)
  }
  const problems = checkPvuvScript(await response.text())
  if (problems.length) {
    console.error(
      `pvuv f.js 的传输方式与传输闸的假设不一致，请复核 apps/web/src/features/site/pvuv-transport.ts 与 pvuv-rewrite.ts：\n- ${problems.join('\n- ')}`,
    )
    process.exit(1)
  }
  console.log('pvuv f.js 只经 fetch / sendBeacon 发往 /in，与传输闸一致')
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
