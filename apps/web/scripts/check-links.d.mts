import type { LinkGraphResult, LinkingConfig } from './check-links-graph.mjs'

export interface LinkResponse {
  status: number
  header(name: string): string | null
  text(): Promise<string>
  cancel(): Promise<void>
  setCookies(): string[]
}
export function fetchRequest(url: string, headers?: Record<string, string>): Promise<LinkResponse>
export function startPreview(): Promise<{ baseUrl: string; stop: () => void }>
export function hostRequest(
  baseUrl: string,
  hosts: ReadonlySet<string>,
): (url: string, headers?: Record<string, string>) => Promise<LinkResponse>
export function checkLinks(input: {
  baseUrl: string
  templateConfig: {
    app?: { url?: string }
    i18n?: { enabled?: boolean; locales?: readonly string[]; defaultLocale: string }
    seo?: { linking?: unknown }
  }
  mode?: string | undefined
  localize?: ((locale: string) => string) | undefined
  /** Paraglide 的 Cookie 名；传入 `localize` 时不加载运行时，需要一并传入 */
  cookieName?: string | undefined
  /** 除语言首页外抽样做 Accept-Language 对比的可索引页数，默认 3 */
  acceptLanguageSamples?: number | undefined
}): Promise<{ result: LinkGraphResult; mode: string; config: LinkingConfig }>

/** 项目扩展：去掉未发布语言（features/i18n/rollout.ts）后的配置，链接图只按已发布语言取种子 */
export function withoutPendingLocales<T>(config: T): T
export function projectEnforcedFailures(
  result: Pick<LinkGraphResult, 'failures'>,
): LinkGraphResult['failures']
