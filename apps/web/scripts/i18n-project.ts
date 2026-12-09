// Paraglide 的 inlang 项目、编译选项与文案缺失检查（openspec add-marketing-i18n-seo tasks.md 1.1、1.3）。
//
// 文案按功能拆分为 messages/<locale>/<feature>.json（docs/09-parallel-plan.md §3 第 5 条）。
// project.inlang/settings.json 由这里按模板配置的 i18n 与现有文案文件生成（已 gitignore），
// 语言列表只在 template.config.ts 中维护。
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type CompilerOptions, compile, paraglideVitePlugin } from '@inlang/paraglide-js'
import { EMAIL_LOCALES } from '@xuanxue/email/queue'
import type { Plugin } from 'vite'
import { localeUrlPatterns } from '../src/features/i18n/locale-url.ts'

export interface I18nConfig {
  readonly enabled?: boolean
  readonly locales: readonly string[]
  readonly defaultLocale: string
}

export interface MissingMessage {
  readonly locale: string
  readonly feature: string
  readonly key: string
}

const WEB_ROOT = fileURLToPath(new URL('..', import.meta.url))

/**
 * 后台单独一个 Paraglide 工程（admin-charts-console 决策 4）：语言固定中英文，与站点前台的语言列表、
 * 多语言开关无关；文案在 messages-admin/ 与启用插件的 messages-admin/，产物 src/paraglide-admin（已 gitignore）。
 * 语言由服务端解析（src/features/admin/admin-locale.ts），浏览器端按服务端交来的结果设置，运行时只用全局变量。
 */
export const ADMIN_I18N = {
  locales: ['en', 'zh'],
  defaultLocale: 'en',
} as const satisfies I18nConfig
const ADMIN_MESSAGES = 'messages-admin'
// settings.json 中的相对路径以 project.inlang 的上级目录为基准；文案格式插件从本地加载，构建不依赖 CDN
const MESSAGE_FORMAT_PLUGIN = './node_modules/@inlang/plugin-message-format/dist/index.js'

/** messages/ 下所有语言目录中出现过的功能文件名（不含 .json）；messagesDir 默认为 `<root>/messages` */
export function listFeatures(root = WEB_ROOT, messagesDir = join(root, 'messages')): string[] {
  if (!existsSync(messagesDir)) return []
  const features = new Set<string>()
  for (const locale of readdirSync(messagesDir, { withFileTypes: true })) {
    if (!locale.isDirectory()) continue
    for (const file of readdirSync(join(messagesDir, locale.name))) {
      if (file.endsWith('.json')) features.add(file.slice(0, -'.json'.length))
    }
  }
  return [...features].sort()
}

/** 单语言仍复用 Paraglide 文案调用，只编译所选默认语言。 */
export function activeLocales(i18n: I18nConfig): readonly string[] {
  return i18n.enabled === false ? [i18n.defaultLocale] : i18n.locales
}

/**
 * 全部文案文件的路径模式（相对 root）：核心 messages/ 加上启用插件的文案目录（scripts/plugins 按目标给出，绝对路径）。
 * 未启用插件的目录不在列表中，其消息键不进入 Paraglide 输出。
 */
export function messagePathPatterns(
  root = WEB_ROOT,
  messageDirs: readonly string[] = [],
  coreDir = 'messages',
): string[] {
  const patterns = listFeatures(root, join(root, coreDir)).map(
    (feature) => `./${coreDir}/{locale}/${feature}.json`,
  )
  for (const dir of messageDirs) {
    const base = relative(root, dir).split(sep).join('/')
    const prefix = base.startsWith('.') ? base : `./${base}`
    for (const feature of listFeatures(root, dir))
      patterns.push(`${prefix}/{locale}/${feature}.json`)
  }
  return patterns
}

/** 写入 `<root>/project.inlang/settings.json`；内容未变化时不写，避免触发 Paraglide 重新编译 */
export function writeInlangProject(
  i18n: I18nConfig,
  root = WEB_ROOT,
  messageDirs: readonly string[] = [],
): void {
  const { defaultLocale } = i18n
  const locales = activeLocales(i18n)
  const settings = {
    $schema: 'https://inlang.com/schema/project-settings',
    baseLocale: defaultLocale,
    locales: [...locales],
    modules: [MESSAGE_FORMAT_PLUGIN],
    'plugin.inlang.messageFormat': {
      pathPattern: messagePathPatterns(root, messageDirs),
    },
  }
  const projectDir = join(root, 'project.inlang')
  const path = join(projectDir, 'settings.json')
  const content = `${JSON.stringify(settings, null, 2)}\n`
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(path, content)
}

