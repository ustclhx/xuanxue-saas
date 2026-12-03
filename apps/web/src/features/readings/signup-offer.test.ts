import { READING_KINDS, settingDefaults } from '@xuanxue/db'
import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { coversWithSignupBonus, newAccountSignupBonus } from './signup-offer.ts'

describe('注册赠送是否够付这一份（openspec unlock-login-funnel 决策 1）', () => {
  it('赠送不少于价格才算够', () => {
    expect(coversWithSignupBonus(10, 15)).toBe(true)
    expect(coversWithSignupBonus(15, 15)).toBe(true)
    expect(coversWithSignupBonus(16, 15)).toBe(false)
  })

  it('赠送为 0 或价格无效时不算', () => {
    expect(coversWithSignupBonus(10, 0)).toBe(false)
    expect(coversWithSignupBonus(0, 15)).toBe(false)
  })

  it('新注册赠送取配置值', () => {
    expect(newAccountSignupBonus()).toBe(
      templateConfig.credits.enabled ? templateConfig.billing.signupBonusCredits : 0,
    )
  })

  // 守卫：默认价格下每种详批都够免费拿。后台调价超过赠送时页面会自动不写「免费」（运行时判定），
  // 这里失败说明改了默认价格或赠送数：确认「免费获取」对该详批不再出现是预期，再改这里。
  it('每种详批的默认价格都不超过注册赠送', () => {
    for (const kind of READING_KINDS)
      expect(
        coversWithSignupBonus(settingDefaults[`readings.${kind}.credits`], newAccountSignupBonus()),
        kind,
      ).toBe(true)
  })
})
