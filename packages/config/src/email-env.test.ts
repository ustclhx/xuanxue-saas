import { describe, expect, it } from 'vitest'
import { emailTransportConfig, withEmailEnv } from './email-env.ts'
import { EnvValidationError, envSchema, loadEnv } from './env.ts'

const schema = withEmailEnv(envSchema)
const HYPERDRIVE = { connectionString: 'postgres://app:app@localhost:5432/app' }

describe('withEmailEnv', () => {
  it('默认使用 log 通道，不要求 Resend 变量', () => {
    const env = loadEnv({ HYPERDRIVE }, schema)
    expect(env.EMAIL_TRANSPORT).toBe('log')
    expect(env.HYPERDRIVE).toBe(HYPERDRIVE)
    expect(emailTransportConfig(env)).toEqual({ transport: 'log' })
  })

  it('resend 通道要求两站 key，错误只含变量名', () => {
    let error: unknown
    try {
      loadEnv({ HYPERDRIVE, EMAIL_TRANSPORT: 'resend', RESEND_API_KEY_EAST: 're_east' }, schema)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(EnvValidationError)
    expect((error as EnvValidationError).missing).toEqual(['RESEND_API_KEY_WEST'])
    expect((error as Error).message).not.toContain('re_')
  })

  it('resend 通道变量齐全时返回发送配置', () => {
    const env = loadEnv(
      {
        HYPERDRIVE,
        EMAIL_TRANSPORT: 'resend',
        RESEND_API_KEY_EAST: 're_east_key',
        RESEND_API_KEY_WEST: 're_west_key',
      },
      schema,
    )
    expect(emailTransportConfig(env)).toEqual({
      transport: 'resend',
      apiKeys: { east: 're_east_key', west: 're_west_key' },
    })
  })

  it('cloudflare 通道要求 EMAIL 绑定，不要求两站 Resend key', () => {
    let error: unknown
    try {
      loadEnv({ HYPERDRIVE, EMAIL_TRANSPORT: 'cloudflare' }, schema)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(EnvValidationError)
    expect((error as EnvValidationError).missing).toEqual(['EMAIL'])
  })

  it('cloudflare 通道有绑定时返回发送配置，绑定不进配置（发件人按站点决定）', () => {
    const EMAIL = { send: async () => ({ messageId: 'm' }) }
    const env = loadEnv({ HYPERDRIVE, EMAIL, EMAIL_TRANSPORT: 'cloudflare' }, schema)
    expect(env.EMAIL).toBe(EMAIL)
    expect(emailTransportConfig(env)).toEqual({ transport: 'cloudflare' })
  })

  it('EMAIL 不是发信绑定时视为非法取值', () => {
    expect(() =>
      loadEnv({ HYPERDRIVE, EMAIL: 'x', EMAIL_TRANSPORT: 'cloudflare' }, schema),
    ).toThrow('Invalid environment: invalid EMAIL')
  })

  it('log 通道忽略项目已有的同名普通变量 EMAIL', () => {
    expect(
      emailTransportConfig(loadEnv({ HYPERDRIVE, EMAIL: 'existing-project-var' }, schema)),
    ).toEqual({ transport: 'log' })
  })

  it('resend 通道忽略项目已有的同名普通变量 EMAIL', () => {
    const env = loadEnv(
      {
        HYPERDRIVE,
        EMAIL: 'existing-project-var',
        EMAIL_TRANSPORT: 'resend',
        RESEND_API_KEY_EAST: 're_test_east',
        RESEND_API_KEY_WEST: 're_test_west',
      },
      schema,
    )
    expect(emailTransportConfig(env)).toMatchObject({ transport: 'resend' })
  })

  it('未知通道视为非法取值', () => {
    expect(() => loadEnv({ HYPERDRIVE, EMAIL_TRANSPORT: 'smtp' }, schema)).toThrow(
      'Invalid environment: invalid EMAIL_TRANSPORT',
    )
  })
})
