import { aiReferrer } from '@xuanxue/shared/ai-referrer'
import { FIRST_TOUCH_COOKIE, parseFirstTouch, readCookie } from '@xuanxue/shared/analytics'
import { type ComponentType, useEffect, useState } from 'react'
import { trackingAllowed } from '../analytics/track.ts'
import { useSiteId } from '../site/context.tsx'
import { canAskAiPrompt } from './handled.ts'

/**
 * AI 引荐问询的按需加载（openspec add-ai-referral-question）：工具页算出结果后挂载。服务端与首次渲染输出 null，
 * 只有东方站、首次来源是 ChatGPT / Perplexity / Claude、没开 Do Not Track 或 Global Privacy Control、
 * 且没处理过的访客才下载卡片与文案。
 */
export function AiPromptLoader() {
  const site = useSiteId()
  const [Card, setCard] = useState<ComponentType | null>(null)
  useEffect(() => {
    if (site !== 'east' || !trackingAllowed()) return
    if (!aiReferrer(parseFirstTouch(readCookie(document.cookie, FIRST_TOUCH_COOKIE)))) return
    if (!canAskAiPrompt()) return
    let active = true
    import('./card.tsx').then(
      (module) => {
        if (active) setCard(() => module.AiPromptCard)
      },
      // 卡片可有可无：取不到就不显示
      () => {},
    )
    return () => {
      active = false
    }
  }, [site])
  return Card && <Card />
}
