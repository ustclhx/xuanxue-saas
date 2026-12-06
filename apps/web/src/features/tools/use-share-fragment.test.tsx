// @vitest-environment happy-dom
import type { BirthInput } from '@xuanxue/bazi'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultBirthValues, toShareInput } from './bazi/birth-form-state.ts'
import { useBirthTool } from './bazi/use-birth-tool.ts'
import { encodeShareInput } from './share.ts'
import { useShareFragment } from './use-share-fragment.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  window.history.replaceState(null, '', '/')
})

function mount(node: React.ReactNode) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root?.render(node))
}

/** 浏览器在本页打开只改片段的链接：地址换成新片段并触发 hashchange，页面不重新加载 */
function openFragment(hash: string) {
  act(() => {
    window.history.pushState(null, '', `${window.location.pathname}${hash}`)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
}

const profile = {
  ...defaultBirthValues('ja'),
  year: '1988',
  month: '4',
  day: '23',
  time: '14:30',
  gender: 'female' as const,
  place: 'tokyo',
}
const profileHash = `#r=${encodeShareInput(toShareInput(profile))}`

describe('useShareFragment', () => {
  function Probe({ onShared, onNone }: { onShared: (v: unknown) => void; onNone: () => void }) {
    useShareFragment(onShared, onNone)
    return null
  }

  it('挂载时读取 #r=；之后只改片段时按新输入再调用一次，页内锚点不处理', () => {
    window.history.replaceState(null, '', `/ja/x#r=${encodeShareInput({ date: '1990-05-15' })}`)
    const onShared = vi.fn()
    const onNone = vi.fn()
    mount(<Probe onShared={onShared} onNone={onNone} />)
    expect(onShared).toHaveBeenLastCalledWith({ date: '1990-05-15' })
    openFragment(`#r=${encodeShareInput({ date: '1988-04-23' })}`)
    expect(onShared).toHaveBeenLastCalledWith({ date: '1988-04-23' })
    openFragment('#result')
    expect(onShared).toHaveBeenCalledTimes(2)
    expect(onNone).not.toHaveBeenCalled()
  })

  it('挂载时没有片段才调用 onNone', () => {
    window.history.replaceState(null, '', '/ja/x')
    const onShared = vi.fn()
    const onNone = vi.fn()
    mount(<Probe onShared={onShared} onNone={onNone} />)
    expect(onNone).toHaveBeenCalledTimes(1)
    expect(onShared).not.toHaveBeenCalled()
  })
})

// 今日面板「用此档案看命式」与档案页「排盘」链接带的 `#r=`：表单换成档案的资料并直接出结果
describe('useBirthTool 带入档案链接', () => {
  type Tool = ReturnType<typeof useBirthTool<string>>
  function Harness({
    compute,
    onTool,
  }: {
    compute: (input: BirthInput) => Promise<string>
    onTool: (t: Tool) => void
  }) {
    onTool(useBirthTool({ locale: 'ja', compute }))
    return null
  }

  async function settle() {
    await act(async () => {
      await Promise.resolve()
    })
  }

  for (const [name, open] of [
    ['打开页面时带着档案片段', () => window.history.replaceState(null, '', `/ja/x${profileHash}`)],
    ['已在本页时打开档案链接（只改片段）', () => openFragment(profileHash)],
  ] as const)
    it(name, async () => {
      window.history.replaceState(null, '', '/ja/x')
      const compute = vi.fn(async (_input: BirthInput) => 'chart')
      let tool: Tool | undefined
      const onTool = (t: Tool) => {
        tool = t
      }
      if (name.startsWith('打开页面')) open()
      mount(<Harness compute={compute} onTool={onTool} />)
      if (!name.startsWith('打开页面')) {
        expect(tool?.values.year).toBe('')
        open()
      }
      await settle()
      expect(tool?.values).toMatchObject({ year: '1988', month: '4', day: '23', time: '14:30' })
      expect(tool?.values.gender).toBe('female')
      // happy-dom 会把前面用例的地址变化补发成 hashchange，这里只看最后一次计算用的输入
      expect(compute).toHaveBeenCalled()
      expect(compute.mock.lastCall?.[0]).toMatchObject({
        year: 1988,
        month: 4,
        day: 23,
        gender: 'female',
        location: { city: 'tokyo' },
      })
      expect(tool?.state).toEqual({ status: 'done', result: 'chart' })
    })
})
