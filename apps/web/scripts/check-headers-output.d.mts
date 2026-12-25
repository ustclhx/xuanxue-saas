export const REQUIRED_RULES: Readonly<Record<string, string>>
export function parseCacheRules(text: string): Record<string, string>
export function findHeadersProblems(distDir: string, publicDir?: string): string[]
