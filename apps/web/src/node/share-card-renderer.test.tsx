import { fileURLToPath } from 'node:url'
import { createShareCardRenderCore } from '@xuanxue/share-renderer/core'
import { nodeImageEngine, nodeRenderCoreOptions } from '@xuanxue/share-renderer/node'
import {
  SHARE_CARD_REQUEST_LIMITS,
  type ShareCardRenderRequest,
  type ShareCardRenderService,
} from '@xuanxue/share-renderer/protocol'
import { AppError } from '@xuanxue/shared'
import { Component, forwardRef, memo, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { resolveProjectShareCardFonts } from '../features/share-cards/fonts.ts'
import { defaultShareCardLayout, sampleShareCardLayout } from '../features/share-cards/layout.tsx'
import {
  collectText,
  createShareCardRenderClient,
  expandShareCardElement,
  remoteShareCardRenderer,
  SHARE_CARD_BUSY,
  SHARE_CARD_UNAVAILABLE,
  shareCardFontPlan,
} from '../features/share-cards/renderer.ts'
import { resolveShareCardTheme } from '../features/share-cards/theme.ts'
import { createNodeShareCardRenderer } from './share-card-renderer.ts'

const fontDir = fileURLToPath(new URL('../../public/fonts/share-card', import.meta.url))

/** PNG 签名与 IHDR 中的宽高。 */
function pngSize(png: Uint8Array) {
  expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

const samples = {
  zh: {
    title: '2026 年第三季度用户调研要点',
    description: '新用户留存提升 12%，主要来自引导流程简化；移动端满意度仍低于桌面端。',
    label: '报告摘要',
    meta: '5 条结论 · 3 个风险',
  },
  en: {
    title: 'Q3 2026 user research highlights',
    description:
      'Retention for new users rose 12%, driven by a simpler onboarding flow. Mobile satisfaction still trails desktop.',
    label: 'Report',
    meta: '5 findings · 3 risks',
  },
  long: {
    title:
      '面向中小团队的跨部门协作流程梳理：从需求收集、优先级评估到交付复盘的完整实践记录与改进建议',
    description:
      '梳理了需求从收集到复盘的 7 个环节，指出评估阶段信息缺失是延期的首要原因，并给出三项可在两周内落地的改进。整理过程中还对比了四个团队的做法。',
    label: '报告摘要',
    meta: '7 个环节 · 3 项建议',
  },
}

describe('Node 分享卡片渲染器（4.3）', () => {
  const renderer = createNodeShareCardRenderer(fontDir)

  for (const [name, data] of Object.entries(samples)) {
    it(`渲染${name}样张为 1200×630 PNG`, async () => {
      const png = await renderer.render(sampleShareCardLayout(data, resolveShareCardTheme('light')))
      expect(pngSize(png)).toEqual({ width: 1200, height: 630 })
    }, 30_000)
  }

  it('同一目录复用同一个渲染器实例', () => {
    expect(createNodeShareCardRenderer(fontDir)).toBe(renderer)
  })
})

describe('展开后的对象树（渲染 Worker 的输入）', () => {
  const theme = resolveShareCardTheme('light')
  const cards = {
    ...Object.fromEntries(
      Object.entries(samples).map(([name, data]) => [name, sampleShareCardLayout(data, theme)]),
    ),
    default: defaultShareCardLayout('干支日 · 免费万年历', resolveShareCardTheme('dark')),
    hangul: sampleShareCardLayout(
      { title: '자주 묻는 질문: 크레딧, 환불, 개인정보', description: '', label: '', meta: '' },
      theme,
    ),
  }

  // 项目版式契约（docs/share-cards.md §5）：satori 能渲染的 JSX 都应照常渲染。以下版式覆盖
  // 根与嵌套 Fragment、forwardRef、memo 与异步函数组件，原 JSX 与展开后的对象树须逐字节相同。
  const Badge = forwardRef<HTMLSpanElement, { text: string }>(({ text }, _ref) => (
    <span style={{ fontSize: 28, color: '#555' }}>{text}</span>
  ))
  const Note = memo(({ children }: { children?: ReactNode }) => (
    <span style={{ fontSize: 40 }}>{children}</span>
  ))
  const AsyncTitle = async ({ text }: { text: string }) => {
    await Promise.resolve()
    return <div style={{ fontSize: 56, fontWeight: 600 }}>{text}</div>
  }
  const frame = (children: ReactNode) => (
    <div
      style={{
        width: 1200,
        height: 630,
        display: 'flex',
        flexDirection: 'column',
        padding: 60,
        background: '#fff',
      }}
    >
      {children}
    </div>
  )
  const jsxLayouts: Record<string, ReactElement> = {
    rootFragment: (
      <>
        {frame(
          <>
            <div style={{ fontSize: 48 }}>Root fragment</div>
            <div style={{ fontSize: 32 }}>根 Fragment 与嵌套 Fragment</div>
          </>,
        )}
      </>
    ),
    nestedFragment: frame(
      <>
        <div style={{ display: 'flex' }}>
          <>
            <span>Nested</span>
            <span> fragment</span>
          </>
        </div>
        <>{'tail text'}</>
      </>,
    ),
    forwardRef: frame(<Badge text="forwardRef 组件 · Badge" />),
    memo: frame(<Note>memo children 备注</Note>),
    async: frame(<AsyncTitle text="异步函数组件 Async title" />),
  }

  it('只含普通对象，能经结构化克隆原样传输', async () => {
    for (const element of [...Object.values(cards), ...Object.values(jsxLayouts)]) {
      const tree = await expandShareCardElement(element)
      expect(structuredClone(tree)).toEqual(tree)
      expect(JSON.stringify(tree)).not.toContain('$$typeof')
    }
  })

  it('函数组件与异步函数组件先调用；Fragment 等非原生类型按无预设样式的容器保留', async () => {
    const Title = ({ text }: { text: string }) => <span style={{ fontSize: 10 }}>{text}</span>
    expect(
      await expandShareCardElement(
        <div>
          <Title text="a" />
          {null}
          {1}
          <>
            <i>b</i>
          </>
        </div>,
      ),
    ).toEqual({
      type: 'div',
      props: {
        children: [
          { type: 'span', props: { style: { fontSize: 10 }, children: 'a' } },
          null,
          1,
          { type: 'span', props: { children: { type: 'i', props: { children: 'b' } } } },
        ],
      },
    })
    class Legacy extends Component {
      override render() {
        return <div />
      }
    }
    await expect(expandShareCardElement(<Legacy />)).rejects.toThrow(/class components/)
  })

  // 预期的可见变化（已定）：拆分前的字体计划按 collectText 取文字，异步组件返回的是 Promise，
  // 它输出的中文不进计划，只装 Inter，这些字缺字；现在按展开后的对象树算，会加载 Noto Sans SC 正常显示。
  it('字体计划取自展开后的全部文本，异步组件输出的中文改用 Noto 显示（旧版只看得到同步文字）', async () => {
    expect(collectText(jsxLayouts.async)).not.toContain('异步')
    const tree = await expandShareCardElement(jsxLayouts.async)
    expect(shareCardFontPlan(tree, [])).toEqual({ cjk: true, project: [] })
  })

  // 对照：同一渲染核心与字体，引擎直接拿原 React 元素渲染；展开后的对象树逐字节一致。
  // 两边的基准都用新版字体计划（按展开后的文本），比的是对象树与原 JSX 的排版，不是新旧字体计划：
  // 只有异步组件输出中文时两者不同（见上一条），其余版式新旧计划相同。
  for (const [name, element] of Object.entries({ ...cards, ...jsxLayouts })) {
    it(`${name}：展开后与原元素渲染结果一致`, async () => {
      const options = nodeRenderCoreOptions(fontDir)
      const original = createShareCardRenderCore({
        ...options,
        engine: (_tree, settings) => nodeImageEngine(element as never, settings),
      })
      const expected = await createShareCardRenderClient(original).render(element)
      const actual = await createNodeShareCardRenderer(fontDir).render(element)
      expect(pngSize(actual)).toEqual({ width: 1200, height: 630 })
      expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true)
    }, 30_000)
  }
})

describe('调用端', () => {
  const service = (render: ShareCardRenderService['render']) => ({ render: vi.fn(render) })

  it('按文本算出字体计划：只在需要时请求 CJK 与项目字体', async () => {
    const plan = async (element: ReactElement, fonts: Parameters<typeof shareCardFontPlan>[1]) =>
      shareCardFontPlan(await expandShareCardElement(element), fonts)
    const projectFonts = resolveProjectShareCardFonts([
      { name: 'Noto Sans KR', file: 'NotoSansKR-Regular.otf', scripts: ['Hangul'] },
    ])
    expect(await plan(<div>English only</div>, projectFonts)).toEqual({
      cjk: false,
      project: [],
    })
    expect(await plan(<div>中文标题</div>, projectFonts)).toEqual({ cjk: true, project: [] })
    expect(await plan(<div>보고서 报告</div>, projectFonts)).toEqual({
      cjk: true,
      project: [{ name: 'Noto Sans KR', file: 'NotoSansKR-Regular.otf', weight: 400 }],
    })
  })

  it('请求带版本、展开后的元素与字体计划；返回 PNG 字节', async () => {
    const fake = service(async () => ({ status: 'ok', png: new Uint8Array([7]) }))
    const png = await createShareCardRenderClient(fake, []).render(<div>中文</div>)
    expect(png).toEqual(new Uint8Array([7]))
    const [request] = fake.render.mock.calls[0] as [ShareCardRenderRequest]
    expect(request).toEqual({
      version: 1,
      element: { type: 'div', props: { children: '中文' } },
      fonts: { cjk: true, project: [] },
    })
  })

  it('版式超出渲染契约时在本地报错，不发请求', async () => {
    const fake = service(async () => ({ status: 'ok', png: new Uint8Array([7]) }))
    const client = createShareCardRenderClient(fake, [])
    const ids = Array.from({ length: SHARE_CARD_REQUEST_LIMITS.maxNodes + 1 }, (_, i) => `n${i}`)
    const many = ids.map((id) => <span key={id}>x</span>)
    await expect(client.render(<div style={{ display: 'flex' }}>{many}</div>)).rejects.toThrow(
      /exceeds the render contract: element count exceeds/,
    )
    await expect(
      client.render(<div>{'字'.repeat(SHARE_CARD_REQUEST_LIMITS.maxBytes)}</div>),
    ).rejects.toThrow(/bytes exceed/)
    // 子节点里的空值与布尔同样计入值个数
    const blanks = Array.from({ length: SHARE_CARD_REQUEST_LIMITS.maxValues }, (_, i) =>
      i % 2 === 0 ? null : false,
    )
    await expect(client.render(<div>{blanks}</div>)).rejects.toThrow(/value count exceeds/)
    const longFile = createShareCardRenderClient(
      fake,
      resolveProjectShareCardFonts([
        {
          name: 'Noto Sans KR',
          file: `${'f'.repeat(SHARE_CARD_REQUEST_LIMITS.maxFontFileBytes)}.otf`,
          scripts: ['Hangul'],
        },
      ]),
    )
    await expect(longFile.render(<div>안녕</div>)).rejects.toThrow(/font file \d+ bytes exceeds/)
    expect(fake.render).not.toHaveBeenCalled()
  })

  it('渲染端忙时抛 503 的 SHARE_CARD_BUSY', async () => {
    const renderer = remoteShareCardRenderer(service(async () => ({ status: 'busy' })))
    await expect(renderer.render(<div>a</div>)).rejects.toMatchObject({
      code: SHARE_CARD_BUSY,
      status: 503,
    })
  })

  it('渲染 Worker 出错或超时都抛 503 的 SHARE_CARD_UNAVAILABLE', async () => {
    const failing = remoteShareCardRenderer(
      service(async () => {
        throw new Error('worker exploded')
      }),
    )
    await expect(failing.render(<div>a</div>)).rejects.toBeInstanceOf(AppError)
    await expect(failing.render(<div>a</div>)).rejects.toMatchObject({
      code: SHARE_CARD_UNAVAILABLE,
      status: 503,
    })
    const hanging = remoteShareCardRenderer(
      service(() => new Promise(() => {})),
      20,
    )
    await expect(hanging.render(<div>a</div>)).rejects.toMatchObject({
      code: SHARE_CARD_UNAVAILABLE,
    })
  })
})
