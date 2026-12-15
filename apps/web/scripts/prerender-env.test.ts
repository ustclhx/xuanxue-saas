import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseAuthEnv } from '@xuanxue/auth'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { unstable_getVarsForDev } from 'wrangler'
import { templateConfig } from '../src/server/template-config.ts'
import {
  fallbackDevVars,
  mergeDevVars,
  prerenderEnvFallback,
  prerenderToken,
} from './prerender-env.ts'

const roots: string[] = []
function root(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'prerender-env-'))
  roots.push(dir)
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
  return dir
}

/** 按 preview 的读法（Wrangler 读 dist/server/.dev.vars）解析生成的变量 */
function asPreview(source: string | null): Record<string, string> {
  const dir = root({ '.dev.vars': source ?? '' })
  const loaded = unstable_getVarsForDev(join(dir, 'wrangler.json'), undefined, {}, undefined, true)
  return Object.fromEntries(
    Object.entries(loaded).map(([key, binding]) => [
      key,
      String((binding as { value: unknown }).value),
    ]),
  )
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('fallbackDevVars', () => {
  const example =
    'APP_URL=http://localhost:3000\nBETTER_AUTH_SECRET=\nSITE_TOKEN=\nGOOGLE_CLIENT_SECRET=fake\n'

  it('没有示例文件时返回 null', () => {
    expect(fallbackDevVars(root({}))).toBeNull()
  })

  it('补全预渲染需要的空认证值和密钥，保留其他示例值', () => {
    vi.stubEnv('APP_URL', '')
    const generatedExample =
      `${example}GOOGLE_CLIENT_ID=\nGITHUB_CLIENT_ID=\nTURNSTILE_SITE_KEY=\nTURNSTILE_SECRET_KEY=\n` +
      'EMAIL_FROM=\n'
    const vars = asPreview(fallbackDevVars(root({ '.dev.vars.example': generatedExample })))
    expect(vars.BETTER_AUTH_SECRET?.length).toBeGreaterThanOrEqual(40)
    expect(vars.SITE_TOKEN?.length).toBeGreaterThanOrEqual(40)
    expect(vars.GOOGLE_CLIENT_SECRET).toBe('fake')
    expect(vars.GOOGLE_CLIENT_ID).toMatch(/\S+/)
    expect(vars.GITHUB_CLIENT_ID).toMatch(/\S+/)
    expect(vars.TURNSTILE_SITE_KEY).toMatch(/\S+/)
    expect(vars.TURNSTILE_SECRET_KEY).toMatch(/\S+/)
    expect(vars.EMAIL_FROM).toBe('')
    expect(vars.APP_URL).toBe('http://localhost:3000')
  })

  it('插件选中的非空值优先，空值不覆盖示例值，APP_URL 环境变量最后覆盖', () => {
    vi.stubEnv('APP_URL', 'https://ci.example')
    const vars = asPreview(
      fallbackDevVars(
        root({ '.dev.vars.example': example }),
        "SITE_TOKEN='local'\nPROJECT_ONLY='1'\nBETTER_AUTH_SECRET=''\n",
      ),
    )
    expect(vars.SITE_TOKEN).toBe('local')
    expect(vars.PROJECT_ONLY).toBe('1')
    expect(vars.BETTER_AUTH_SECRET?.length).toBeGreaterThanOrEqual(40)
    expect(vars.APP_URL).toBe('https://ci.example')
  })

  it('APP_URL 例外：插件选中值与进程值都非空时进程值优先，进程未设置时用插件选中值', () => {
    const dir = root({ '.dev.vars.example': example })
    const selected = "APP_URL='https://staging.from-dev-vars.example'\n"
    vi.stubEnv('APP_URL', 'https://build.example')
    expect(asPreview(fallbackDevVars(dir, selected)).APP_URL).toBe('https://build.example')
    vi.stubEnv('APP_URL', '')
    expect(asPreview(fallbackDevVars(dir, selected)).APP_URL).toBe(
      'https://staging.from-dev-vars.example',
    )
  })

  it('行尾注释的空值按空值补齐，多行值原样保留', () => {
    vi.stubEnv('APP_URL', '')
    const key = '-----BEGIN KEY-----\nline-2\n-----END KEY-----'
    const vars = asPreview(
      fallbackDevVars(
        root({ '.dev.vars.example': 'BETTER_AUTH_SECRET= # 至少 32 个字符\nSITE_TOKEN=\n' }),
        `SITE_TOKEN= # 本地未填\nPRIVATE_KEY="${key}"\n`,
      ),
    )
    expect(vars.BETTER_AUTH_SECRET?.length).toBeGreaterThanOrEqual(40)
    expect(vars.SITE_TOKEN?.length).toBeGreaterThanOrEqual(40)
    expect(vars.PRIVATE_KEY).toBe(key)
  })
})

describe('prerenderEnvFallback', () => {
  const realExample = readFileSync(
    fileURLToPath(new URL('../.dev.vars.example', import.meta.url)),
    'utf8',
  )
  // 本地支付同步（scripts/local-payment-env.mjs）在没有认证 .dev.vars 的工作区只写支付五项
  const paymentOnly =
    '# BEGIN managed local payment env\nSTRIPE_SECRET_KEY=""\nPAYPAL_CLIENT_ID=""\n# END managed local payment env\n'

  /** copied：Cloudflare 插件生成的变量（它实际选中的本地变量）；undefined 表示插件没有生成 */
  function preview(copied: string | undefined, files: Record<string, string> = {}) {
    const bundle: Record<string, unknown> =
      copied === undefined ? {} : { '.dev.vars': { type: 'asset', source: copied } }
    const emitted: { source: string }[] = []
    const hook = prerenderEnvFallback(root({ '.dev.vars.example': realExample, ...files }))
      .generateBundle as (this: unknown, options: unknown, bundle: unknown) => void
    hook.call({ emitFile: (file: { source: string }) => emitted.push(file) }, {}, bundle)
    const asset = bundle['.dev.vars'] as { source: string } | undefined
    return asPreview(asset?.source ?? emitted[0]?.source ?? null)
  }

  it('以插件生成的变量为唯一本地来源，不重新读取工作区的 .dev.vars', () => {
    vi.stubEnv('APP_URL', '')
    // 插件按备用配置目录、CLOUDFLARE_ENV 或 secrets 声明选中的值，与 apps/web/.dev.vars 不同
    const vars = preview("SITE_TOKEN='selected'\n", {
      '.dev.vars': 'SITE_TOKEN=generic\nGENERIC_ONLY=1\n',
    })
    expect(vars.SITE_TOKEN).toBe('selected')
    expect(vars.GENERIC_ONLY).toBeUndefined()
    expect(vars.BETTER_AUTH_SECRET?.length).toBeGreaterThanOrEqual(40)
  })

  it.each([
    ['没有本地变量', undefined],
    ['本地只有支付项', paymentOnly],
    ['本地认证密钥为空', "BETTER_AUTH_SECRET=''\nGOOGLE_CLIENT_ID= # 未填\n"],
  ])('%s时 preview 变量仍通过认证启动校验（预渲染首页不 500）', (_name, local) => {
    vi.stubEnv('APP_URL', '')
    const vars = preview(local)
    // APP_URL 在 preview 中来自 wrangler 配置的 vars
    expect(() =>
      parseAuthEnv({ APP_URL: 'http://localhost:3000', ...vars }, templateConfig),
    ).not.toThrow()
  })
})

describe('mergeDevVars', () => {
  it('按键合并，覆盖项优先，新键追加', () => {
    const merged = asPreview(mergeDevVars('# a\nA=1\nB=2', '# x\n\nB=3\nC=4\n'))
    expect(merged).toEqual({ A: '1', B: '3', C: '4' })
  })

  it('每个键取最后一次赋值，显式空值可以覆盖', () => {
    expect(asPreview(mergeDevVars('A=first\nB=1\nA=last\n', 'B=\nNEW=first\nNEW=last\n'))).toEqual({
      A: 'last',
      B: '',
      NEW: 'last',
    })
  })

  it('多行值整体替换，不残留旧值的续行', () => {
    const merged = asPreview(mergeDevVars('KEY="one\nPART=two"\nA=1\n', 'KEY=new\n'))
    expect(merged).toEqual({ KEY: 'new', A: '1' })
  })
})

describe('预渲染令牌：预览变量与请求头同一个值', () => {
  const example = 'APP_URL=http://localhost:3000\nSITE_PRERENDER_TOKEN=\n'

  /**
   * 复现构建：Cloudflare 插件生成的 .dev.vars 资产（copied）经构建钩子后，请求头用 prerenderToken()，
   * 预览变量是写回资产的文本；appDirDevVars 是应用目录里另一份 .dev.vars（备用配置目录时与资产不同）。
   */
  function build(copied: string | undefined, appDirDevVars?: string) {
    const dir = root({
      '.dev.vars.example': example,
      ...(appDirDevVars === undefined ? {} : { '.dev.vars': appDirDevVars }),
    })
    const bundle: Record<string, unknown> =
      copied === undefined ? {} : { '.dev.vars': { type: 'asset', source: copied } }
    const emitted: { source: string }[] = []
    const hook = prerenderEnvFallback(dir).generateBundle as (
      this: unknown,
      options: unknown,
      bundle: unknown,
    ) => void
    hook.call({ emitFile: (file: { source: string }) => emitted.push(file) }, {}, bundle)
    const asset = bundle['.dev.vars'] as { source: string } | undefined
    return { header: prerenderToken(), source: asset?.source ?? emitted[0]?.source ?? '' }
  }

  function expectSame(header: string, source: string) {
    expect(source.match(/^SITE_PRERENDER_TOKEN=/gm)).toHaveLength(1)
    // Worker 读到的绑定与请求头逐字一致
    expect(asPreview(source).SITE_PRERENDER_TOKEN).toBe(header)
  }

  it.each([
    ['缺失', 'APP_URL=http://localhost:3000\n'],
    ['为空', "APP_URL=http://localhost:3000\nSITE_PRERENDER_TOKEN=''\n"],
  ])('Cloudflare 选中的令牌%s时生成新令牌，预览变量只出现一个且与请求头一致', (_name, local) => {
    const { header, source } = build(local)
    expect(header).toMatch(/^[0-9a-f]{64}$/)
    expectSame(header, source)
  })

  it('Cloudflare 选中的令牌非空时沿用，预览变量只出现一个且与请求头一致', () => {
    const { header, source } = build('SITE_PRERENDER_TOKEN=provided-test-token\n')
    expect(header).toBe('provided-test-token')
    expectSame(header, source)
  })

  it('备用配置目录：以插件生成的资产为准，不被应用目录的 .dev.vars 覆盖', () => {
    // WRANGLER_DEPLOY_CONFIG 指向另一目录时，插件选中的是那个目录的变量，应用目录里的值与它不同
    const { header, source } = build(
      "SITE_PRERENDER_TOKEN='alt-dir-token'\n",
      "SITE_PRERENDER_TOKEN='app-dir-token'\n",
    )
    expect(header).toBe('alt-dir-token')
    expectSame(header, source)
  })

  it.each([
    ['含 # 的令牌', "SITE_PRERENDER_TOKEN='review-r2#quoted-value'\n", 'review-r2#quoted-value'],
    ['含单引号的令牌', "SITE_PRERENDER_TOKEN=`it's#a-token`\n", "it's#a-token"],
  ])('%s：请求头与 Worker 读到的绑定逐字一致', (_name, local, token) => {
    const { header, source } = build(local)
    expect(header).toBe(token)
    expectSame(header, source)
  })
})
