export const REQUIRED_RULES: Readonly<Record<string, string>>
export function parseCacheRules(text: string): Record<string, string>
export function findHeadersProblems(distDir: string, publicDir?: string): string[]
export const DIRECT_FILES: readonly string[]
export function matchesRule(rule: string, path: string): boolean
export const ALLOWED_RULES: readonly string[]
export function rulesOverlap(a: string, b: string): boolean
export function findRoutingProblems(
  rules: unknown,
  files?: readonly string[],
  allowed?: readonly string[],
): string[]
export function findConfigProblems(config: unknown, files?: readonly string[]): string[]
