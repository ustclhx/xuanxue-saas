import { SITE_IDS, type SiteId } from '@xuanxue/config'
import { describe, expect, it } from 'vitest'
import { templateConfig } from '../../server/template-config.ts'
import { AUTH_PAGE_PATHS } from '../i18n/auth-locale.ts'
import { releasedSiteLocales } from '../i18n/rollout.ts'
import { authPageHead } from '../seo/metadata.ts'
import { authBrandName } from './auth-layout.tsx'

/** 站点品牌在各语言下的全部写法 */
function brandNames(site: SiteId): string[] {
  const { brand } = templateConfig.sites[site]
  return [brand.name, ...Object.values(brand.names ?? {})]
}

// 守卫：认证页在每个站、每种已发布语言下的品牌、标题与 canonical 都是本站的，不出现另一站的品牌名。
// 无前缀英文认证页两站同形（`/login`），品牌按请求所在站点取，不按 en 的归属站点。
describe('认证页品牌按站点', () => {
  for (const site of SITE_IDS) {
    const other = site === 'east' ? 'west' : 'east'
    const host = templateConfig.sites[site].hosts[0]
    for (const locale of releasedSiteLocales(site, templateConfig))
      it(`${site} ${locale}`, () => {
        const brand = authBrandName(site, locale)
        expect(brandNames(site)).toContain(brand)
        for (const path of AUTH_PAGE_PATHS) {
          const head = authPageHead(path, locale, 'Test page', site)
          const text = JSON.stringify(head)
          expect(text, path).toContain(brand)
          for (const name of brandNames(other)) expect(text, `${path} ${name}`).not.toContain(name)
          const canonical = new URL(head.links[0]?.href ?? '')
          expect(canonical.host, path).toBe(host)
        }
      })
  }

  it('东方站英文认证页：Ganjiday、ganjiday.com 的无前缀地址', () => {
    expect(authBrandName('east', 'en')).toBe('Ganjiday')
    expect(authPageHead('/login', 'en', 'Test page', 'east')).toEqual({
      meta: [{ title: 'Test page | Ganjiday' }, { name: 'robots', content: 'noindex, nofollow' }],
      links: [{ rel: 'canonical', href: 'https://ganjiday.com/login' }],
    })
  })

  it('未登记的 Host（按西方站渲染）上东方站语言仍按语言取站名', () => {
    expect(authBrandName('west', 'zh-Hant')).toBe('干支日')
    expect(authBrandName('west', 'en')).toBe('Arcanumber')
  })
})
