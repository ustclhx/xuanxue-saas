import { createRootRoute, Outlet, useRouterState } from '@tanstack/react-router'
import { type SiteId, siteBrandName } from '@xuanxue/config'
import { themeInitScript } from '@xuanxue/ui/project'
import { getAnnouncement } from '../features/admin/settings-announcement.functions.ts'
import { ProductAnalytics } from '../features/analytics/analytics.tsx'
import { analyticsHeadScripts } from '../features/analytics/head.ts'
import { documentSawSharePage, pvuvPagePath } from '../features/analytics/page-path.isomorphic.ts'
import { referrerPolicyHeadScript } from '../features/analytics/referrer-policy.ts'
import { AnnouncementBanner } from '../features/app-shell/announcement-banner.tsx'
import { ImpersonationBanner } from '../features/app-shell/impersonation-banner.tsx'
import { RootError, RootNotFound } from '../features/app-shell/root-fallbacks.project.tsx'
import { getDocumentLang } from '../features/i18n/document-lang.isomorphic.ts'
import { LocalePromptLoader } from '../features/i18n/locale-prompt-loader.tsx'
import { getBlogLocales } from '../features/marketing/content.functions.ts'
import { serverOnlyHeadScriptTag } from '../features/routing/server-head-script.ts'
import { privateMeta, titleWithSite } from '../features/seo/metadata.ts'
import { getAnalyticsSites, getSeoOrigin } from '../features/seo/origin.functions.ts'
import { SiteContext } from '../features/site/context.tsx'
import { getCurrentSite } from '../features/site/site.functions.ts'
import { siteServesLocale } from '../features/site/site.ts'
import { siteFontHeadScripts, siteIconLinks, siteThemeScript } from '../features/site/theme.ts'
import { getHtmlAttributes } from '../features/theme/html-attributes.isomorphic.ts'
import { RootDocument } from '../features/theme/root-document.tsx'
import { SiteSettings } from '../features/theme/site-settings.tsx'
import { m } from '../paraglide/messages.js'
import { getLocale } from '../paraglide/runtime.js'
import { templateConfig } from '../server/template-config.ts'
import appCss from '../styles/app.css?url'

export const Route = createRootRoute({
  beforeLoad: ({ location }) => ({
    htmlAttributes: getHtmlAttributes(location.pathname),
    documentLang: getDocumentLang(location.pathname),
  }),
  loader: async () => {
    // 公开页不为可选数据等冷库：公告读库有 500 ms 截止（server/optional-read.ts），超时按「暂未读到」返回，
    // 横幅水合后补读；站点地址、站点识别、博客语言与统计配置不访问数据库。
    // 根加载数据会进入公开页的 HTML（分享页带共享缓存头），这里不放任何会话相关的内容：
    // 模拟登录横幅在水合后自行读取（impersonation-banner.tsx）。
    const [announcement, appUrl, site, blogLocales, { plausible, pvuv }] = await Promise.all([
      getAnnouncement(),
      getSeoOrigin(),
      getCurrentSite(),
      getBlogLocales(),
      getAnalyticsSites(),
    ])
    // 未配置 pvuv 时不加 pvuv 键，水合数据与未引入 pvuv 时相同
    return {
      announcement,
      appUrl,
      site,
      blogLocales,
      plausible,
      ...(pvuv ? { pvuv } : {}),
    }
  },
  staleTime: Infinity,
  head: ({ matches, loaderData }) => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      {
        title: matches.some((match) => match.status === 'notFound' || match._notFound)
          ? titleWithSite(m.common_not_found_title(), getLocale(), loaderData?.site.id ?? 'west')
          : rootBrand(loaderData?.site.id ?? 'west'),
      },
      ...privateMeta(matches.at(-1)?.pathname ?? '/'),
    ],
    // 全局样式（Tailwind + @xuanxue/ui 主题），SSR 输出的 <head> 中直接引用，避免首屏无样式闪烁
    links: [{ rel: 'stylesheet', href: appCss }, ...siteIconLinks(loaderData?.site.id ?? 'west')],
    // 首屏前按偏好（未设置时跟随系统）给 <html> 设置 dark 类：<head> 内同步执行，避免刷新时先浅后深的闪烁；
    // 西方站首次到访默认浅色：siteThemeScript 先写入默认选择，再由模板脚本按它设置类名（features/site/theme.ts）
    // 站点字体（docs/design/visual-system.md「字体」）：自托管，只加载本站本语言的一套，由脚本非阻塞插入
    scripts: [
      { children: siteThemeScript() },
      { children: themeInitScript() },
      // 只在服务端输出：脚本、样式表取不到时的恢复（features/routing/asset-recovery.ts），
      // 以及页头与设置行的 <details> 菜单点外部与 Esc 关闭（features/site/header-menu-script.ts），水合前同样生效
      { children: serverOnlyHeadScriptTag() },
      { children: referrerPolicyHeadScript() },
      // 没有站点字体的语言不输出条目（空脚本会与客户端的页头菜单空脚本被路由去重，水合错位）
      ...siteFontHeadScripts(loaderData?.site.id ?? 'west', getLocale()),
      // 语言切换提示只在客户端按浏览器语言出现（features/i18n/locale-prompt.tsx），不在首帧脚本与 SSR HTML 中
      ...analyticsHeadScripts(
        matches.at(-1)?.pathname ?? '/',
        loaderData?.site ?? { id: 'west', known: false },
        templateConfig,
        loaderData?.plausible,
        loaderData && 'pvuv' in loaderData ? loaderData.pvuv : null,
        pvuvPagePath(matches.at(-1)?.pathname ?? '/'),
        documentSawSharePage(matches.at(-1)?.pathname ?? '/'),
      ),
    ],
  }),
  component: RootComponent,
  // 404 与错误界面由项目自有的 root-fallbacks.project.tsx 提供，template-sync 更新本文件时不替换项目组件
  notFoundComponent: RootNotFound,
  errorComponent: RootErrorComponent,
})

