export declare const LEGACY_EXPECTATIONS: readonly (readonly [
  'east' | 'west',
  string,
  readonly string[],
])[]
export declare function hops(baseUrl: string, host: string, path: string): Promise<string[]>
export declare function legacyPathProblems(baseUrl: string, port: string): Promise<string[]>
