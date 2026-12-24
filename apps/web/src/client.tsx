import './security-client.ts'
import { StrictMode, startTransition } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { installReferrerPolicy } from './features/analytics/referrer-policy.ts'
import { siteLocale } from './features/i18n/site-locale.ts'
import { loadSplitMessages } from './features/i18n/split-messages.ts'
import { installChunkReload } from './features/routing/chunk-reload.ts'
import { getLocale, type Locale, overwriteGetLocale } from './paraglide/runtime.js'
import { templateConfig } from './server/template-config.ts'

// 发布后短时间内脚本分块可能 404：在加载任何动态分块之前装好「失败时刷新一次」
installChunkReload()

// 地址带令牌时来源只留域名：先于路由与统计脚本接管地址变化
installReferrerPolicy()

// 水合与之后的链接生成都不使用外站语言（features/i18n/site-locale.ts）；须在渲染前替换。
const resolveLocale = getLocale
overwriteGetLocale(
  () => siteLocale(resolveLocale(), new URL(window.location.href), templateConfig) as Locale,
)

// 先配置 Zod，再加载含业务 schema 的路由图；静态 import 会先执行依赖中的 schema 初始化。
// 新语言页面同时加载该语言的文案字典（features/i18n/split-messages.ts），水合前就绪；v1 语言不加载
// 启动分块由 Vite 的预加载包装加载：取不到时派发 vite:preloadError，是否刷新只在 installChunkReload 一处决定。
// 决定刷新时这次导入以 undefined 完成（页面正在重新加载），什么也不做；不刷新时原错误照常抛出。
// HTML 直接引用的入口脚本（本文件）本身取不到时，静态页由首帧后加载器的 onerror 按同一份额度刷新，见 scripts/marketing-html.mjs。
void Promise.all([import('@tanstack/react-start/client'), loadSplitMessages(getLocale())]).then(
  ([client]) => {
    if (!client) return
    const { StartClient } = client
    startTransition(() => {
      hydrateRoot(
        document,
        <StrictMode>
          <StartClient />
        </StrictMode>,
      )
    })
  },
)
