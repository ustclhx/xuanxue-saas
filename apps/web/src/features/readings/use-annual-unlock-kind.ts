import { useEffect, useState } from 'react'
import { getLocale } from '../../paraglide/runtime.js'
import { annualFallbackKind } from './annual-report.ts'
import { getAnnualUnlockKind } from './annual-unlock.functions.ts'

/**
 * 流年页解锁卡的详批类型（annual-report-2027 design 决策 4）：客户端挂载后读取服务端判定。
 * 读取中返回 null，页面可先不渲染解锁卡，避免先挂终身详批再换成年度详批；读取失败时回退到终身详批。
 */
export function useAnnualUnlockKind(): 'annual-east' | 'bazi-full' | 'saju-full' | null {
  const locale = getLocale()
  const [kind, setKind] = useState<'annual-east' | 'bazi-full' | 'saju-full' | null>(null)
  useEffect(() => {
    let active = true
    setKind(null)
    getAnnualUnlockKind({ data: { locale } })
      .then((result) => {
        if (active) setKind(result.kind)
      })
      .catch(() => {
        if (active) setKind(annualFallbackKind(locale))
      })
    return () => {
      active = false
    }
  }, [locale])
  return kind
}
