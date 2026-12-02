// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../paraglide/runtime.js', () => ({ getLocale: () => 'en' }))

import { PVUV_SCRIPT_ID, pvuvExcludeAttribute, startPvuv } from './pvuv.ts'

type HappyWindow = Window & { happyDOM: { setURL(url: string): void } }

function go(url: string) {
  ;(window as unknown as HappyWindow).happyDOM.setURL(url)
}
const inserted = () => document.querySelectorAll(`script#${PVUV_SCRIPT_ID}`)

describe('startPvuv', () => {
  const originalFetch = window.fetch
  beforeEach(() => {
    document.getElementById(PVUV_SCRIPT_ID)?.remove()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('应用区、敏感页、本地与未登记域名不加载', async () => {
    for (const url of [
      'https://arcanumber.com/reset-password?token=FAKE',
      'https://arcanumber.com/zh-hant/login?redirect=%2Faccept-invitation',
      'https://ganjiday.com/zh-hant/accept-invitation?id=FAKE',
      'https://arcanumber.com/s/sample/FAKE',
      'https://ganjiday.com/zh-hant/s/sample/FAKE',
      'https://arcanumber.com/app/personal',
      'https://arcanumber.com/admin/users?q=x',
      'http://west.localhost:3000/',
      'https://xuanxue.example.workers.dev/',
    ]) {
      go(url)
      expect(await startPvuv(new URL(url).pathname)).toBe(false)
    }
    // 路由路径（去掉语言前缀）与地址栏任一处是敏感页都不加载
    go('https://ganjiday.com/zh-hant/reset-password?token=FAKE')
    expect(await startPvuv('/reset-password')).toBe(false)
    expect(inserted()).toHaveLength(0)
  })

  it('公开页先安装传输闸再插入 f.js，只插入一次', async () => {
    go('https://ganjiday.com/zh-hant')
    let fetchAtInsert: typeof window.fetch | undefined
    const append = document.head.appendChild.bind(document.head)
    vi.spyOn(document.head, 'appendChild').mockImplementation((node) => {
      fetchAtInsert = window.fetch
      return append(node)
    })
    expect(await startPvuv('/')).toBe(true)
    expect(await startPvuv('/')).toBe(false)
    expect(inserted()).toHaveLength(1)
    const script = inserted()[0] as HTMLScriptElement
    expect(script.getAttribute('src')).toBe('https://www.pvuv.ai/f.js')
    expect(script.getAttribute('data-site')).toBe('jphDLWjj')
    expect(script.getAttribute('data-api')).toBe('https://in.pvuv.ai')
    expect(script.getAttribute('data-exclude')).toBe(pvuvExcludeAttribute())
    // 插入 f.js 时 fetch 已被传输闸替换
    expect(fetchAtInsert).toBeDefined()
    expect(fetchAtInsert).not.toBe(originalFetch)
  })
})
