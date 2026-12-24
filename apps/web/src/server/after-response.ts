import type { BackgroundTasks } from '@xuanxue/platform'

/**
 * 响应返回之后才做的事（登录后发积分）：处理请求时登记，入口拿到响应后调用 `start` 开始执行。
 * 平台最多再等 30 秒（https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil ，2026-12-24 核对），
 * 没做完的由下次登录补。任务自己记日志，这里不吞错误。
 */
export function createAfterResponse(background: BackgroundTasks) {
  let started = false
  const tasks = new Map<string, () => Promise<unknown>>()
  return {
    /** 同一 `key` 只登记一次，先登记的为准 */
    add(key: string, task: () => Promise<unknown>) {
      if (started) return background.waitUntil(task())
      if (!tasks.has(key)) tasks.set(key, task)
    },
    start() {
      started = true
      for (const task of tasks.values()) background.waitUntil(task())
      tasks.clear()
    },
  }
}

export type AfterResponse = ReturnType<typeof createAfterResponse>
