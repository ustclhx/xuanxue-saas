import { useCallback, useEffect, useState } from 'react'
import { getLocale } from '../../paraglide/runtime.js'
import { annualFallbackKind } from './annual-report.ts'
import { getAnnualUnlockKind } from './annual-unlock.functions.ts'
import { peekUnlockToken, UNLOCK_PARAM } from './unlock.ts'

export type AnnualUnlockKind = 'annual-east' | 'bazi-full' | 'saju-full'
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

type Resume = { readonly kind: AnnualUnlockKind; readonly locked: boolean }

/**
 * 流年页解锁卡的详批类型（annual-report-2027 design 决策 4）：客户端挂载后读取服务端判定。
 * 读取中 kind 为 null，页面先不渲染解锁卡，避免先挂终身详批再换成年度详批；读取失败时回退到终身详批。
 *
 * 回跳时先锁定令牌里的类型，直到卡片报告续接结束（`onResumeEnd`）；期间服务端判定晚到也不改类型。
 * 续接已开始输出报告（`report`）时一直保持该类型；没有生成（`other`，含续接中服务调用失败）时解锁，
 * 改用服务端判定（服务端还没返回时先沿用令牌类型）。类型变了由页面按 kind 作 key 重挂卡片。
 */
export function useAnnualUnlockKind(): {
  kind: AnnualUnlockKind | null
  onResumeEnd: (outcome: 'report' | 'other') => void
} {
  const locale = getLocale()
  const [resume, setResume] = useState<Resume | null>(() => {
    const kind = resumeAnnualKind()
    return kind ? { kind, locked: true } : null
  })
  const [served, setServed] = useState<AnnualUnlockKind | null>(null)
  useEffect(() => {
    let active = true
    getAnnualUnlockKind({ data: { locale } })
      .then((result) => {
        if (active) setServed(result.kind)
      })
      .catch(() => {
        if (active) setServed(annualFallbackKind(locale))
      })
    return () => {
      active = false
    }
  }, [locale])
  const onResumeEnd = useCallback((outcome: 'report' | 'other') => {
    if (outcome === 'other') setResume((current) => current && { ...current, locked: false })
  }, [])
  const kind = resume?.locked ? resume.kind : (served ?? resume?.kind ?? null)
  return { kind, onResumeEnd }
}
