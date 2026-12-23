import { analyticsPath } from '@xuanxue/shared/analytics'
import { isPvuvBlockedPath, PVUV_SHARE_PATHS } from '@xuanxue/shared/route-path'
import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { APP_AREA_PREFIXES } from '../i18n/app-area.ts'
import { PVUV_TOKEN_PATHS, rewritePvuvPath, rewritePvuvReport } from './pvuv-rewrite.ts'
import { PVUV_SENSITIVE_PATHS, pvuvPathAllowed } from './pvuv-url.ts'

// 本项目两站的实际语言前缀（模板用例只覆盖 en / zh）：参数与 pvuv.ts、pvuv-loader.ts 的绑定一致
const locales = templateConfig.i18n.locales
const options = { locales, appAreaPrefixes: APP_AREA_PREFIXES, tokenPaths: PVUV_TOKEN_PATHS }
const hosts = Object.values(templateConfig.sites).flatMap((site) => site.hosts)
const FAKE = 'FAKE-TOKEN-0001'
/**
 * 预期的敏感前缀，明确写出：漏登记到 PVUV_SENSITIVE_PATHS 的前缀不会同时从下面的矩阵里消失。
 * 认证类页面令牌在查询串，分享页、分享卡片令牌在路径里（折叠形式见 sensitiveReferrer）。
 */
const EXPECTED_SENSITIVE_PATHS = [
  '/reset-password',
  '/accept-invitation',
  '/login',
  '/register',
  '/forgot-password',
  '/verify-email',
  '/s',
  '/share-card',
] as const

describe('本项目语言前缀下的 pvuv 路由判定', () => {
  it('门禁与改写共用的敏感前缀与预期清单一致', () => {
    expect([...PVUV_SENSITIVE_PATHS].sort()).toEqual([...EXPECTED_SENSITIVE_PATHS].sort())
  })

  it('两站的每种语言都在 i18n.locales 里（pvuv 判定只读这一份）', () => {
    for (const site of Object.values(templateConfig.sites))
      for (const locale of site.locales) expect(locales).toContain(locale)
  })

  it('Plausible 与首触归因的分享路径脱敏结果与 pvuv 相同', () => {
    for (const locale of ['', ...locales.map((value) => `/${value.toLowerCase()}`)])
      for (const share of PVUV_SHARE_PATHS)
        for (const path of [
          `${locale}${share}/bazi/${FAKE}`,
          `${locale}${share}/bazi/${FAKE}/x/`,
          `${locale}${share.toUpperCase()}/bazi/${FAKE}`,
          `${locale}/%${share.charCodeAt(1).toString(16)}${share.slice(2)}/bazi/${FAKE}`,
          `${locale}/%25${share.charCodeAt(1).toString(16)}${share.slice(2)}/bazi/${FAKE}`,
          `${locale}${share}%2Fbazi%2F${FAKE}`,
          `${locale}${share}//bazi/${FAKE}`,
          `${locale}/blog/..%2F..%2F${share.slice(1)}/${FAKE}`,
        ]) {
          expect(analyticsPath(path), path).toBe(rewritePvuvPath(path, options))
          expect(analyticsPath(path), path).not.toContain(FAKE)
        }
  })

  for (const locale of locales) {
    const prefix = `/${locale.toLowerCase()}`

    it(`${prefix}：应用区不加载脚本，作为来源只留应用区前缀`, () => {
      for (const area of APP_AREA_PREFIXES) {
        for (const path of [`${prefix}${area}/x`, `/${locale}${area}/x`, `${prefix}${area}`]) {
          expect(pvuvPathAllowed(path, locales), path).toBe(false)
          expect(rewritePvuvPath(path, options), path).toBe(area)
        }
      }
      const origin = `https://${hosts[0]}`
      const out = JSON.parse(
        rewritePvuvReport(
          JSON.stringify({
            s: 'site',
            e: 'pageview',
            u: `${origin}/pricing`,
            r: `${origin}${prefix}/app/x`,
          }),
          { origin, hosts, ...options },
        ) as string,
      )
      expect(out.r).toBe(`${origin}/app`)
    })

    it(`${prefix}：分享页与分享卡片整段折叠，分享页不加载脚本`, () => {
      expect(pvuvPathAllowed(`${prefix}/s/bazi/${FAKE}`, locales)).toBe(false)
      expect(rewritePvuvPath(`${prefix}/s/bazi/${FAKE}`, options)).toBe(`${prefix}/s/:token`)
      expect(rewritePvuvPath(`${prefix}/s/bazi/${FAKE}/x`, options)).toBe(`${prefix}/s/:token`)
      expect(rewritePvuvPath(`/share-card/bazi/${FAKE}.png`, options)).toBe('/share-card/:token')
    })

    it(`${prefix}：认证页、分享页与分享卡片门禁拦下、事件整条丢弃、作为来源只留到前缀`, () => {
      const origin = `https://${hosts[0]}`
      for (const path of EXPECTED_SENSITIVE_PATHS) {
        const variants = [
          `${prefix}${path}/${FAKE}`,
          `/${locale.toUpperCase()}${path.toUpperCase()}/${FAKE}`,
          `${prefix}%2F${path.slice(1)}%2F${FAKE}`,
          `${prefix}/%25${path.charCodeAt(1).toString(16)}${path.slice(2)}/${FAKE}`,
          `${prefix}/blog/..%2F..%2F${path.slice(1)}/${FAKE}`,
        ]
        for (const variant of variants) {
          expect(pvuvPathAllowed(variant, locales), variant).toBe(false)
          expect(isPvuvBlockedPath(variant, locales), variant).toBe(true)
          expect(
            rewritePvuvReport(
              JSON.stringify({ s: 'site', e: 'pageview', u: `${origin}${variant}` }),
              { origin, hosts, ...options },
            ),
            variant,
          ).toBeNull()
          expect(rewritePvuvPath(variant, options), variant).not.toContain(FAKE)
        }
        expect(rewritePvuvPath(`${prefix}${path}/${FAKE}`, options)).toBe(
          path === '/s' ? `${prefix}/s/:token` : `${prefix}${path}/:token`,
        )
      }
    })
  }

  it('本项目没有额外的令牌路径形态：分享页由内置规则折叠', () => {
    expect(PVUV_TOKEN_PATHS).toEqual([])
    expect(rewritePvuvPath(`/s/bazi/${FAKE}`, options)).toBe('/s/:token')
  })
})