/** 写入 `<root>/admin.inlang/settings.json`（后台工程，语言固定）；内容未变化时不写 */
export function writeAdminInlangProject(root = WEB_ROOT, adminDirs: readonly string[] = []): void {
  const settings = {
    $schema: 'https://inlang.com/schema/project-settings',
    baseLocale: ADMIN_I18N.defaultLocale,
    locales: [...ADMIN_I18N.locales],
    modules: [MESSAGE_FORMAT_PLUGIN],
    'plugin.inlang.messageFormat': {
      pathPattern: messagePathPatterns(root, adminDirs, ADMIN_MESSAGES),
    },
  }
  const projectDir = join(root, 'admin.inlang')
  const path = join(projectDir, 'settings.json')
  const content = `${JSON.stringify(settings, null, 2)}\n`
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(path, content)
}

/**
 * 后台工程的编译选项：不进 URL。服务端按请求的存储取语言；浏览器端只用全局变量（后台布局按服务端解析结果设置），
 * 不用 Paraglide 的 cookie / preferredLanguage 策略：它们会在首次取语言时把浏览器推断写进 Cookie。
 */
export function adminParaglideOptions(
  root = WEB_ROOT,
  command: 'serve' | 'build' = 'build',
): CompilerOptions {
  return {
    project: join(root, 'admin.inlang'),
    outdir: join(root, 'src/paraglide-admin'),
    emitTsDeclarations: true,
    strategy: ['globalVariable', 'baseLocale'],
    // 结构说明见 i18nMessages：dev 与类型生成每种语言一个模块，构建时每条文案一个模块
    outputStructure: command === 'serve' ? 'locale-modules' : 'message-modules',
  }
}

/**
 * Paraglide 编译选项（design.md 决策 3）：公开页面按 URL 前缀确定语言（默认语言无前缀），
 * 其他配置语言 `/<小写语言 id>/...`（`zh-Hant` → `/zh-hant/`，openspec add-dual-site-foundation 决策 2）；
 * 应用区不进入 URL，按 Cookie 取语言、没有时用默认语言。
 * 两者都不含 preferredLanguage，首次访问不会按浏览器语言自动跳转。
 * 大小写不同的前缀与站点默认语言前缀由站点守卫（features/site/gate.ts）在进入 Paraglide 前 301。
 */
export function paraglideOptions(
  i18n: I18nConfig,
  appAreaPrefixes: readonly string[],
  root = WEB_ROOT,
): CompilerOptions {
  const enabled = i18n.enabled !== false
  return {
    project: join(root, 'project.inlang'),
    outdir: join(root, 'src/paraglide'),
    // tsconfig 未开启 allowJs，生成 .d.ts 供类型检查
    emitTsDeclarations: true,
    strategy: enabled ? ['url', 'baseLocale'] : ['baseLocale'],
    // 小写语言前缀、默认语言放最后作兜底（模板 locale-url.ts，含只差大小写的语言 id 校验）
    urlPatterns: localeUrlPatterns({
      locales: activeLocales(i18n),
      defaultLocale: i18n.defaultLocale,
    }),
    // 与路由器一致：去掉末尾的 `/`（否则 `/ko` 会被本地化为 `/ko/`，再被路由器 307 回来）
    trailingSlash: 'never',
    routeStrategies: (enabled ? [...appAreaPrefixes, '/_serverFn'] : []).map((prefix) => ({
      match: `${prefix}/:path(.*)?`,
      strategy: ['cookie', 'baseLocale'],
    })),
  }
}

function readKeys(path: string): Set<string> {
  if (!existsSync(path)) return new Set()
  const messages = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  return new Set(Object.keys(messages).filter((key) => key !== '$schema'))
}

/**
 * 以默认语言为准，列出其他语言缺失的文案。
 * 缺失的文案在运行时由 Paraglide 回退到默认语言（不会显示键名），这里只负责报告。
 */
