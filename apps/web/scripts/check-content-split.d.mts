export const CLIENT_FORBIDDEN_SOURCES: readonly RegExp[]
export function bodySnippet(
  entry: Readonly<Record<string, unknown>>,
  indexFields: readonly string[],
): string | null
export function forbiddenClientSources(
  maps: Iterable<readonly [string, { readonly sources?: readonly unknown[] }]>,
): { file: string; source: string }[]
export function missingSourcemaps(
  jsFiles: readonly string[],
  mapFiles: readonly string[],
  readCode: (file: string) => string,
): string[]
export function expectedDataFiles(): Promise<{
  expected: Map<string, string>
  entriesByCollection: Map<string, readonly Record<string, unknown>[]>
  indexFields: Readonly<Record<string, readonly string[]>>
}>
