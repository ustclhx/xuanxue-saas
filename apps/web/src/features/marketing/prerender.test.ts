import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { COMPAT_SCENARIO_TOOL_ROUTES } from '../east-content/compat/paths.ts'
import { TAI_SUI_YEAR_TOOL_ROUTES } from '../east-content/tai-sui-year/paths.ts'
import { YEARLY_TOOL_ROUTES } from '../east-content/yearly/paths.ts'
import { ZODIAC_TOOL_ROUTES } from '../east-content/zodiac/paths.ts'
import { ZODIAC_PAIR_TOOL_ROUTES } from '../east-content/zodiac-pair/paths.ts'
import { TOOLS_HUB_ID } from '../tools/hub/routes.ts'
import { NUMEROLOGY_ROUTES } from '../tools/numerology/routes.ts'
import { TOOL_ROUTES } from '../tools/registry.ts'
import { TAROT_MEANING_ROUTES } from '../tools/tarot/meaning-routes.ts'
import { ANGEL_TOOL_ROUTES } from '../west-content/angel-numbers/paths.ts'
import { MOON_TOOL_ROUTES } from '../west-content/moon/paths.ts'
import { NATAL_TOOL_ROUTES } from '../west-content/natal-chart/paths.ts'
import { PERSONAL_YEAR_TOOL_ROUTES } from '../west-content/personal-year/paths.ts'
import { RETROGRADE_TOOL_ROUTES } from '../west-content/retrograde-calendar/paths.ts'
import { TAROT_YEAR_TOOL_ROUTES } from '../west-content/tarot-year/paths.ts'
import { YEARLY_FORECAST_TOOL_ROUTES } from '../west-content/yearly-forecast/paths.ts'
import { WESTERN_ZODIAC_TOOL_ROUTES } from '../west-content/zodiac/paths.ts'
import { isPrerenderedPath, prerenderEntryPages } from './prerender.ts'

const locales = ['en', 'zh-Hant', 'zh-Hans', 'ko']

