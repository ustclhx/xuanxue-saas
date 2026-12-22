import { fileURLToPath } from 'node:url'
import { createShareCardRenderCore } from '@xuanxue/share-renderer/core'
import { nodeImageEngine, nodeRenderCoreOptions } from '@xuanxue/share-renderer/node'
import type {
  ShareCardRenderRequest,
  ShareCardRenderService,
} from '@xuanxue/share-renderer/protocol'
import { AppError } from '@xuanxue/shared'
import { describe, expect, it, vi } from 'vitest'
import { resolveProjectShareCardFonts } from '../features/share-cards/fonts.ts'
import { defaultShareCardLayout, sampleShareCardLayout } from '../features/share-cards/layout.tsx'
import {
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

  it('只含普通对象，能经结构化克隆原样传输', () => {
    for (const element of Object.values(cards)) {
      const tree = expandShareCardElement(element)
      expect(structuredClone(tree)).toEqual(tree)
      expect(JSON.stringify(tree)).not.toContain('$$typeof')
    }
  })

  it('函数组件预先展开，Fragment 等非原生标签直接报错', () => {
    const Title = ({ text }: { text: string }) => <span style={{ fontSize: 10 }}>{text}</span>
    expect(
      expandShareCardElement(
        <div>
          <Title text="a" />
          {null}
          {1}
        </div>,
      ),
    ).toEqual({
      type: 'div',
      props: {
        children: [{ type: 'span', props: { style: { fontSize: 10 }, children: 'a' } }, null, 1],
      },
    })
    expect(() =>
      expandShareCardElement(
        <>
          <div />
        </>,
      ),
    ).toThrow(TypeError)
  })

  // 对照：同一渲染核心与字体，引擎直接拿原 React 元素渲染；展开后的对象树逐字节一致
  for (const [name, element] of Object.entries(cards)) {
    it(`${name}：展开后与原元素渲染结果一致`, async () => {
      const options = nodeRenderCoreOptions(fontDir)
      const original = createShareCardRenderCore({
        ...options,
        engine: (_tree, settings) => nodeImageEngine(element as never, settings),
      })
      const expected = await createShareCardRenderClient(original).render(element)
      const actual = await createNodeShareCardRenderer(fontDir).render(element)
      expect(Buffer.from(actual).equals(Buffer.from(expected))).toBe(true)
    }, 30_000)
  }
})

describe('调用端', () => {
  const service = (render: ShareCardRenderService['render']) => ({ render: vi.fn(render) })

  it('按文本算出字体计划：只在需要时请求 CJK 与项目字体', () => {
    const projectFonts = resolveProjectShareCardFonts([
      { name: 'Noto Sans KR', file: 'NotoSansKR-Regular.otf', scripts: ['Hangul'] },
    ])
    expect(shareCardFontPlan(<div>English only</div>, projectFonts)).toEqual({
      cjk: false,
      project: [],
    })
    expect(shareCardFontPlan(<div>中文标题</div>, projectFonts)).toEqual({ cjk: true, project: [] })
    expect(shareCardFontPlan(<div>보고서 报告</div>, projectFonts)).toEqual({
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
