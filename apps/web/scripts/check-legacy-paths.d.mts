export declare const LEGACY_EXPECTATIONS: readonly (readonly [
  'east' | 'west',
  string,
  readonly string[],
])[]
export declare function hops(baseUrl: string, host: string, path: string): Promise<string[]>
export declare function legacyPathProblems(baseUrl: string, port: string): Promise<string[]>
export declare const INTERNAL_PATHS: readonly string[]
export declare function internalPathProblems(baseUrl: string, port: string): Promise<string[]>
export declare const INTERNAL_REQUESTS: readonly (readonly [
  string,
  Readonly<Record<string, string | null>>,
  boolean,
])[]
export declare const MISSING_FILES: readonly string[]
export declare const ESCAPED_FILES: readonly (readonly [string, string])[]
export declare function missingFileProblems(baseUrl: string, port: string): Promise<string[]>
