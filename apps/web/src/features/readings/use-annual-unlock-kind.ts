import { useEffect, useState } from 'react'
import { getLocale } from '../../paraglide/runtime.js'
import { type AnnualSite, type AnnualUnlockKind, annualFallbackKind } from './annual-report.ts'
import { getAnnualUnlockKind } from './annual-unlock.functions.ts'
import { peekUnlockToken, UNLOCK_PARAM } from './unlock.ts'

export type { AnnualUnlockKind }

/** 各站年度报告页的解锁卡可能挂的类型：回跳令牌只认本站的，别站的令牌按普通访问处理 */
const SITE_KINDS: Readonly<Record<AnnualSite, readonly AnnualUnlockKind[]>> = {
  east: ['annual-east', 'bazi-full', 'saju-full'],
  west: ['annual-west', 'numerology-full'],
}

/**
 * 登录 / 支付回跳（`?unlock=`）时令牌里写着发起解锁的详批类型：直接用它，解锁卡在首次渲染就挂载，
 * 才能在工具页读取 `#r=` 之前写入分享输入、并在挂载时接着完成解锁（unlock-card.tsx 第 1、2 步）。
 * 服务端渲染时没有地址，返回 null；此时解锁卡本就不输出内容，水合前后 DOM 一致。
 */
export function resumeAnnualKind(site: AnnualSite = 'east'): AnnualUnlockKind | null {
  if (typeof window === 'undefined') return null
  const token = new URLSearchParams(window.location.search).get(UNLOCK_PARAM)
  const kind = token ? peekUnlockToken(token)?.kind : undefined
  return kind && (SITE_KINDS[site] as readonly string[]).includes(kind)
    ? (kind as AnnualUnlockKind)
    : null
}

/**
 * 年度报告页解锁卡的详批类型（annual-report-2027 design 决策 4、7；东方站流年页与西方站年度报告页共用，`site` 默认东方站）。
 * - 带令牌的登录 / 支付回跳：固定为令牌里的类型，直到离开页面都不切换（续接成功、失败、付款确认超时、判定晚到都一样），
 *   不读服务端判定。该类型若已被后台关闭，由服务端在生成与报价时照常拒绝，卡片显示现有的不可用状态，不换成另一类型。
 * - 普通访问：客户端挂载后读取服务端判定；读取中为 null，页面先不渲染解锁卡，避免先挂终身详批再换；读取失败回退终身详批。
 */
export function useAnnualUnlockKind(site: AnnualSite = 'east'): AnnualUnlockKind | null {
  const locale = getLocale()
  const [resume] = useState(() => resumeAnnualKind(site))
  const [served, setServed] = useState<AnnualUnlockKind | null>(null)
  useEffect(() => {
    if (resume) return
    let active = true
    getAnnualUnlockKind({ data: { locale, site } })
      .then((result) => {
        if (active) setServed(result.kind)
      })
      .catch(() => {
        if (active) setServed(annualFallbackKind(locale, site))
      })
    return () => {
      active = false
    }
  }, [locale, resume, site])
  return resume ?? served
}
