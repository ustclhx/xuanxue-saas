import type { Page } from '@playwright/test'

/**
 * React 水合相关错误的识别（hydration.spec.ts 的 pageerror 与控制台监听共用同一个过滤）。
 *
 * 生产版错误码（react-dom 19.3 的 react-dom-client.production.js 中实际抛出的 418、419、422、423、424，
 * 另加 React 18 的 421、425，升级或降级时也不漏）：
 * - 418 服务端 HTML 与客户端不一致；419 服务端没能完成 Suspense 边界，改为客户端渲染；
 * - 421 Suspense 边界水合完成前收到更新；422 / 423 水合出错后改由最近的 Suspense 边界 / 整个根客户端渲染；
 * - 424 根在水合前收到更新，整个根改为客户端渲染；425 文字内容与服务端不一致。
 * 开发版对应的消息开头见 DEV_MESSAGES。这些短语只出现在水合错误里，按全文匹配（调用栈里的 hydrate 字样不会命中）。
 */
export const HYDRATION_ERROR_CODES = ['418', '419', '421', '422', '423', '424', '425'] as const

const DEV_MESSAGES = [
  'Hydration failed because',
  'There was an error while hydrating',
  'A tree hydrated but some attributes of the server rendered HTML',
  'Text content does not match server-rendered HTML',
  'This Suspense boundary received an update before it finished hydrating',
  'The server could not finish this Suspense boundary',
  'This root received an early update, before anything was able hydrate',
  'This will cause a hydration error',
  'react.dev/link/hydration-mismatch',
]

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const codes = HYDRATION_ERROR_CODES.join('|')
const HYDRATION_ERROR = new RegExp(
  [
    `Minified React error #(${codes})\\b`,
    `react\\.dev/errors/(${codes})\\b`,
    ...DEV_MESSAGES.map(escapeRegExp),
  ].join('|'),
  'i',
)

export function isHydrationError(text: string): boolean {
  return HYDRATION_ERROR.test(text)
}

/** 在页面上收集水合错误：未捕获异常（pageerror）与控制台 error 用同一个过滤 */
export function collectHydrationErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => {
    const text = `${error.message}\n${error.stack ?? ''}`
    if (isHydrationError(text)) errors.push(`pageerror: ${error.message.slice(0, 300)}`)
  })
  page.on('console', (message) => {
    if (message.type() === 'error' && isHydrationError(message.text()))
      errors.push(`console: ${message.text().slice(0, 300)}`)
  })
  return errors
}
