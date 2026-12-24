import { createContext, useEffect, useRef, useState } from 'react'

/**
 * 刚登录时的积分发放办到哪一步（openspec move-sign-in-near-database design 第 10 条）：
 * `settled` 已办完（含不符合资格）；`pending` 等满时限仍没办完，转到后台继续；`failed` 这次确定没办成，下次访问再试。
 * 只有 `pending` 时余额还会变，页面据此先不说「不够」、不推购买；其余两种按数据库余额显示。
 */
export type CreditsArrival = 'settled' | 'pending' | 'failed'

/**
 * 还在到账时页面重新读余额的间隔（毫秒）：每 2 秒一次、最多 15 次，与付款回跳轮询的前 30 秒相同
 * （登录响应之后的发放最多跑 30 秒）。用完后按当时读到的余额正常显示，不再等。
 */
export const ARRIVAL_POLL_DELAYS: readonly number[] = Array<number>(15).fill(2000)

/**
 * 服务端说积分还在到账时按 ARRIVAL_POLL_DELAYS 重新读取；`pending` 变为 false 即停。
 * 返回是否还要显示等待：次数用完后为 false。
 */
export function useCreditsArrival(pending: boolean, refresh: () => Promise<unknown>): boolean {
  const [exhausted, setExhausted] = useState(false)
  const latest = useRef(refresh)
  latest.current = refresh
  useEffect(() => {
    if (!pending) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    setExhausted(false)
    const poll = (attempt: number) => {
      const delay = ARRIVAL_POLL_DELAYS[attempt]
      if (delay === undefined) return setExhausted(true)
      timer = setTimeout(async () => {
        // 单次读取失败沿用上一次结果，下一次再读
        await latest.current().catch(() => undefined)
        if (!stopped) poll(attempt + 1)
      }, delay)
    }
    poll(0)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [pending])
  return pending && !exhausted
}

/** 应用区布局正在等积分到账：账单、用量页的余额此时还不是最终数字，显示等待 */
export const CreditsWaitingContext = createContext(false)
