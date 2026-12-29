import type { FirstTouch } from './analytics.ts'

// 不放进 analytics.ts：那个模块在每个页面的首屏脚本里，这里只有工具页与接口用得到
export const AI_REFERRERS = ['chatgpt', 'perplexity', 'claude'] as const
export type AiReferrer = (typeof AI_REFERRERS)[number]

const AI_REFERRER_HOSTS: Readonly<Record<AiReferrer, readonly string[]>> = {
  chatgpt: ['chatgpt.com', 'chat.openai.com'],
  perplexity: ['perplexity.ai'],
  claude: ['claude.ai'],
}

/**
 * 首次来源是不是 AI 助手（openspec add-ai-referral-question）：认域名及其子域（末尾带点也算），以及 `utm_source` 的简写。
 * UTM 与来源域名指向不同的 AI 时取 `source`，与统计按 `source` 归因一致。前端决定显示、服务端决定收不收都用它。
 */
export function aiReferrer(
  touch: Pick<FirstTouch, 'source' | 'referrerHost'> | null | undefined,
): AiReferrer | null {
  for (const value of [touch?.source, touch?.referrerHost]) {
    const name = value?.trim().toLowerCase().replace(/\.$/, '')
    const match = AI_REFERRERS.find(
      (id) =>
        name === id ||
        AI_REFERRER_HOSTS[id].some((host) => name === host || name?.endsWith(`.${host}`)),
    )
    if (match) return match
  }
  return null
}
