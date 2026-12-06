import { apiKey } from '@better-auth/api-key'
import type { SiteId, TemplateConfig } from '@xuanxue/config'
import type { Database } from '@xuanxue/db'
import * as schema from '@xuanxue/db/schema'
import type { KeyValueStore, RateLimiter } from '@xuanxue/platform'
import { newId } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError } from 'better-auth/api'
import {
  admin,
  emailOTP,
  lastLoginMethod,
  magicLink,
  organization,
  twoFactor,
} from 'better-auth/plugins'
import { accountSettings, userSettingsFields } from './account-settings.ts'
import { adminBootstrap } from './admin-bootstrap.ts'
import type { CleanupWorkspaceShareCards } from './ai-content-cleanup.ts'
import { type DeletionStep, deletionPlugin } from './deletion.ts'
import type { SendAuthEmail } from './email.ts'
import { emailVerificationOptions } from './email-verification.ts'
import { type AuthEnv, parseAuthEnv } from './env.ts'
import { freshSessionGuard } from './fresh-session.ts'
import { passwordHasher } from './password.ts'
import { personalWorkspaceHooks } from './personal-workspace.ts'
import { authProtection } from './protection.ts'
import { sessionStorageOptions } from './session.ts'
import { siteFields, siteScopedAdapter } from './site-adapter.ts'
import { type ResolveMaxSeats, teamWorkspaces } from './team-workspaces.ts'
import { verificationReservation } from './verification-reservation.ts'
import { workspaceLifecyclePlugin } from './workspace-lifecycle.ts'

// Better Auth 只支持从头解析 IP；入口包装会强制覆盖，客户端不能选择此值。
const CLIENT_IP_HEADER = 'x-xuanxue-auth-client-ip'

export interface CreateAuthDeps {
  readonly cache?: KeyValueStore | undefined
  readonly rateLimiter?: RateLimiter | undefined
  /** 可信运行时入口解析的本请求 IP。 */
  readonly clientIp?: string | null | undefined
  readonly beforeUserCreate?: (user: { readonly email: string }, headers?: Headers) => Promise<void>
  /**
   * 新账号的语言（实现方按本站校验）：`explicit` 是注册请求自带的语言，其余按发起注册的页面推断；
   * 返回 undefined 不写。建号提交后写一次（只写仍为空的语言），取不到或出错都不影响建号与登录；
   * 后台代建账号不调用。
   */
  readonly signupLocale?: (
    requestUrl: string | undefined,
    headers: Headers | undefined,
    explicit: string | undefined,
  ) => Promise<string | undefined>
  /** 注册提交后调用；headers 缺失表示非浏览器请求。实现方自行兜底，抛错只记日志不影响注册。 */
  readonly onUserSignedUp?: (user: { readonly id: string }, headers?: Headers) => Promise<void>
  readonly deletionSteps?: readonly DeletionStep[]
  readonly cleanupShareCards?: CleanupWorkspaceShareCards
  /** 模板配置（`template.config.ts`），决定启用哪些登录方式与插件 */
  readonly config: TemplateConfig
  /** 认证邮件的发送点；由调用方注入（后续接 EMAIL_QUEUE），测试中用假实现 */
  readonly sendEmail: SendAuthEmail
  readonly resolveMaxSeats?: ResolveMaxSeats
  /** 仅测试注入 Turnstile siteverify 超时（默认 TURNSTILE_SITEVERIFY_TIMEOUT_MS）；业务调用方不传 */
  readonly turnstileTimeoutMs?: number | undefined
  /** Runs after verification is persisted, or after an already-verified registration's personal workspace.
   * Errors propagate; the caller must provide an idempotent callback and a claim endpoint for retries.
   */
  readonly onEmailVerified?: (user: {
    readonly id: string
    readonly email: string
  }) => Promise<unknown>
  /**
   * 同一部署服务的其他 Host（多站点，可带端口）。非空时 baseURL 按请求 Host 取值：
   * OAuth 回调、邮件链接与可信来源都落在发起请求的站点；其他 Host 回退到 `APP_URL`。
   */
  readonly hosts?: readonly string[] | undefined
  /**
   * 账户站点（openspec split-site-accounts 决策 1、2）：只来自可信入口按请求 Host 解析的结果，
   * 不接受请求体、查询参数或 Cookie。user / account / verification 的读写都按站点隔离（site-adapter.ts），
   * 会话三层读取也按站点校验（session.ts、fresh-session.ts）。
   */
  readonly site: SiteId
}

