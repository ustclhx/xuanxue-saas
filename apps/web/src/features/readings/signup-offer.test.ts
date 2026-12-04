import { readFileSync } from 'node:fs'
import { READING_KINDS, settingDefaults } from '@xuanxue/db'
import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { coversWithSignupBonus, freeSignupBonus, newAccountSignupBonus } from './signup-offer.ts'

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

  it('报价里的免费额：够付时为赠送额，价格高于赠送（后台调价）时为 0', () => {
    const bonus = newAccountSignupBonus()
    expect(freeSignupBonus(bonus)).toBe(bonus)
    expect(freeSignupBonus(bonus + 1)).toBe(0)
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
    'readings_unlock_signin_note',
  ]
  const FIRST: Record<string, RegExp> = {
    en: /first/i,
    // 西语卡片主文案宽度只够三行，首次注册由按钮下说明「una vez por correo」写明
    es: /primer|requisitos/,
    ja: /初回/,
    ko: /첫/,
    'zh-Hans': /首次/,
    'zh-Hant': /首次/,
  }
  const ONCE: Record<string, RegExp> = {
    en: /once per email/,
    es: /una vez por correo/,
    ja: /一度だけ/,
    ko: /한 번/,
    'zh-Hans': /限一次/,
    'zh-Hant': /限一次/,
  }
  const ENOUGH: Record<string, RegExp> = {
    en: /enough credits/,
    es: /suficientes créditos/,
    ja: /足りていれば/,
    ko: /충분하면/,
    'zh-Hans': /足够时/,
    'zh-Hant': /足夠時/,
  }
  // 赠送黑名单（后台 billing.signupBonusDomainBlacklist）里的邮箱拿不到赠送：承诺免费 / 自动生成的文案
  // 要以「符合条件」为前提，并说明部分邮箱域名不参与（审查 r2）
  const ELIGIBLE: Record<string, RegExp> = {
    en: /eligible/i,
    es: /cumples (?:los )?requisitos/,
    ja: /条件を満た/,
    ko: /조건/,
    'zh-Hans': /符合条件/,
    'zh-Hant': /符合條件/,
  }
  const EXCLUDED: Record<string, RegExp> = {
    en: /domains/,
    es: /dominios/,
    ja: /ドメイン/,
    ko: /도메인/,
    'zh-Hans': /域名/,
    'zh-Hant': /網域/,
  }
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
        expect(all[key], `${key} 写死了数字，改用 {bonus} / {credits}`).not.toMatch(/\d/)
      for (const key of NEEDS_BONUS) expect(all[key], key).toContain('{bonus}')
      for (const key of NOT_FREE) expect(all[key], `${key} 不能承诺免费`).not.toMatch(FREE_WORDS)
      // 赠送资格写清：首次注册、每个邮箱一次（packages/billing/src/signup.ts 按规范化邮箱全局只发一次）
      expect(all.readings_unlock_free_headline, '卡片主文案要写「首次注册」').toMatch(
        FIRST[locale] ?? /$^/,
      )
      for (const key of [
        'readings_unlock_signin_free',
        'readings_unlock_signin_bonus',
        'readings_unlock_register_hint',
      ])
        expect(all[key], `${key} 要写「每个邮箱一次」`).toMatch(ONCE[locale] ?? /$^/)
      for (const key of [
        'readings_unlock_free_headline',
        'readings_unlock_free_note',
        'readings_unlock_signin_free',
        'readings_unlock_signin_bonus',
        'readings_unlock_register_hint',
      ])
        expect(all[key], `${key} 要以「符合条件」为前提（黑名单邮箱拿不到赠送）`).toMatch(
          ELIGIBLE[locale] ?? /$^/,
        )
      for (const key of [
        'readings_unlock_free_note',
        'readings_unlock_signin_free',
        'readings_unlock_signin_bonus',
        'readings_unlock_register_hint',
      ])
        expect(all[key], `${key} 要说明部分邮箱域名不参与赠送`).toMatch(EXCLUDED[locale] ?? /$^/)
      // 卡片上未登录且不够付时的说明：自动开始要以「积分足够」为条件
      expect(all.readings_unlock_signin_note, '「需要登录」说明的自动开始要写明积分足够时').toMatch(
        ENOUGH[locale] ?? /$^/,
      )
      // 不够付 / 无赠送时回到结果页可能要先补积分，不能承诺自动生成
      for (const key of ['readings_unlock_signin_bonus', 'readings_unlock_signin_plain'])
        expect(all[key], `${key} 不能承诺自动生成`).not.toMatch(
          /自动|自動|automatic|automátic|자동/i,
        )
      // 解锁登录回跳后没拿到注册赠送的原因（不在 FUNNEL 前缀内）：六种语言都有、不写死数字、不点名另一站
      for (const key of ['readings_unlock_bonus_used', 'readings_unlock_bonus_excluded']) {
        expect(all[key], `${key} 缺少 ${locale} 文案`).toBeTruthy()
        expect(all[key], key).not.toMatch(/\d|Arcanumber|Ganjiday|干支日/)
        expect(all[key], `${key} 的连字符改用不换行连字符 \\u2011`).not.toMatch(/\w[-\u2010]\w/)
      }
      // 词内连字符必须是不换行连字符（\u2011）：普通连字符处会折行（如 sign-ups 断成 sign- / ups）
      for (const key of keys)
        expect(all[key], `${key} 的连字符改用不换行连字符 \\u2011`).not.toMatch(/\w[-\u2010]\w/)
      // 分隔符（· — –）前必须是不换行空格（\u00a0）：折行时分隔符留在上一行行尾，不落到下一行行首
      for (const key of keys)
        expect(all[key], `${key} 的分隔符前改用不换行空格 \\u00a0`).not.toMatch(/[ \t][·—–]/)
    })
})
