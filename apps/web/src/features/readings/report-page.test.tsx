// @vitest-environment happy-dom

import { redirect } from '@tanstack/react-router'
import { ACCOUNT_SWITCHED } from '@xuanxue/auth/account-user'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { m } from '../../paraglide/messages.js'
import { usePageAccount } from '../auth/page-account.ts'
import { testLocale } from '../i18n/test-locales.ts'
import { SiteContext } from '../site/context.tsx'
import { sectionId } from './markdown.tsx'
import { deleteReading } from './readings.functions.ts'
import { freeToolLinks, ReadingsListPage, tableOfContents } from './report-page.tsx'

// product-improve-ai-content tasks.md 2.6：报告列表空态跟随详批可用性

const locale = vi.hoisted(() => ({ current: 'en' }))
vi.mock('../../paraglide/runtime.js', async (original) => {
  const actual = await original<typeof import('../../paraglide/runtime.js')>()
  return { ...actual, getLocale: () => locale.current }
})
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children, to, ...props }: { children: React.ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))
vi.mock('./readings.functions.ts', () => ({
  deleteReading: vi.fn(),
  getReading: vi.fn(),
  listReadings: vi.fn(),
}))

let container: HTMLDivElement
let root: Root

// happy-dom 的 Web Animations 在 AlertDialog 退场取消时会抛出未处理的 AbortError
Object.defineProperty(Element.prototype, 'animate', { value: undefined, configurable: true })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  locale.current = 'en'
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const render = (unlockable: boolean, site: 'east' | 'west' = 'west') =>
  act(async () =>
    root.render(
      <SiteContext.Provider value={site}>
        <ReadingsListPage
          slug="me"
          initial={{ items: [], nextCursor: null }}
          unlockable={unlockable}
        />
      </SiteContext.Provider>,
    ),
  )
const empty = () => container.querySelector('[data-testid="readings-empty"]')

describe('报告列表空态', () => {
  it('至少一种详批可用：提示可在免费结果下方解锁', async () => {
    await render(true)
    expect(empty()?.textContent).toBe(
      'No readings yet. You can unlock a full reading below any free result.',
    )
    expect(empty()?.querySelectorAll('a')).toHaveLength(0)
  })

  it('全部关闭：中性文案加本站免费工具链接，不承诺可解锁', async () => {
    await render(false)
    expect(empty()?.textContent).not.toMatch(/unlock/i)
    const hrefs = [...(empty()?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))
    expect(hrefs).toContain('/numerology-calculator')
    expect(hrefs.length).toBeGreaterThan(0)
  })

  it('东方站简体：链接本站简体工具，不出现西方站工具', async () => {
    locale.current = 'zh-Hans'
    await render(false, 'east')
    expect(empty()?.textContent).not.toContain('解锁')
    const hrefs = [...(empty()?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))
    // 八字排盘入口是关键词 URL，不再是语言首页（separate-landing-homepage D1）
    expect(hrefs).toContain(encodeURI('/zh-hans/八字排盘'))
    expect(hrefs).not.toContain('/zh-hans')
    expect(hrefs).not.toContain('/numerology-calculator')
  })
})

describe('免费工具链接', () => {
  it('当前语言不属于本站时退回本站默认语言', () => {
    const links = freeToolLinks('en', 'east')
    expect(links.length).toBeGreaterThan(0)
    expect(links.every((link) => !link.href.startsWith('/numerology'))).toBe(true)
  })
})

describe('报告页目录', () => {
  it('逐年三级标题列在所属章节下，锚点按全部标题计数', () => {
    const content = [
      '## 总论',
      'a',
      '## 流年逐年',
      'b',
      '### 2026 丙午',
      'c',
      '### 2027 丁未',
      'd',
      '## **结语**',
      'e',
    ].join('\n')
    const contents = tableOfContents(content)
    expect(contents.map((section) => section.text)).toEqual(['总论', '流年逐年', '结语'])
    expect(contents[1]?.children.map((child) => child.id)).toEqual([
      sectionId('2026 丙午', 2),
      sectionId('2027 丁未', 3),
    ])
    expect(contents[2]?.id).toBe(sectionId('**结语**', 4))
  })
})

describe('删除报告出错提示与账号核对', () => {
  const sampleItem = {
    id: '01900000-0000-7000-8000-000000000001',
    kind: 'bazi-full' as const,
    status: 'ready' as const,
    locale: 'zh-Hans',
    createdAt: '2026-12-12T00:00:00.000Z',
  }

  function WithAccount({ userId, children }: { userId: string; children: React.ReactNode }) {
    usePageAccount(userId)
    return <>{children}</>
  }

  const renderList = () =>
    act(async () =>
      root.render(
        <SiteContext.Provider value="east">
          <WithAccount userId="user-a">
            <ReadingsListPage
              slug="me"
              initial={{ items: [sampleItem], nextCursor: null }}
              unlockable={true}
            />
          </WithAccount>
        </SiteContext.Provider>,
      ),
    )

  const confirmDelete = async () => {
    const deleteBtn = container.querySelector(
      `[data-reading-id="${sampleItem.id}"] button`,
    ) as HTMLButtonElement
    await act(async () => deleteBtn.click())
    const dialogButtons = [...document.querySelectorAll('[role="alertdialog"] button')]
    const confirmBtn = dialogButtons.at(-1) as HTMLButtonElement
    await act(async () => confirmBtn.click())
  }

  it('409 换号、403 封禁与 500 失败均按页面初始语言提示，并保留列表项与按钮可点', async () => {
    locale.current = 'zh-Hans'
    await renderList()
    // 另一标签页切语言后，旧页报错仍保持初始语言
    locale.current = 'en'

    vi.mocked(deleteReading).mockRejectedValueOnce(new Error(ACCOUNT_SWITCHED))
    await confirmDelete()
    expect(deleteReading).toHaveBeenLastCalledWith({
      data: { slug: 'me', id: sampleItem.id, accountUserId: 'user-a' },
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      m.account_errors_account_switched({}, { locale: testLocale('zh-Hans') }),
    )
    expect(container.querySelector(`[data-reading-id="${sampleItem.id}"]`)).not.toBeNull()

    vi.mocked(deleteReading).mockRejectedValueOnce(
      redirect({ href: '/zh-hans/login?error=USER_BANNED' }),
    )
    await confirmDelete()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      m.account_errors_user_banned({}, { locale: testLocale('zh-Hans') }),
    )

    vi.mocked(deleteReading).mockRejectedValueOnce(new Error('server error'))
    await confirmDelete()
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      m.readings_delete_failed({}, { locale: testLocale('zh-Hans') }),
    )
    const retryBtn = container.querySelector(
      `[data-reading-id="${sampleItem.id}"] button`,
    ) as HTMLButtonElement
    expect(retryBtn.disabled).toBe(false)
  })
})
