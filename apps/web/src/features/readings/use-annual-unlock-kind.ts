import { useEffect, useState } from 'react'
import { getLocale } from '../../paraglide/runtime.js'
import { annualFallbackKind } from './annual-report.ts'
import { getAnnualUnlockKind } from './annual-unlock.functions.ts'
import { peekUnlockToken, UNLOCK_PARAM } from './unlock.ts'

type AnnualUnlockKind = 'annual-east' | 'bazi-full' | 'saju-full'
const KINDS: readonly string[] = ['annual-east', 'bazi-full', 'saju-full']

/**
 * 登录 / 支付回跳（`?unlock=`）时令牌里写着发起解锁的详批类型：直接用它，解锁卡在首次渲染就挂载，
 * 才能在工具页读取 `#r=` 之前写入分享输入、并在挂载时接着完成解锁（unlock-card.tsx 第 1、2 步）。
 * 服务端渲染时没有地址，返回 null；此时解锁卡本就不输出内容，水合前后 DOM 一致。
 */
export function resumeAnnualKind(): AnnualUnlockKind | null {
  if (typeof window === 'undefined') return null
  const token = new URLSearchParams(window.location.search).get(UNLOCK_PARAM)
  const kind = token ? peekUnlockToken(token)?.kind : undefined
  return kind && KINDS.includes(kind) ? (kind as AnnualUnlockKind) : null
}

/**
 * 流年页解锁卡的详批类型（annual-report-2027 design 决策 4）：客户端挂载后读取服务端判定。
 * 读取中返回 null，页面可先不渲染解锁卡，避免先挂终身详批再换成年度详批；读取失败时回退到终身详批。
 */
export function useAnnualUnlockKind(): AnnualUnlockKind | null {
  const locale = getLocale()
  const [kind, setKind] = useState<AnnualUnlockKind | null>(resumeAnnualKind)
  useEffect(() => {
    let active = true
    getAnnualUnlockKind({ data: { locale } })
      .then((result) => {
        if (active) setKind(result.kind)
      })
      .catch(() => {
        if (active) setKind((current) => current ?? annualFallbackKind(locale))
      })
    return () => {
      active = false
    }
  }, [locale])
  return kind
}
