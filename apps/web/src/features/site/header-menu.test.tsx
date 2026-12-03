// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { closeHeaderMenu, HeaderMenu, MenuIcon } from './header-menu.tsx'
import { headerMenuDismissScript } from './header-menu-script.ts'

// 页头菜单 / 手机导航面板的键盘行为（refresh-visual-system-warm 4.3）：原生 <details> 负责展开，
// 这里补的是 Esc 关闭并把焦点还给按钮、点击外部关闭、选择菜单项后收起。
// Esc 与点外部由 <head> 内联脚本（headerMenuDismissScript）在文档上委托，水合前同样生效。
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(() => {
  new Function(headerMenuDismissScript())()
  // 路由水合时会再执行一次：不重复注册
  new Function(headerMenuDismissScript())()
})

let cleanup = () => {}
afterEach(() => cleanup())

function mount() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() =>
    root.render(
      <>
        <HeaderMenu label="選單" icon={<MenuIcon />} wide>
          <a href="/zh-hant/pricing" id="item">
            定價
          </a>
        </HeaderMenu>
        <button type="button" id="outside">
          outside
        </button>
      </>,
    ),
  )
  cleanup = () => {
    act(() => root.unmount())
    host.remove()
  }
  const details = host.querySelector('details') as HTMLDetailsElement
  const summary = host.querySelector('summary') as HTMLElement
  return { details, summary, host }
}

describe('HeaderMenu', () => {
  it('图标按钮有可读名称；服务端结构里面板内容已在 DOM 中', () => {
    const { summary, host } = mount()
    expect(summary.getAttribute('aria-label')).toBe('選單')
    expect(host.querySelector('#item')).not.toBeNull()
  })

  it('Esc 关闭面板并把焦点还给按钮', () => {
    const { details, summary, host } = mount()
    details.open = true
    ;(host.querySelector('#item') as HTMLElement).focus()
    act(() => {
      // 按键事件的目标是当前焦点所在的元素
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    })
    expect(details.open).toBe(false)
    expect(document.activeElement).toBe(summary)
  })

  it('点击面板外部关闭，点击面板内部不关闭', () => {
    const { details, host } = mount()
    details.open = true
    act(() => {
      host.querySelector('#item')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(details.open).toBe(true)
    act(() => {
      host.querySelector('#outside')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(details.open).toBe(false)
  })

  it('选择菜单项后可收起菜单', () => {
    const { details, host } = mount()
    details.open = true
    closeHeaderMenu(host.querySelector('#item') as HTMLElement)
    expect(details.open).toBe(false)
  })

  it('只有服务端输出的结构（未水合、没有 React 监听）时 Esc 与点外部同样关闭；嵌套展开时焦点只归还一次，回到最外层', () => {
    const host = document.createElement('div')
    host.innerHTML =
      '<details data-dismiss open><summary id="outer">選單</summary><div><details data-dismiss open><summary id="inner">語言</summary><a id="link" href="/x">x</a></details></div></details><button id="away">away</button>'
    document.body.appendChild(host)
    cleanup = () => host.remove()
    const [outer, inner] = [...host.querySelectorAll('details')] as HTMLDetailsElement[]
    const focused: string[] = []
    const onFocus = (event: FocusEvent) => focused.push((event.target as HTMLElement).id)
    document.addEventListener('focusin', onFocus)
    ;(host.querySelector('#link') as HTMLElement).focus()
    focused.length = 0
    host
      .querySelector('#link')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    document.removeEventListener('focusin', onFocus)
    expect(outer?.open).toBe(false)
    expect(inner?.open).toBe(false)
    expect(focused).toEqual(['outer'])
    if (outer) outer.open = true
    host.querySelector('#link')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(outer?.open).toBe(true)
    host.querySelector('#away')?.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(outer?.open).toBe(false)
  })

  it('焦点在正文控件上、或组件已处理的 Esc 不关菜单、不抢焦点', () => {
    const host = document.createElement('div')
    host.innerHTML =
      '<details data-dismiss open><summary id="menu">Tools</summary><a href="/x">x</a></details><input id="name" />'
    document.body.appendChild(host)
    cleanup = () => host.remove()
    const details = host.querySelector('details') as HTMLDetailsElement
    const input = host.querySelector('#name') as HTMLInputElement
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(details.open).toBe(true)
    expect(document.activeElement).toBe(input)
    // 菜单内的控件自己处理了 Esc（如对话框、选择器）：不再关闭
    const summary = host.querySelector('#menu') as HTMLElement
    summary.focus()
    const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    handled.preventDefault()
    summary.dispatchEvent(handled)
    expect(details.open).toBe(true)
  })
})
