import { Link } from '@tanstack/react-router'
import { brandName, type SiteId, siteBrandName } from '@xuanxue/config'
import {
  Alert,
  AlertDescription,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  cn,
  Separator,
  touchHitYClass,
} from '@xuanxue/ui'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { getLocale } from '../../paraglide/runtime.js'
import { templateConfig } from '../../server/template-config.ts'
import { LanguageMenu } from '../i18n/language-controls.tsx'
import { useSiteId } from '../site/context.tsx'
import { siteServesLocale } from '../site/site.ts'
import { ThemeToggle } from '../theme/theme-toggle.tsx'
import { useKeepFormVisible } from './keep-form-visible.ts'

/** 认证页面的公共外框：应用名 + 居中卡片（标题 / 说明 / 内容 / 页脚链接） */
export function AuthLayout({
  title,
  description,
  footer,
  children,
}: {
  title: ReactNode
  description?: ReactNode
  footer?: ReactNode
  children: ReactNode
}) {
  const [hydrated, setHydrated] = useState(false)
  useEffect(() => setHydrated(true), [])
  const page = useRef<HTMLElement>(null)
  useKeepFormVisible(page)
  const brand = authBrandName(useSiteId(), getLocale())
  return (
    <main
      ref={page}
      className="relative flex min-h-svh flex-col items-center justify-center gap-6 bg-background px-4 py-8 [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center [&_button]:min-h-11 [&_button]:min-w-11 [&_input]:min-h-11 [&_input]:bg-background"
    >
      {/* 语言菜单与页头一致放在右上角；认证页没有公共页头，只保留这一个入口 */}
      <div className="absolute top-3 right-4">
        <LanguageMenu />
      </div>
      {/* 本站品牌名，作为回到首页的出口；不是标题，页面只保留卡片内一个 h1 */}
      <Link
        to="/"
        className="rounded-sm font-semibold text-foreground text-title tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {brand}
      </Link>
      {/* 方向 C：卡片是页面底上的 surface 对象，不画边框与阴影；输入框以页面底色填充 */}
      <Card className="w-full max-w-sm border-0 shadow-none">
        <CardHeader className="text-center">
          <CardTitle className="text-display tracking-tight">
            <h1>{title}</h1>
          </CardTitle>
          {description ? <CardDescription>{description}</CardDescription> : null}
        </CardHeader>
        <CardContent>
          {/* SSR controls stay disabled until event handlers are attached. */}
          <fieldset disabled={!hydrated} className="grid min-w-0 gap-4">
            {children}
          </fieldset>
        </CardContent>
        {footer ? (
          <CardFooter className="flex-wrap justify-center border-t pt-6 text-center text-muted-foreground text-body">
            {footer}
          </CardFooter>
        ) : null}
      </Card>
      {/* 控件随卡片排版，窄屏和较矮视口下都不会遮挡页脚链接。 */}
      <footer className="flex w-full max-w-sm flex-wrap items-center justify-end gap-3">
        <ThemeToggle />
      </footer>
    </main>
  )
}

/**
 * 认证页的品牌名：语言属于当前站点时取本站品牌（同一语言在两站各有认证页：东方站英文为 Ganjiday）；
 * 未登记的 Host（按西方站渲染、可浏览全部语言）上语言不属于西方站时按语言取站名。
 */
export function authBrandName(site: SiteId, locale: string): string {
  return siteServesLocale(site, locale, templateConfig)
    ? siteBrandName(templateConfig, site, locale)
    : brandName(templateConfig, locale)
}

/** 带文字的横向分隔线（如 OAuth 按钮与邮箱表单之间） */
export function AuthDivider({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-muted-foreground text-caption">
      <Separator className="flex-1" />
      <span className="shrink-0">{children}</span>
      <Separator className="flex-1" />
    </div>
  )
}

/** 页脚等处的文字链接统一样式 */
// 触屏上点击区域纵向扩到 44、横向不扩（设计师 2026-12-02，add-ui-touch-targets 5.8）；定位只在触屏上加，鼠标设备不变
export const authLinkClassName = cn(
  'font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline pointer-coarse:relative',
  touchHitYClass,
)

/** 表单级错误提示（接口错误按错误码给出的文案） */
export function FormAlert({ message }: { message: string | null }) {
  if (!message) return null
  return (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  )
}

/** 成功 / 状态提示 */
export function StatusAlert({ children }: { children: ReactNode }) {
  return (
    <Alert variant="success">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}
