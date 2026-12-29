import { describe, expect, it } from 'vitest'
import { aiReferrer } from './ai-referrer.ts'

describe('AI 引荐来源', () => {
  it.each([
    ['chatgpt.com', '', 'chatgpt'],
    ['ChatGPT.com', '', 'chatgpt'],
    ['chatgpt', '', 'chatgpt'],
    ['chat.openai.com', '', 'chatgpt'],
    ['www.perplexity.ai', '', 'perplexity'],
    ['perplexity', '', 'perplexity'],
    ['claude.ai', '', 'claude'],
    // 主机名末尾带点是同一个域名
    ['chatgpt.com.', '', 'chatgpt'],
    ['newsletter', 'www.perplexity.ai.', 'perplexity'],
    ['notchatgpt.com.', '', null],
    ['chatgpt.com.example.com.', '', null],
    // UTM 写了别的来源，靠来源域名认出
    ['newsletter', 'chatgpt.com', 'chatgpt'],
    // 两者指向不同的 AI 时取 source
    ['perplexity', 'chatgpt.com', 'perplexity'],
    ['notchatgpt.com', '', null],
    ['chatgpt.com.example.com', '', null],
    ['openai.com', '', null],
    ['claude.com', '', null],
    ['google.com', 'www.google.com', null],
    ['direct', '', null],
  ])('source=%s referrer=%s → %s', (source, referrerHost, expected) => {
    expect(aiReferrer({ source, referrerHost })).toBe(expected)
  })

  it('没有首触记录时不算', () => {
    expect(aiReferrer(null)).toBeNull()
  })
})