export function findMissingMessages(
  { locales, defaultLocale }: I18nConfig,
  root = WEB_ROOT,
  messageDirs: readonly string[] = [],
  coreDir = 'messages',
): MissingMessage[] {
  const missing: MissingMessage[] = []
  for (const messagesDir of [join(root, coreDir), ...messageDirs]) {
    for (const feature of listFeatures(root, messagesDir)) {
      const base = readKeys(join(messagesDir, defaultLocale, `${feature}.json`))
      for (const locale of locales) {
        if (locale === defaultLocale) continue
        const keys = readKeys(join(messagesDir, locale, `${feature}.json`))
        for (const key of base) if (!keys.has(key)) missing.push({ locale, feature, key })
      }
    }
  }
  return missing
}

/**
 * 严格语言（项目扩展，openspec add-locales-eu-ja 决策 5；模板需求 TR-3）：`locales` 中的语言缺少文案时构建失败，
 * 不回退到默认语言；`isOutOfScope` 判为按设计回退的缺失（后台、组件预览、该语言没有的工具，
 * 见 src/features/i18n/message-scope.ts）仍只告警。只检查已配置（参与编译）的语言。
 */
export interface StrictMessages {
  readonly locales: readonly string[]
  /** 项目扩展：按设计回退到默认语言、不算缺翻译的缺失 */
  readonly isOutOfScope?: (missing: MissingMessage) => boolean
}

/** 缺失项中属于严格语言、且不在设计回退范围内的项 */
export function strictMissingMessages(
  missing: readonly MissingMessage[],
  strict: StrictMessages | undefined,
): MissingMessage[] {
  if (!strict) return []
  return missing.filter(
    (item) => strict.locales.includes(item.locale) && !strict.isOutOfScope?.(item),
  )
}

/** 严格语言缺失项的错误文本；没有时返回 null */
export function formatStrictMissing(missing: readonly MissingMessage[]): string | null {
  if (missing.length === 0) return null
  return [
    `[i18n] 严格语言缺少 ${missing.length} 条文案（不允许回退到默认语言）：`,
    ...missing.map(
      ({ locale, feature, key }) => `  - ${locale}: ${key} (messages/${locale}/${feature}.json)`,
    ),
  ].join('\n')
}

/** 缺失项的日志文本；没有缺失时返回 null */
export function formatMissingMessages(
  missing: readonly MissingMessage[],
  coreDir = 'messages',
): string | null {
  if (missing.length === 0) return null
  return [
    `[i18n] ${missing.length} 条文案缺少翻译，运行时回退到默认语言：`,
    ...missing.map(
      ({ locale, feature, key }) => `  - ${locale}: ${key} (${coreDir}/${locale}/${feature}.json)`,
    ),
  ].join('\n')
}

/**
 * dev 时后台文案目录的文件事件处理：新增或删除文案文件先重写后台工程的文案路径配置（settings.json），
 * 再编译；编译串行，前一次没完成时排队，避免两次编译同时写 src/paraglide-admin。返回本次排队的编译。
 */
export function adminMessagesWatcher(
  root: string,
  adminDirs: readonly string[],
  compileAdmin: () => Promise<unknown>,
  onError: (error: unknown) => void,
): (event: 'add' | 'change' | 'unlink', file: string) => Promise<void> {
  const dirs = [join(root, ADMIN_MESSAGES), ...adminDirs]
  let queue: Promise<void> = Promise.resolve()
  return (event, file) => {
    if (!file.endsWith('.json') || !dirs.some((dir) => file.startsWith(dir))) return queue
    queue = queue.then(async () => {
      try {
        if (event !== 'change') writeAdminInlangProject(root, adminDirs)
        await compileAdmin()
      } catch (error) {
        onError(error)
      }
    })
    return queue
  }
}

/**
 * Vite 插件：生成 inlang 项目后交给 Paraglide 编译；构建开始时在日志中列出缺失的文案。
 * `api.compile()` 供不经过 vite dev / build 的场景（typecheck 前生成 src/paraglide）使用。
 *
 * 生成目录的结构（站点与后台一致）：dev 与 `api.compile()` 每种语言一个模块，构建时每条文案一个模块（便于摇树）。
 * dev 按每条文案一个模块时，每个页面要多请求约 800 个文件，CI 上水合被拖过 e2e 的等待时间；
 * `api.compile()` 与 dev 同一结构，开发服务器运行时执行类型检查也不会把生成目录改回逐条模块。
 * 构建由 Paraglide 插件（站点）与本插件的 buildStart（后台）各自按逐条模块重新生成。
 */