/**
 * 按请求创建 Better Auth 实例（design.md 决策 1）：每个请求传入该请求的 env 与 `createDb()` 实例，
 * 不要缓存到模块作用域。
 *
 * 登录方式按 `config.auth` 开关（specs/user-auth「可配置的登录方式」）：
 * - 邮箱密码关闭时注册 / 登录 / 找回密码接口返回错误；
 * - `emailOTP`、`magicLink`、`twoFactor` 关闭时不注册对应插件，其接口不存在（404）；
 * - 未启用的 OAuth 提供方不注册，以它发起登录会返回错误。
 * 数据库 schema 始终包含全部插件的表与字段（packages/db/src/schema/auth.ts），开关只影响接口。
 */
export function createAuth(env: AuthEnv, db: Database, deps: CreateAuthDeps) {
  const { config, sendEmail } = deps
  const vars = parseAuthEnv(env, config)
  const workspaceHooks = personalWorkspaceHooks(db)
  const { site } = deps
  const bootstrapAdmin = adminBootstrap(db, vars.BOOTSTRAP_ADMIN_EMAILS, site)
  // 始终包装：没有不按站点隔离的认证实例（未知的 adapter 成员在这里直接报错）
  const adapter = siteScopedAdapter(drizzleAdapter(db, { provider: 'pg', schema }), site)
  const storage = sessionStorageOptions(deps.cache, site, config.auth.sessionDays)
  const auth = betterAuth({
    appName: config.app.name,
    baseURL: baseURLOption(vars.APP_URL, deps.hosts),
    basePath: '/api/auth',
    // 禁用独立 OTP 校验；空间绑定与角色校验只经应用管理入口，原生 HTTP 接口不能绕过。
    disabledPaths: [
      '/email-otp/check-verification-otp',
      '/api-key/create',
      '/api-key/update',
      '/api-key/delete',
      '/api-key/get',
      '/api-key/list',
    ],
    secret: vars.BETTER_AUTH_SECRET,
    database: adapter,
    // 会话三层：Cookie 缓存 → KV → 数据库（session.ts）
    ...storage,
    // 站点列需在 Better Auth schema 中声明，adapter 才能在 where 与 create 中使用它
    account: { additionalFields: siteFields(site) },
    verification: { ...storage.verification, additionalFields: siteFields(site) },
    advanced: {
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      // 主键统一为 UUIDv7（design.md 决策 2），列类型为 uuid
      database: { generateId: () => newId() },
    },
    // 注册即创建个人空间，新会话默认以个人空间为活跃空间（personal-workspace.ts）
    databaseHooks: {
      ...workspaceHooks,
      user: {
        create: {
          before: async (
            user: { email: string; locale?: string | null | undefined },
            context: { headers?: Headers | undefined; request?: Request | undefined } | null,
          ) => {
            await deps.beforeUserCreate?.(user, context?.request?.headers ?? context?.headers)
            // 注册请求自带的语言不直接入库：建号后与入口推断的语言一起按本站校验再写（见 after）
            if (deps.signupLocale && user.locale != null && !isAdminPath(context))
              return { data: { ...user, locale: null } }
          },
          after: async (user, context) => {
            await workspaceHooks.user.create.after(user)
            if (deps.signupLocale && !isAdminPath(context))
              await writeSignupLocale(db, user.id, context, deps.signupLocale)
            await bootstrapAdmin(user.id, 'user.create')
            // 后台代建账号带的是管理员的 Cookie，不能当作被创建用户的首触来源。
            if (deps.onUserSignedUp && !context?.path?.startsWith('/admin/')) {
              try {
                await deps.onUserSignedUp(
                  { id: user.id },
                  context?.request?.headers ?? context?.headers,
                )
              } catch (error) {
                log.warn('analytics.sign_up_failed', { error })
              }
            }
            // Better Auth defers create.after until registration commits. Keep the
            // injected callback outside the workspace hook's best-effort catch.
            if (user.emailVerified && deps.onEmailVerified) {
              const personal = await db.query.organization.findFirst({
                where: (o, { and, eq, isNull }) =>
                  and(eq(o.id, user.id), eq(o.isPersonal, true), isNull(o.deletedAt)),
              })
              if (personal) await deps.onEmailVerified({ id: user.id, email: user.email })
            }
          },
        },
        update: {
          // OTP 与 magic link 直接持久化验证标记，不经过 afterEmailVerification。
          after: async (user) => {
            if (user.emailVerified) await bootstrapAdmin(user.id, 'user.update')
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const workspace = await workspaceHooks.session.create.before(session)
            // 可信 auth.api 调用也不让传入 headers 决定会话 IP。
            return { data: { ...session, ...workspace?.data, ipAddress: deps.clientIp ?? null } }
          },
          after: async (session) => {
            await bootstrapAdmin(session.userId, 'session.create')
          },
        },
      },
    },
    user: {
      deleteUser: { enabled: false },
      // 用户设置中的语言与时区（tasks.md 5.2），取值由校验器限定
      // 站点字段 input: false，不进入 updateUser 等入参，客户端无法写入；
      // 对外只暴露设置字段的类型，避免 Better Auth 把站点推断进 body 类型
      additionalFields: {
        ...userSettingsFields(config),
        ...siteFields(site),
      } as ReturnType<typeof userSettingsFields>,
    },
    emailAndPassword: {
      enabled: config.auth.emailPassword,
      requireEmailVerification: config.auth.requireEmailVerification,
      password: passwordHasher,
      // 经找回密码重置后与修改密码一样吊销全部会话（specs/user-auth「普通页面的吊销延迟」）
      revokeSessionsOnPasswordReset: true,
      // 不提供 sendResetPassword 时找回密码接口返回错误；关闭邮箱密码时找回密码一并关闭
      ...(config.auth.emailPassword && {
        sendResetPassword: async ({ user, url }) => {
          await sendEmail({ type: 'reset-password', to: user.email, url })
        },
      }),
    },
    emailVerification: {
      ...emailVerificationOptions(config, sendEmail),
      // Installed Better Auth names the post-update hook afterEmailVerification.
      // Verification remains committed if this callback fails: retry via the
      // authenticated claim entry, since replaying a verified link skips this hook.
      afterEmailVerification: async (user) => {
        await bootstrapAdmin(user.id, 'email.verify')
        await deps.onEmailVerified?.({ id: user.id, email: user.email })
      },
    },
    socialProviders: socialProviders(config, vars),
    plugins: [
      // 认证入口防刷：RL_AUTH 限流 + Turnstile（protection.ts）
      authProtection({
        rateLimiter: deps.rateLimiter,
        clientIp: deps.clientIp,
        turnstileSecret: config.auth.turnstile ? (vars.TURNSTILE_SECRET_KEY ?? null) : null,
        turnstileTimeoutMs: deps.turnstileTimeoutMs,
      }),
      // 敏感接口按数据库实时校验会话与封禁（fresh-session.ts）
      freshSessionGuard(db, site),
      // 记住上次登录方式（只存方式名，不存邮箱），登录页据此标出「上次使用」并默认选中。
      // Cookie 按 Host 下发，两站各记各的；不开 storeInDatabase，不写 user 表
      lastLoginMethod({ maxAge: config.auth.sessionDays * 24 * 60 * 60 }),
      deletionPlugin(
        db,
        site,
        deps.cache,
        config.tenancy.multiTenant,
        deps.deletionSteps,
        deps.clientIp,
        deps.cleanupShareCards,
      ),
      verificationReservation(db, site),
      workspaceLifecyclePlugin(db, site, config.tenancy.maxWorkspacesPerUser, deps.clientIp),
      teamWorkspaces(db, config, site, sendEmail, deps.resolveMaxSeats, deps.clientIp),
      // 用户设置：资料校验、修改密码时吊销其他会话（account-settings.ts）
      accountSettings(db, config, site, deps.clientIp),
      organization({
        // 团队空间的创建准入由 multiTenant 决定；个人空间由服务端创建（tasks.md 4.1）
        allowUserToCreateOrganization: config.tenancy.multiTenant,
        // organization 只软删、从不物理删除（docs/03-data-model.md §7）
        disableOrganizationDeletion: true,
        organizationHooks: {
          beforeCreateOrganization: async () => {
            throw APIError.from('FORBIDDEN', {
              code: 'USE_WORKSPACE_CREATION',
              message: 'Use authenticated workspace creation',
            })
          },
          // Native server-only addMember cannot skip workspace admission.
          beforeAddMember: async () => {
            throw APIError.from('FORBIDDEN', {
              code: 'USE_WORKSPACE_INVITATION',
              message: 'Use the workspace invitation flow',
            })
          },
        },
        schema: {
          organization: {
            additionalFields: {
              isPersonal: { type: 'boolean', required: true, defaultValue: false, input: false },
              deletedAt: { type: 'date', required: false, input: false },
            },
          },
        },
        sendInvitationEmail: async ({ email, id, role, organization, inviter }) => {
          await sendEmail({
            type: 'invitation',
            to: email,
            invitationId: id,
            workspaceName: organization.name,
            inviterName: inviter.user.name,
            role,
          })
        },
      }),
      admin(),
      ...(config.auth.emailOtp
        ? [
            emailOTP({
              sendVerificationOTP: async ({ email, otp, type }) => {
                await sendEmail({ type: 'otp', to: email, otp, purpose: type })
              },
            }),
          ]
        : []),
      ...(config.auth.magicLink
        ? [
            magicLink({
              sendMagicLink: async ({ email, url }) => {
                await sendEmail({ type: 'magic-link', to: email, url })
              },
            }),
          ]
        : []),
      ...(config.auth.twoFactor ? [twoFactor({ issuer: config.app.name })] : []),
      // 公开 API 的密钥按用户归属，workspace 记在 metadata 中（docs/03-data-model.md §1）
      ...(config.features.publicApi
        ? [
            apiKey({
              references: 'user',
              enableMetadata: true,
              rateLimit: { enabled: false },
              keyExpiration: { minExpiresIn: 1 / 1440 },
            }),
          ]
        : []),
    ],
  })
  return {
    ...auth,
    /** 本实例服务的站点；requireFreshSession 等直接查库的入口据此校验会话（AuthContextSource） */
    site,
    handler: (request: Request) => {
      // 在 Better Auth 内置限流之前覆盖内部头；插件 onRequest 执行顺序太晚。
      const headers = new Headers(request.headers)
      headers.delete(CLIENT_IP_HEADER)
      if (deps.clientIp) headers.set(CLIENT_IP_HEADER, deps.clientIp)
      return auth.handler(new Request(request, { headers }))
    },
  }
}

