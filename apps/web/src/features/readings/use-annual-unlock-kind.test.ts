// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest'
import { resumeAnnualKind } from './use-annual-unlock-kind.ts'

/** 只拼出令牌正文：peekUnlockToken 不验签，签名段随意 */
function token(kind: string) {
  const body = btoa(JSON.stringify({ v: 1, kind, share: {}, returnTo: '/yearly', exp: 1 }))
  return `${body.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}.sig`
}

afterEach(() => window.history.replaceState(null, '', '/'))

describe('流年页解锁类型：登录 / 支付回跳', () => {
  it('地址带 `?unlock=` 时直接取令牌里的详批类型，解锁卡首次渲染即可挂载', () => {
    window.history.replaceState(null, '', `/?unlock=${token('annual-east')}`)
    expect(resumeAnnualKind()).toBe('annual-east')
    window.history.replaceState(null, '', `/?unlock=${token('saju-full')}`)
    expect(resumeAnnualKind()).toBe('saju-full')
  })

  it('没有令牌、令牌无法解析或类型不属于流年页时返回 null，等服务端判定', () => {
    expect(resumeAnnualKind()).toBeNull()
    window.history.replaceState(null, '', '/?unlock=garbage')
    expect(resumeAnnualKind()).toBeNull()
    window.history.replaceState(null, '', `/?unlock=${token('tarot-full')}`)
    expect(resumeAnnualKind()).toBeNull()
  })
})
