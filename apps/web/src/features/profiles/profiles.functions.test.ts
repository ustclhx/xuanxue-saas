import { notFound } from '@xuanxue/db'
import { afterEach, describe, expect, it, vi } from 'vitest'

// 写入接口：写入提交后附带完整列表；读列表失败时仍按已保存返回（profiles 为 null），页面提示重新加载
const service = vi.hoisted(() => ({
  createProfile: vi.fn(),
  deleteProfile: vi.fn(),
  getProfile: vi.fn(),
  listProfiles: vi.fn(),
  setDefaultProfile: vi.fn(),
  updateProfile: vi.fn(),
  profileFailureFields: vi.fn(() => ({ action: 'list' })),
}))
vi.mock('./service.ts', () => service)
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const builder = {
      middleware: () => builder,
      inputValidator: () => builder,
      handler: (handler: unknown) => handler,
    }
    return builder
  },
}))
vi.mock('../../server/middleware.ts', () => ({
  withAccountUser: {},
  withWorkspace: {},
}))
vi.mock('../../server/runtime.ts', () => ({ getWebRuntime: () => ({ site: 'east' }) }))

const { createBirthProfile, deleteBirthProfile } = await import('./profiles.functions.ts')
type Handler = (input: { context: unknown; data: unknown }) => Promise<unknown>
const call = (fn: unknown, isPersonal = true) =>
  (fn as Handler)({
    context: { db: {}, workspace: { id: 'w', isPersonal }, user: { id: 'u' } },
    data: { slug: 's', id: '01890000-0000-7000-8000-000000000001', profile: {} },
  })

afterEach(() => vi.clearAllMocks())

describe('档案写入接口', () => {
  it('写入成功后附带写入之后的完整列表', async () => {
    service.createProfile.mockResolvedValue({ id: 'a' })
    service.listProfiles.mockResolvedValue([{ id: 'a' }, { id: 'b' }])
    expect(await call(createBirthProfile)).toEqual({
      ok: true,
      value: { id: 'a' },
      profiles: [{ id: 'a' }, { id: 'b' }],
    })
  })

  it('写入已提交、读列表失败：仍返回成功，profiles 为 null，不报保存失败', async () => {
    service.deleteProfile.mockResolvedValue(undefined)
    service.listProfiles.mockRejectedValue(new Error('connection reset'))
    expect(await call(deleteBirthProfile)).toEqual({ ok: true, value: undefined, profiles: null })
  })

  it('团队空间照旧按不存在返回，不读列表', async () => {
    service.createProfile.mockRejectedValue(notFound())
    expect(await call(createBirthProfile, false)).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(service.listProfiles).not.toHaveBeenCalled()
  })
})
