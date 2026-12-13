import { describe, expect, it, vi } from 'vitest'
import { siteFontHref, siteFontScript } from './theme.ts'

// Vitest 默认把样式表导入替换为空串。给每个真实入口不同的地址，才能检查语言分支。
vi.mock('../../styles/fonts/east-en.css?url', () => ({ default: '/east-en.css' }))
vi.mock('../../styles/fonts/east-ko.css?url', () => ({ default: '/east-ko.css' }))
vi.mock('../../styles/fonts/east-zh-hans.css?url', () => ({ default: '/east-zh-hans.css' }))
vi.mock('../../styles/fonts/east-zh-hant.css?url', () => ({ default: '/east-zh-hant.css' }))
vi.mock('../../styles/fonts/west.css?url', () => ({ default: '/west.css' }))

/** 在桩环境中执行内联脚本：返回插入的样式表地址与手动触发 FCP / 计时器的入口 */
function runScript(script: string, { paintTiming = true } = {}) {
  const links: { id: string; href: string }[] = []
  const timers: Array<{ fn: () => void; ms: number }> = []
  let observer: ((list: { getEntriesByName: (name: string) => unknown[] }) => void) | undefined
  const document = {
    getElementById: (id: string) => links.find((link) => link.id === id),
    createElement: () => ({ rel: '', href: '' }),
    head: {
      appendChild: (link: { id: string; href: string }) => links.push(link),
    },
  }
  class PerformanceObserver {
    constructor(cb: typeof observer) {
      observer = cb
    }
    observe() {
      if (!paintTiming) throw new TypeError('paint 不受支持')
    }
  }
  const setTimeout = (fn: () => void, ms: number) => timers.push({ fn, ms })
  const addEventListener = (_type: string, fn: () => void) => timers.push({ fn, ms: -1 })
  const execute = () =>
    new Function('document', 'PerformanceObserver', 'setTimeout', 'addEventListener', script)(
      document,
      PerformanceObserver,
      setTimeout,
      addEventListener,
    )
  execute()
  return {
    execute,
    get inserted() {
      return links.map((link) => link.href)
    },
    fcp: () => {
      observer?.({ getEntriesByName: (name) => (name === 'first-contentful-paint' ? [{}] : []) })
      for (const t of timers.filter((t) => t.ms === 0)) t.fn()
    },
    fire: (ms: number) => {
      for (const t of timers.filter((t) => t.ms === ms)) t.fn()
    },
  }
}

it('东方站英语只用拉丁字形，日语用系统字体，其他语言沿用各自的字体表', () => {
  expect(siteFontHref('east', 'en')).toBe('/east-en.css')
  expect(siteFontHref('east', 'ja')).toBeNull()
  for (const locale of ['zh-Hant', 'zh-Hans', 'ko'])
    expect(siteFontHref('east', locale)).toBe(`/east-${locale.toLowerCase()}.css`)
  for (const locale of ['en', 'es']) expect(siteFontHref('west', locale)).toBe('/west.css')
})

describe('siteFontScript', () => {
  it('首次内容绘制后才插入本站本语言的字体样式表，且只插入一次', () => {
    const run = runScript(siteFontScript('east', 'zh-Hans'))
    expect(run.inserted).toEqual([])
    run.fcp()
    expect(run.inserted).toEqual([siteFontHref('east', 'zh-Hans')])
    run.execute() // 水合重放同一个 head 脚本
    run.fcp()
    run.fire(3000)
    expect(run.inserted).toHaveLength(1)
  })

  it('不支持 paint 计时时由 load 事件或 3 秒计时兜底', () => {
    const run = runScript(siteFontScript('west', 'en'), { paintTiming: false })
    expect(run.inserted).toEqual([])
    run.fire(-1)
    expect(run.inserted).toEqual([siteFontHref('west', 'en')])
    const late = runScript(siteFontScript('west', 'en'))
    late.fire(3000)
    expect(late.inserted).toEqual([siteFontHref('west', 'en')])
  })
})