export type Auth = ReturnType<typeof createAuth>

/**
 * 多站点各自登录（openspec add-dual-site-foundation 决策 4）：Better Auth 的动态 baseURL
 * 只接受 allowedHosts 中的 Host，并把这些 Host 一并加入 trustedOrigins。
 * 协议固定为 APP_URL 的协议，Cookie 的 `__Secure-` 前缀与单站点时一致，也不额外信任 http 来源。
 */
export function baseURLOption(appUrl: string, hosts: readonly string[] | undefined) {
  if (!hosts?.length) return appUrl
  const url = new URL(appUrl)
  return {
    allowedHosts: [...new Set([url.host, ...hosts])],
    fallback: appUrl,
    protocol: url.protocol === 'http:' ? ('http' as const) : ('https' as const),
  }
}

function socialProviders(config: TemplateConfig, vars: ReturnType<typeof parseAuthEnv>) {
  const providers: {
    google?: { clientId: string; clientSecret: string }
    github?: { clientId: string; clientSecret: string }
  } = {}
  for (const provider of config.auth.oauth) {
    if (provider === 'google' && vars.GOOGLE_CLIENT_ID && vars.GOOGLE_CLIENT_SECRET) {
      providers.google = {
        clientId: vars.GOOGLE_CLIENT_ID,
        clientSecret: vars.GOOGLE_CLIENT_SECRET,
      }
    }
    if (provider === 'github' && vars.GITHUB_CLIENT_ID && vars.GITHUB_CLIENT_SECRET) {
      providers.github = {
        clientId: vars.GITHUB_CLIENT_ID,
        clientSecret: vars.GITHUB_CLIENT_SECRET,
      }
    }
  }
  return providers
}

