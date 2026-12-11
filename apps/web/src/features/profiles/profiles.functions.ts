import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@xuanxue/db'
import { AppError } from '@xuanxue/shared'
import { log } from '@xuanxue/shared/log'
import { z } from 'zod'
import { withAccountUser, withWorkspace } from '../../server/middleware.ts'
import { getWebRuntime } from '../../server/runtime.ts'
import { type BirthProfile, type ProfileIssue, profileFieldsInput } from './schema.ts'
import {
  createProfile,
  deleteProfile,
  getProfile,
  listProfiles,
  type ProfileContext,
  profileFailureFields,
  setDefaultProfile,
  updateProfile,
} from './service.ts'

/**
 * 出生档案的 Server Functions（add-birth-profiles-daily-horoscope design D3）：
 * `withSession → withWorkspace`，且只在个人空间可用（团队空间的成员可见性本轮不做），
 * 团队空间与他人档案一律按不存在处理。日志只记录档案 id，见 service.ts。
 */

const slugInput = z.object({ slug: z.string().min(1).max(64) })
const idInput = slugInput.extend({ id: z.uuid() })

function personal(context: {
  db: ProfileContext['db']
  workspace: { id: string; isPersonal: boolean }
  user: { id: string }
}): ProfileContext {
  if (!context.workspace.isPersonal) throw notFound()
  return { db: context.db, workspaceId: context.workspace.id, userId: context.user.id }
}

/** 写操作的业务失败（校验、上限、「本人」重复、不存在）在页面上逐项提示 */
export type ProfileFailureCode =
  | 'INVALID_PROFILE'
  | 'PROFILE_LIMIT'
  | 'PROFILE_SELF_EXISTS'
  | 'NOT_FOUND'
export type ProfileOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: ProfileFailureCode; readonly issues: ProfileIssue[] }
/**
 * 写入成功时附带写入之后的完整列表，页面据此更新，不自行推算（另一标签页的改动也一并反映）。
 * 写入已提交、随后读列表失败时 `profiles` 为 null：页面按已保存处理，提示重新加载。
 */
export type ProfileWrite<T> =
  | { readonly ok: true; readonly value: T; readonly profiles: BirthProfile[] | null }
  | Extract<ProfileOutcome<T>, { ok: false }>

const FAILURE_CODES = new Set<string>([
  'INVALID_PROFILE',
  'PROFILE_LIMIT',
  'PROFILE_SELF_EXISTS',
  'NOT_FOUND',
])

/**
 * 抛出的 AppError 经 server function 序列化后只剩 message，页面无法按错误码与字段提示，
 * 因此写操作把业务错误换成返回值（与 deletion.functions.ts 相同）；其余错误照常抛出。
 * issues 只含字段名与错误码，不回显输入值。
 */
async function outcome<T>(run: () => Promise<T>): Promise<ProfileOutcome<T>> {
  try {
    return { ok: true, value: await run() }
  } catch (error) {
    if (!(error instanceof AppError) || !FAILURE_CODES.has(error.code)) throw error
    const issues = (error.details?.issues ?? []) as ProfileIssue[]
    return { ok: false, code: error.code as ProfileFailureCode, issues }
  }
}

/** 写入提交之后再读一次列表（同一请求内），结果不早于这次写入；团队空间照旧按不存在返回 */
async function written<T>(
  context: Parameters<typeof personal>[0],
  run: (ctx: ProfileContext) => Promise<T>,
): Promise<ProfileWrite<T>> {
  const result = await outcome(async () => {
    const ctx = personal(context)
    return { ctx, value: await run(ctx) }
  })
  if (!result.ok) return result
  const { ctx, value } = result.value
  const profiles = await listProfiles(ctx).catch((error: unknown) => {
    log.error('profiles.list_after_write_failed', profileFailureFields('list', error))
    return null
  })
  return { ok: true, value, profiles }
}

export const listBirthProfiles = createServerFn({ method: 'GET' })
  .middleware([withWorkspace])
  .inputValidator(slugInput)
  .handler(({ context }) => listProfiles(personal(context)))

/**
 * 公开工具页「从档案带入」的列表。用 POST：会话中间件只在 POST 时标出封禁（打开页面的读取照旧），
 * 旧页面上的按钮才能分别提示登录过期、封禁与换了账号。
 */
export const pickBirthProfiles = createServerFn({ method: 'POST' })
  .middleware([withAccountUser, withWorkspace])
  .inputValidator(slugInput.extend({ accountUserId: z.string().min(1) }))
  .handler(({ context }) => listProfiles(personal(context)))

export const getBirthProfile = createServerFn({ method: 'GET' })
  .middleware([withWorkspace])
  .inputValidator(idInput)
  .handler(({ context, data }) => getProfile(personal(context), data.id))

/** accountUserId：公开工具页「另存为档案」带上页面加载时的用户，换了账号时拒绝（withAccountUser） */
export const createBirthProfile = createServerFn({ method: 'POST' })
  .middleware([withAccountUser, withWorkspace])
  .inputValidator(
    slugInput.extend({
      accountUserId: z.string().min(1).optional(),
      profile: profileFieldsInput,
      makeDefault: z.boolean().optional(),
    }),
  )
  .handler(({ context, data }) =>
    written(context, (ctx) =>
      createProfile(ctx, getWebRuntime().site, data.profile, { makeDefault: data.makeDefault }),
    ),
  )

export const updateBirthProfile = createServerFn({ method: 'POST' })
  .middleware([withWorkspace])
  .inputValidator(
    idInput.extend({ profile: profileFieldsInput, makeDefault: z.boolean().optional() }),
  )
  .handler(({ context, data }) =>
    written(context, (ctx) =>
      updateProfile(ctx, getWebRuntime().site, data.id, data.profile, {
        makeDefault: data.makeDefault,
      }),
    ),
  )

export const deleteBirthProfile = createServerFn({ method: 'POST' })
  .middleware([withWorkspace])
  .inputValidator(idInput)
  .handler(({ context, data }) => written(context, (ctx) => deleteProfile(ctx, data.id)))

export const setDefaultBirthProfile = createServerFn({ method: 'POST' })
  .middleware([withWorkspace])
  .inputValidator(idInput)
  .handler(({ context, data }) => written(context, (ctx) => setDefaultProfile(ctx, data.id)))
