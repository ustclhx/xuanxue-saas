export const CLIENT_FORBIDDEN_SOURCES: readonly RegExp[]
export function bodySnippet(
  entry: Readonly<Record<string, unknown>>,
  indexFields: readonly string[],
): string | null
export function forbiddenClientSources(
  maps: Iterable<readonly [string, { readonly sources?: readonly unknown[] }]>,
): { file: string; source: string }[]