type HookContext = {
  readonly path?: string | undefined
  readonly body?: unknown
  readonly headers?: Headers | undefined
  readonly request?: Request | undefined
} | null

/** 后台代建账号带的是管理员的页面与 Cookie，不能当作被创建用户的入口与首触来源 */
function isAdminPath(context: HookContext | undefined): boolean {
  return context?.path?.startsWith('/admin/') ?? false
}

/**
 * 建号提交后写入入口语言。与建号、登录解耦：解析或写入出错只记日志，账号照常建好、会话照常下发；
 * 只写仍为空的语言，不覆盖其他请求已写入的值。
 */
async function writeSignupLocale(
  db: Database,
  userId: string,
  context: HookContext | undefined,
  resolve: NonNullable<CreateAuthDeps['signupLocale']>,
): Promise<void> {
  try {
    const body = context?.body as { locale?: unknown } | undefined
    const explicit = typeof body?.locale === 'string' ? body.locale : undefined
    const locale = await resolve(
      context?.request?.url,
      context?.request?.headers ?? context?.headers,
      explicit,
    )
    if (!locale) return
    await db.$client`update "user" set locale=${locale}, updated_at=now() where id=${userId} and locale is null`
  } catch (error) {
    log.warn('auth.signup_locale_failed', { error })
  }
}
