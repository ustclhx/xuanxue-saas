// 内容正文读取失败的错误码（server/internal-data.ts 抛出）。本文件只有常量与判断，不引用服务端模块：
// SSR 入口（server/render.ts）与 content-store 共用，不把读取实现带进其他包。

export const CONTENT_UNAVAILABLE = 'CONTENT_UNAVAILABLE'

/** 正文读取失败（503）：错误本身或其 cause 带 CONTENT_UNAVAILABLE 错误码 */
export function isContentUnavailable(error: unknown): boolean {
  for (let current = error, depth = 0; current && depth < 4; depth++) {
    if ((current as { code?: unknown }).code === CONTENT_UNAVAILABLE) return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}