function rootBrand(site: SiteId): string {
  const config = templateConfig.sites[site]
  const locale = getLocale()
  // 无语言入口页也使用本站品牌，不能由跨站语言偏好决定站点名。
  return siteBrandName(
    templateConfig,
    site,
    // 另一站点的同语言（东方站 en）只在本站已发布时算本站语言（site.ts siteServesLocale）
    siteServesLocale(site, locale, templateConfig) ? locale : config.locales[0],
  )
}

/**
 * 根路由自身出错时（beforeLoad / loader / 渲染）会替换整个 RootComponent，这里补上 HTML 外壳，
 * 仍显示带站点导航的错误界面而不是框架默认错误页（public-site-availability）。
 * 站点取自首屏已计算的 <html data-site>（RootComponent 的 loader 已失败，拿不到站点数据）。
 */
function RootErrorComponent() {
  const context = useRouterState({
    select: (state) =>
      state.matches[0]?.context as
        | { htmlAttributes?: Record<string, string>; documentLang?: string }
        | undefined,
  })
  const htmlAttributes = context?.htmlAttributes
  const site: SiteId = htmlAttributes?.['data-site'] === 'east' ? 'east' : 'west'
  return (
    <SiteContext value={site}>
      <RootDocument
        floatingControls={false}
        htmlAttributes={htmlAttributes ?? {}}
        lang={context?.documentLang}
      >
        <RootError />
      </RootDocument>
    </SiteContext>
  )
}

function RootComponent() {
  const loaderData = Route.useLoaderData()
  const { announcement, site } = loaderData
  const { htmlAttributes, documentLang } = Route.useRouteContext()
  // 后台侧栏、认证页脚与工作台侧边栏布局自带控件，路由也可用 staticData.floatingControls = false 声明不需要，
  // 避免浮动控件遮挡正文。
  const inlineControlsRoute = useRouterState({
    select: (state) =>
      state.matches.some(
        (match) =>
          match.routeId.startsWith('/(auth)/') ||
          match.staticData.floatingControls === false ||
          // 只在工作台壳实际渲染时；空间不存在或出错时显示浮动控件
          (templateConfig.ui.appLayout === 'sidebar' &&
            match.routeId === '/app/$slug' &&
            match.status !== 'notFound' &&
            match.status !== 'error'),
      ),
  })
  const adminPage = useRouterState({
    select: (state) => /^\/admin(\/|$)/.test(state.location.pathname),
  })
  const hasInlineControls = inlineControlsRoute || adminPage
  return (
    // data-site 由 features/theme/html-attributes.ts 写到 <html>（brand.css 按它切换两站 token）。
    // SiteContext 包在 RootDocument 外：模板在 RootDocument 内渲染浮动 ThemeToggle（与 children 平级），
    // 它按站点决定是否显示，包在 children 内时会读到默认的 west 而在东方站消失。Provider 不输出 DOM。
    <SiteContext value={site.id}>
      <RootDocument floatingControls={false} htmlAttributes={htmlAttributes} lang={documentLang}>
        <ProductAnalytics pvuvConfigured={'pvuv' in loaderData} />
        <ImpersonationBanner />
        <AnnouncementBanner initial={announcement} poll={!adminPage} />
        {templateConfig.i18n.enabled && !hasInlineControls && <LocalePromptLoader />}
        <Outlet />
        {/* 主题切换不再浮动（refresh-visual-system-warm D4）：RootDocument 的浮动控件始终关闭。
            没有站点页脚的页面（含 topbar 工作台）把设置行放在页面末尾，手机端底部留 80px 给右下悬浮按钮；
            有页脚时由页脚渲染，这里隐藏 */}
        {!hasInlineControls && (
          <SiteSettings className="border-t px-4 pt-4 pb-20 md:pb-4 print:hidden [body:has([data-site-footer])_&]:hidden" />
        )}
      </RootDocument>
    </SiteContext>
  )
}