export function i18nMessages({
  i18n,
  appAreaPrefixes,
  strict,
  messageDirs = [],
  adminMessageDirs: adminDirs = [],
  root = WEB_ROOT,
}: {
  readonly i18n: I18nConfig
  readonly appAreaPrefixes: readonly string[]
  /** 项目扩展：严格语言缺键时构建失败 */
  readonly strict?: StrictMessages
  /** 启用插件的文案目录（绝对路径） */
  readonly messageDirs?: readonly string[]
  /** 启用插件的后台文案目录（绝对路径） */
  readonly adminMessageDirs?: readonly string[]
  /** apps/web 目录；只有测试传入临时目录 */
  readonly root?: string
}): Plugin[] {
  const unsupported = activeLocales(i18n).filter(
    (locale) => !(EMAIL_LOCALES as readonly string[]).includes(locale),
  )
  if (unsupported.length) throw new Error(`[i18n] 邮件模板缺少语言：${unsupported.join(', ')}`)
  writeInlangProject(i18n, root, messageDirs)
  const options = paraglideOptions(i18n, appAreaPrefixes, root)
  const devOptions = { ...options, outputStructure: 'locale-modules' } as const
  writeAdminInlangProject(root, adminDirs)
  // Paraglide 的 Vite 插件在模块级共用增量编译状态，两个实例会互相覆盖；后台工程自行编译，dev 时监听文案目录重编
  let command: 'serve' | 'build' = 'serve'
  const compileAdmin = () => compile(adminParaglideOptions(root, command))
  let adminBuilt: Promise<unknown> | undefined
  let reported = false
  return [
    paraglideVitePlugin(options) as Plugin,
    {
      name: 'saas:i18n-messages',
      api: {
        compile: () =>
          Promise.all([compile(devOptions), compile(adminParaglideOptions(root, 'serve'))]),
      },
      // vite dev 的依赖扫描早于 Paraglide 插件在 buildStart 中的编译。冷启动（CI、新 worktree）时
      // src/paraglide 尚不存在，扫描因 @web/paraglide/... 等导入解析失败而跳过预打包，之后按请求
      // 逐个发现依赖并反复重载，启动可能逼近 e2e webServer 的超时。缺少生成目录时先编译一次。
      async config(_config, env) {
        command = env.command
        if (command !== 'serve') return
        if (!existsSync(join(options.outdir, 'runtime.js'))) await compile(devOptions)
        // 后台工程不经 Paraglide 插件，dev 启动时先编译一次
        await compileAdmin()
      },
      configureServer(server) {
        // 用 Vite 自己的文件监听（随服务器关闭），后台文案改动后重编
        const dirs = [join(root, ADMIN_MESSAGES), ...adminDirs]
        server.watcher.add(dirs)
        const onEvent = adminMessagesWatcher(root, adminDirs, compileAdmin, (error) =>
          server.config.logger.error(`[i18n:admin] ${String(error)}`),
        )
        for (const event of ['add', 'change', 'unlink'] as const)
          server.watcher.on(event, (file: string) => onEvent(event, file))
      },
      async buildStart() {
        // 构建按逐条模块生成后台文案；client 与 ssr 两个环境各触发一次 buildStart，只编译一次
        if (command === 'build') {
          adminBuilt ??= compileAdmin()
          await adminBuilt
        }
        // 缺失文案只报告一次
        if (reported) return
        reported = true
        const missing = findMissingMessages(
          { ...i18n, locales: activeLocales(i18n) },
          root,
          messageDirs,
        )
        const failures = formatStrictMissing(strictMissingMessages(missing, strict))
        if (failures) this.error(failures)
        const report = formatMissingMessages(missing)
        if (report) this.warn(report)
        // 后台工程固定中英文：中文缺失即报告
        const adminReport = formatMissingMessages(
          findMissingMessages(ADMIN_I18N, root, adminDirs, ADMIN_MESSAGES),
          ADMIN_MESSAGES,
        )
        if (adminReport) this.warn(adminReport)
      },
    },
  ]
}
