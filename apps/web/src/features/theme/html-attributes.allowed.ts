/** 页面脚本临时加在 <html> 上、随后自己去掉的标记（features/tools/unlock-return.ts、return-check.ts，workspace/viewer-store.ts）：不当成模板属性，否则重新渲染时会被加回来 */
const TRANSIENT = new Set([
  'data-restoring',
  'data-visitor-moved',
  'data-checking-return',
  'data-checking-account',
])

/** 服务端扩展与客户端 DOM 读取共用白名单，模板属性始终由根布局维护。 */
export function isAllowedHtmlAttribute(name: string, value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ((name !== 'data-preset' &&
      !TRANSIENT.has(name) &&
      /^data-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) ||
      name === 'title' ||
      (name === 'dir' && ['ltr', 'rtl', 'auto'].includes(value)) ||
      (name === 'translate' && ['yes', 'no'].includes(value)))
  )
}