describe('预渲染范围（tasks.md 3.1、3.3）', () => {
  it('首页、博客、法律页与文档在各语言下都预渲染', () => {
    for (const path of [
      '/',
      '/zh-hant',
      '/ko/',
      '/blog',
      '/blog/welcome',
      '/zh-hant/blog/tags/guide',
    ]) {
      expect(isPrerenderedPath(path, locales), path).toBe(true)
    }
    for (const path of [
      '/refund',
      '/ko/privacy',
      '/docs',
      '/zh-hant/docs/configuration',
      '/faq',
      '/zh-hans/faq',
    ]) {
      expect(isPrerenderedPath(path, locales), path).toBe(true)
    }
  })

  it('依赖数据库或会话的页面不预渲染', () => {
    for (const path of [
      '/pricing',
      '/ko/pricing',
      '/login',
      '/app',
      '/blogger',
      '/fr/blog',
      '/zh/blog',
    ]) {
      expect(isPrerenderedPath(path, locales), path).toBe(false)
    }
  })

  it('入口为各语言首页：默认语言无前缀，其他语言使用小写前缀', () => {
    // 批量内容页另由 numerology/seo.test.ts 与 tarot/meanings.test.ts 验证完整性
    const tools = TOOL_ROUTES.filter(
      (tool) =>
        !NUMEROLOGY_ROUTES.includes(tool) &&
        !TAROT_MEANING_ROUTES.includes(tool) &&
        // 生肖页由 east-content/zodiac/zodiac.test.ts 验证
        !ZODIAC_TOOL_ROUTES.includes(tool) &&
        // 月相页由 west-content/moon/moon.test.tsx 验证
        !MOON_TOOL_ROUTES.includes(tool) &&
        // 西方星座页由 west-content/zodiac/western-zodiac.test.tsx 验证
        !WESTERN_ZODIAC_TOOL_ROUTES.includes(tool) &&
        // angel numbers 页由 west-content/angel-numbers/angel.test.tsx 验证
        !ANGEL_TOOL_ROUTES.includes(tool) &&
        // 2027 太歲页由 east-content/almanac/nongminli.test.tsx 验证
        !TAI_SUI_YEAR_TOOL_ROUTES.includes(tool) &&
        // 年度生肖页由 east-content/yearly/yearly.test.ts 验证
        !YEARLY_TOOL_ROUTES.includes(tool) &&
        // 合盘场景页由 east-content/compat/compat.test.ts 验证
        !COMPAT_SCENARIO_TOOL_ROUTES.includes(tool) &&
        // 生肖配对由 east-content/zodiac-pair/zodiac-pair.test.ts 验证
        !ZODIAC_PAIR_TOOL_ROUTES.includes(tool) &&
        // personal year 页由 west-content/personal-year/personal-year.test.tsx 验证
        !PERSONAL_YEAR_TOOL_ROUTES.includes(tool) &&
        // 三巨头计算器与出生星盘由 west-content/natal-chart/natal-chart.test.tsx 验证
        !NATAL_TOOL_ROUTES.includes(tool) &&
        // 逆行日历由 west-content/retrograde-calendar/retrograde.test.tsx 验证
        !RETROGRADE_TOOL_ROUTES.includes(tool) &&
        // 西方站年度报告页由 west-content/yearly-forecast/yearly-forecast.test.tsx 验证
        !YEARLY_FORECAST_TOOL_ROUTES.includes(tool) &&
        // 塔罗年度牌计算器由 west-content/tarot-year/tarot-year.test.tsx 验证
        !TAROT_YEAR_TOOL_ROUTES.includes(tool) &&
        // 「全部工具」枢纽页由 tools/hub/hub.test.tsx 验证
        tool.id !== TOOLS_HUB_ID,
    )
    expect(prerenderEntryPages(templateConfig, tools)).toEqual([
      { path: '/zh-hant' },
      // 东方站排盘工具（TOOL_ROUTES，openspec add-bazi-saju-chart）；
      // 八字排盤 / 만세력主工具页在关键词 URL（separate-landing-homepage D1），语言首页仍预渲染
      { path: '/zh-hant/八字排盤' },
      { path: '/zh-hant/紫微斗數排盤' },
      { path: '/zh-hant/命盤查詢' },
      // 日干查询入口四页（预渲染；收录开关在 seo/noindex-families.ts 的 eastDayMaster）
      { path: '/zh-hant/日主查詢' },
      // 八字合盘多语言版（content-growth-v2-tools 12.3）
      { path: '/zh-hant/八字合盤' },
      // 塔罗牌阵（openspec add-tarot-reading）
      { path: '/zh-hant/塔羅' },
      { path: '/zh-hant/塔羅/每日一張' },
      { path: '/zh-hant/塔羅/是非' },
      { path: '/zh-hant/塔羅/凱爾特十字' },
      { path: '/zh-hant/八字/大運' },
      { path: '/zh-hant/八字/喜用神' },
      { path: '/zh-hant/八字/五行' },
      { path: '/zh-hant/八字/身強身弱' },
      { path: '/zh-hant/八字/空亡' },
      { path: '/zh-hant/八字/神煞' },
      { path: '/zh-hant/八字/八字重量' },
      { path: '/zh-hant/八字/十神' },
      // content-growth-v2-tools 第 7 组：个人 2027 流年工具
      { path: '/zh-hant/2027流年' },
      { path: '/zh-hans' },
      { path: '/zh-hans/八字排盘' },
      { path: '/zh-hans/紫微斗数排盘' },
      { path: '/zh-hans/命盘查询' },
      { path: '/zh-hans/八字合盘' },
      { path: '/zh-hans/塔罗' },
      { path: '/zh-hans/塔罗/每日一张' },
      { path: '/zh-hans/塔罗/是非' },
      { path: '/zh-hans/塔罗/凯尔特十字' },
      { path: '/zh-hans/八字/大运' },
      { path: '/zh-hans/八字/喜用神' },
      { path: '/zh-hans/八字/五行' },
      { path: '/zh-hans/八字/身强身弱' },
      { path: '/zh-hans/八字/空亡' },
      { path: '/zh-hans/八字/神煞' },
      { path: '/zh-hans/八字/八字重量' },
      { path: '/zh-hans/八字/十神' },
      { path: '/zh-hans/2027流年' },
      { path: '/ko' },
      { path: '/ko/만세력' },
      { path: '/ko/일간' },
      { path: '/ko/사주궁합' },
      { path: '/ko/타로' },
      { path: '/ko/타로/오늘의-카드' },
      { path: '/ko/타로/예-아니오' },
      { path: '/ko/타로/켈틱-크로스' },
      { path: '/ko/사주/대운' },
      { path: '/ko/사주/용신' },
      { path: '/ko/사주/오행' },
      { path: '/ko/사주/신강신약' },
      { path: '/ko/사주/공망' },
      { path: '/ko/사주/신살' },
      { path: '/ko/사주/십신' },
      { path: '/ko/사주/일주' },
      { path: '/ko/토정비결' },
      { path: '/ko/2027-신년-사주' },
      // 日语（add-locales-eu-ja 第 4 组，pending：照常预渲染供 staging，正式域名由站点守卫返回 404）
      { path: '/ja' },
      { path: '/ja/四柱推命' },
      { path: '/ja/紫微斗数' },
      { path: '/ja/日干' },
      { path: '/ja/四柱推命相性' },
      { path: '/ja/タロット' },
      { path: '/ja/タロット/一枚引き' },
      { path: '/ja/タロット/イエスノー' },
      { path: '/ja/タロット/ケルト十字' },
      { path: '/ja/年間運勢' },
      // 东方站英文入口页（D5）
      { path: '/en' },
      // 东方站根路径英文（5b）：预渲染文件在 `/en/…` 命名空间，对外地址无前缀（features/east-en/paths.ts）
      { path: '/en/bazi-calculator' },
      { path: '/en/zi-wei-dou-shu' },
      { path: '/en/day-master-calculator' },
      { path: '/en/bazi-compatibility' },
      { path: '/en/tarot-spreads' },
      { path: '/en/tarot-spreads/one-card' },
      { path: '/en/tarot-spreads/pick-a-card' },
      { path: '/en/tarot-spreads/celtic-cross' },
      { path: '/en/bazi-2027' },
      { path: '/en/faq' },
      { path: '/en/privacy' },
      { path: '/en/terms' },
      { path: '/en/refund' },
      { path: '/en/disclaimer' },
      { path: '/' },
      { path: '/tarot' },
      { path: '/tarot/daily' },
      { path: '/tarot/yes-or-no' },
      { path: '/tarot/celtic-cross' },
      // 主题牌阵页（content-growth-v2-tools 第 28 组，只有 en）
      { path: '/tarot/love' },
      { path: '/tarot/career' },
      { path: '/tarot/full-moon' },
      // 西班牙语（add-locales-eu-ja 第 5 组，pending 也预渲染供 staging 验收；正式域名由站点守卫返回 404）
      { path: '/es' },
      { path: '/es/tarot' },
      { path: '/es/tarot/carta-del-dia' },
      { path: '/es/tarot/si-o-no' },
      { path: '/es/tarot/cruz-celta' },
    ])
  })

  it('主工具页与语言首页都预渲染（separate-landing-homepage D1）', () => {
    const entries = prerenderEntryPages(templateConfig)
    for (const path of ['/', '/life-path-number', '/zh-hant', '/zh-hant/八字排盤', '/ko/만세력'])
      expect(entries, path).toContainEqual({ path })
    for (const path of [
      '/life-path-number',
      '/life-path-number/7',
      encodeURI('/zh-hant/八字排盤'),
      encodeURI('/zh-hans/八字排盘'),
      encodeURI('/ko/만세력'),
    ])
      expect(isPrerenderedPath(path, locales), path).toBe(true)
    // 另一语言的 slug 没有登记
    expect(isPrerenderedPath(encodeURI('/ko/八字排盤'), locales)).toBe(false)
  })
})

it('工具注册点支持异名与编码路径，并按站点注册入口', () => {
  const tools = [
    { id: 'bazi', site: 'east' as const, paths: { 'zh-Hant': '/八字排盤/', ko: '/' }, titles: {} },
  ]
  expect(prerenderEntryPages(templateConfig, tools)).toContainEqual({ path: '/zh-hant/八字排盤/' })
  expect(isPrerenderedPath('/zh-hant/%E5%85%AB%E5%AD%97%E6%8E%92%E7%9B%A4/', locales, tools)).toBe(
    true,
  )
  expect(isPrerenderedPath('/ko/八字排盤', locales, tools)).toBe(false)
  expect(isPrerenderedPath('/zh-hant/八字排盤/guide', locales, tools)).toBe(true)
  expect(isPrerenderedPath('/ko/login', locales, tools)).toBe(false)
  expect(isPrerenderedPath('/_site/east', locales)).toBe(false)
})
