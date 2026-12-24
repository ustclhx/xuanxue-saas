import './security-client.ts'
import { StrictMode, startTransition } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { installReferrerPolicy } from './features/analytics/referrer-policy.ts'
import { siteLocale } from './features/i18n/site-locale.ts'
import { loadSplitMessages } from './features/i18n/split-messages.ts'
import { installChunkReload } from './features/routing/chunk-reload.ts'
import { getLocale, type Locale, overwriteGetLocale } from './paraglide/runtime.js'
import { templateConfig } from './server/template-config.ts'

// 脚本分块可能取不到（发布后短时 404）：在加载任何动态分块之前接上恢复（features/routing/chunk-reload.ts）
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
// 启动分块由 Vite 的预加载包装加载：取不到时派发 vite:preloadError，由 installChunkReload 处理。
// 已经在刷新时这次导入以 undefined 完成（页面正在重新加载），什么也不做；否则原错误照常抛出，页面不水合、等恢复脚本取齐后刷新。
// 本文件或它的静态依赖取不到时这里不会运行，由 <head> 内联脚本处理（features/routing/asset-recovery.ts）。
// 刚因缺分块刷新过的页面，先等坏缓存换好（最多 2 秒）再加载，否则又会用到缓存里的 404
void Promise.resolve(window.__assetRecovery?.ready)
  .then(() => Promise.all([import('@tanstack/react-start/client'), loadSplitMessages(getLocale())]))
  .then(([client]) => {
    if (!client) return
    const { StartClient } = client
    if (window.__assetRecovery) window.__assetRecovery.started = true
    startTransition(() => {
      hydrateRoot(
        document,
        <StrictMode>
          <StartClient />
        </StrictMode>,
      )
    })
  })
