import { readFileSync } from 'node:fs'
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

// 文案守卫：注册赠送与价格只用占位符（改配置后文案跟着对）；不够付或注册页提示里不得出现「免费」
describe('解锁漏斗文案（unlock-login-funnel）', () => {
  const LOCALES = ['en', 'es', 'ja', 'ko', 'zh-Hans', 'zh-Hant']
  const FUNNEL = /^readings_unlock_(free|signin|register)_/
  // 「6 位验证码」是验证码位数，不是赠送或价格
  const DIGITS_ALLOWED = new Set(['readings_unlock_signin_email_hint'])
  const NEEDS_BONUS = [
    'readings_unlock_free_headline',
    'readings_unlock_signin_free',
    'readings_unlock_signin_bonus',
    'readings_unlock_register_hint',
  ]
  const NOT_FREE = [
    'readings_unlock_signin_bonus',
    'readings_unlock_signin_plain',
    'readings_unlock_register_hint',
    'readings_unlock_signin_email',
    'readings_unlock_signin_email_hint',
  ]
  const FREE_WORDS = /免费|免費|free|gratis|無料|무료/i
  const messages = (locale: string): Record<string, string> =>
    JSON.parse(
      readFileSync(new URL(`../../../messages/${locale}/readings.json`, import.meta.url), 'utf8'),
    )

  for (const locale of LOCALES)
    it(`${locale}：数字用占位符，不够付的文案不写免费`, () => {
      const all = messages(locale)
      const keys = Object.keys(all).filter((key) => FUNNEL.test(key))
      expect(keys.length).toBeGreaterThan(0)
      for (const key of keys)
        if (!DIGITS_ALLOWED.has(key))
          expect(all[key], `${key} 写死了数字，改用 {bonus} / {credits}`).not.toMatch(/\d/)
      for (const key of NEEDS_BONUS) expect(all[key], key).toContain('{bonus}')
      for (const key of NOT_FREE) expect(all[key], `${key} 不能承诺免费`).not.toMatch(FREE_WORDS)
    })
})
