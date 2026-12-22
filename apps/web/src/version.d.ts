/** 构建时由 vite.config.ts 从 package.json 注入 */
declare const __APP_VERSION__: string
/** 构建日期（UTC，YYYY-MM-DD），由 vite.config.ts 注入；单元测试与 Node 脚本中未定义 */
declare const __BUILD_DATE__: string | undefined
/** 首页季节位与年度色带的年干支、立春日期与十二个月，由 vite.config.ts 用 `@xuanxue/bazi` 的 yearMonths 算出注入；单元测试与 Node 脚本中未定义 */
declare const __ANNUAL_MONTHS__:
  | {
      readonly year: number
      readonly pillar: {
        readonly stem: import('@xuanxue/bazi').Stem
        readonly branch: import('@xuanxue/bazi').Branch
      }
      readonly lichun: { readonly month: number; readonly day: number }
      readonly months: readonly {
        readonly stem: import('@xuanxue/bazi').Stem
        readonly branch: import('@xuanxue/bazi').Branch
        readonly gregorianMonth: number
      }[]
    }
  | undefined
/** 目标年份的年干支字形（「丁未」），由 vite.config.ts 用排盘引擎算出注入；单元测试与 Node 脚本中未定义 */
declare const __ANNUAL_YEAR_MARK__: { readonly year: number; readonly mark: string } | undefined
/** 服务端构建中内容正文已移出 Worker 包、经 ASSETS 按条读取（scripts/content-split.ts 只为 ssr 构建定义）；dev、客户端与单元测试中未定义 */
declare const __CONTENT_SPLIT__: boolean | undefined
