export const REQUIRED_RULES: Readonly<Record<string, string>>
export function parseCacheRules(text: string): Record<string, string>
export function findHeadersProblems(distDir: string, publicDir?: string): string[]
export const DIRECT_FILES: readonly string[]
export function matchesRule(rule: string, path: string): boolean
export function findRoutingProblems(rules: unknown, files?: readonly string[]): string[]
