import { describe, expect, it, vi } from 'vitest'
import {
  createShareCardRenderCore,
  type ShareCardFont,
  type ShareCardImageEngine,
  UnsupportedShareCardRequest,
} from '../src/core.ts'
import {
  SHARE_CARD_REQUEST_LIMITS,
  SHARE_RENDER_VERSION,
  type ShareCardFontPlan,
  type ShareCardNode,
  type ShareCardRenderRequest,
  shareCardRequestProblem,
} from '../src/protocol.ts'

const latin: ShareCardFont[] = [
  { name: 'Inter', data: new ArrayBuffer(1), weight: 400, style: 'normal' },
]
const ok = () => Promise.resolve(new Response(new Uint8Array([1, 2, 3])))
const korean = { name: 'Noto Sans KR', file: 'NotoSansKR-Regular.otf', weight: 400 } as const

function request(
  text: string,
  fonts: ShareCardFontPlan = { cjk: false, project: [] },
): ShareCardRenderRequest {
  return {
    version: SHARE_RENDER_VERSION,
    element: { type: 'div', props: { children: text } },
    fonts,
  }
}

function core(engine: ShareCardImageEngine = ok, overrides = {}) {
  return createShareCardRenderCore({
    engine,
    loadLatinFonts: () => latin,
    loadCjkFont: async () => new ArrayBuffer(2),
    loadProjectFont: async () => new ArrayBuffer(3),
    ...overrides,
  })
}

describe('渲染核心', () => {
  it('计划需要 CJK 时才加载 CJK 字体，且实例内只加载一次', async () => {
    const loadCjkFont = vi.fn(async () => new ArrayBuffer(2))
    const engine = vi.fn<ShareCardImageEngine>(ok)
    const renderer = core(engine, { loadCjkFont })
    await renderer.render(request('English only'))
    expect(loadCjkFont).not.toHaveBeenCalled()
    await renderer.render(request('中文标题', { cjk: true, project: [] }))
    await renderer.render(request('又一个中文标题', { cjk: true, project: [] }))
    expect(loadCjkFont).toHaveBeenCalledTimes(1)
    const fonts = engine.mock.calls.map(([, options]) => options.fonts)
    expect(fonts[0]).toHaveLength(1)
    expect(fonts[1]?.map((font) => font.name)).toEqual(['Inter', 'Noto Sans SC'])
    // 字体数组在实例内复用
    expect(fonts[2]).toBe(fonts[1])
    expect(engine.mock.calls[0]?.[1]).toMatchObject({ width: 1200, height: 630 })
  })

  it('项目字体只在计划列出时读取，排在 Noto 之后并在实例内缓存', async () => {
    const loadProjectFont = vi.fn(async (_file: string) => new ArrayBuffer(3))
    const engine = vi.fn<ShareCardImageEngine>(ok)
    const renderer = core(engine, { loadProjectFont })
    await renderer.render(request('English only'))
    expect(loadProjectFont).not.toHaveBeenCalled()
    await renderer.render(request('보고서', { cjk: false, project: [korean] }))
    await renderer.render(request('보고서 报告', { cjk: true, project: [korean] }))
    await renderer.render(request('다른 보고서', { cjk: false, project: [korean] }))
    expect(loadProjectFont).toHaveBeenCalledTimes(1)
    expect(loadProjectFont).toHaveBeenCalledWith('NotoSansKR-Regular.otf')
    const fonts = engine.mock.calls.map(([, options]) => options.fonts.map((font) => font.name))
    expect(fonts[1]).toEqual(['Inter', 'Noto Sans KR'])
    expect(fonts[2]).toEqual(['Inter', 'Noto Sans SC', 'Noto Sans KR'])
    expect(engine.mock.calls[3]?.[1].fonts).toBe(engine.mock.calls[1]?.[1].fonts)
  })

  it('字体读取失败不缓存，下次重试', async () => {
    const loadProjectFont = vi
      .fn<(file: string) => Promise<ArrayBuffer>>()
      .mockRejectedValueOnce(new Error('asset 404'))
      .mockResolvedValue(new ArrayBuffer(3))
    const loadCjkFont = vi
      .fn<() => Promise<ArrayBuffer>>()
      .mockRejectedValueOnce(new Error('asset 503'))
      .mockResolvedValue(new ArrayBuffer(2))
    const renderer = core(ok, { loadProjectFont, loadCjkFont })
    const hangul = request('보고서', { cjk: false, project: [korean] })
    await expect(renderer.render(hangul)).rejects.toThrow('asset 404')
    await expect(renderer.render(hangul)).resolves.toMatchObject({ status: 'ok' })
    const cjk = request('中文', { cjk: true, project: [] })
    await expect(renderer.render(cjk)).rejects.toThrow('asset 503')
    await expect(renderer.render(cjk)).resolves.toMatchObject({ status: 'ok' })
    expect(loadProjectFont).toHaveBeenCalledTimes(2)
    expect(loadCjkFont).toHaveBeenCalledTimes(2)
  })

  it('同一实例并发超过 2 时返回 busy，完成后恢复', async () => {
    const releases: (() => void)[] = []
    const engine = () =>
      new Promise<Response>((resolve) => {
        releases.push(() => resolve(new Response(new Uint8Array([1]))))
      })
    const renderer = core(engine)
    const first = renderer.render(request('a'))
    const second = renderer.render(request('b'))
    await expect(renderer.render(request('c'))).resolves.toEqual({ status: 'busy' })
    await vi.waitFor(() => expect(releases).toHaveLength(2))
    for (const release of releases) release()
    await Promise.all([first, second])
    const fourth = renderer.render(request('d'))
    await vi.waitFor(() => expect(releases).toHaveLength(3))
    releases[2]?.()
    await expect(fourth).resolves.toEqual({ status: 'ok', png: new Uint8Array([1]) })
  })

  it('未知版本、畸形元素与越界的字体文件名直接报错，不渲染', async () => {
    const engine = vi.fn<ShareCardImageEngine>(ok)
    const renderer = core(engine)
    await expect(renderer.render({ ...request('a'), version: 2 })).rejects.toThrow(
      /unsupported render version 2/,
    )
    await expect(
      renderer.render({ ...request('a'), element: null as never }),
    ).rejects.toBeInstanceOf(UnsupportedShareCardRequest)
    for (const file of ['../secret.otf', 'a/b.otf', 'font.exe']) {
      await expect(
        renderer.render(request('a', { cjk: false, project: [{ ...korean, file }] })),
      ).rejects.toBeInstanceOf(UnsupportedShareCardRequest)
    }
    expect(engine).not.toHaveBeenCalled()
  })

  it('超过输入上限或形状畸形时在读字体、判忙之前拒绝，并说明哪一项', async () => {
    const engine = vi.fn<ShareCardImageEngine>(ok)
    const loadCjkFont = vi.fn(async () => new ArrayBuffer(2))
    const loadProjectFont = vi.fn(async () => new ArrayBuffer(3))
    const loadLatinFonts = vi.fn(() => latin)
    const renderer = core(engine, {
      loadCjkFont,
      loadProjectFont,
      loadLatinFonts,
      maxConcurrent: 0,
    })
    const {
      maxDepth,
      maxNodes,
      maxValues,
      maxBytes,
      maxProjectFonts,
      maxFontNameBytes,
      maxFontFileBytes,
    } = SHARE_CARD_REQUEST_LIMITS
    const element = (children: unknown) => ({ type: 'div', props: { children } }) as ShareCardNode
    let deep: unknown = 'x'
    for (let i = 0; i < maxDepth; i += 1) deep = element(deep)
    const cases: [ShareCardRenderRequest, RegExp][] = [
      [{ ...request('a'), element: { type: 'div', props: null } as never }, /props are malformed/],
      [{ ...request('a'), element: { type: 'div' } as never }, /props are malformed/],
      [{ ...request('a'), element: element([{ type: 1, props: {} }]) }, /element is malformed/],
      [{ ...request('a'), element: deep as ShareCardNode }, /tree depth exceeds/],
      [
        {
          ...request('a'),
          element: element(Array.from({ length: maxNodes }, () => element('x'))),
        },
        /element count exceeds/,
      ],
      // 子节点里的空值、布尔与数组项、属性里的嵌套容器都计入值个数
      [
        { ...request('a'), element: element(Array.from({ length: maxValues }, () => null)) },
        /value count exceeds/,
      ],
      [
        {
          ...request('a'),
          element: element([Array.from({ length: maxValues }, (_, i) => i % 2 === 0)]),
        },
        /value count exceeds/,
      ],
      [
        {
          ...request('a'),
          element: {
            type: 'div',
            props: { style: { x: Array.from({ length: maxValues }, () => []) } },
          },
        },
        /value count exceeds/,
      ],
      [
        {
          ...request('a'),
          element: {
            type: 'div',
            props: { data: Array.from({ length: maxDepth }).reduce<unknown>((v) => [v], null) },
          } as ShareCardNode,
        },
        /tree depth exceeds/,
      ],
      [{ ...request('a'), element: element('字'.repeat(maxBytes)) }, /bytes exceed/],
      [
        {
          ...request('a'),
          element: { type: 'div', props: { style: { width: 'w'.repeat(maxBytes) } } },
        },
        /bytes exceed/,
      ],
      [
        {
          ...request('a'),
          element: { type: 'div', props: { onClick: () => {} } } as never,
        },
        /unsupported prop value/,
      ],
      [
        request('a', {
          cjk: false,
          project: Array.from({ length: maxProjectFonts + 1 }, () => korean),
        }),
        /project fonts \d+ exceed/,
      ],
      [
        request('a', {
          cjk: false,
          project: [{ ...korean, name: 'N'.repeat(maxFontNameBytes + 1) }],
        }),
        /font name \d+ bytes exceeds/,
      ],
      [
        request('a', {
          cjk: false,
          project: [{ ...korean, file: `${'f'.repeat(maxFontFileBytes)}.otf` }],
        }),
        /font file \d+ bytes exceeds/,
      ],
    ]
    for (const [input, message] of cases) {
      const rejected = renderer.render(input)
      await expect(rejected).rejects.toBeInstanceOf(UnsupportedShareCardRequest)
      await expect(renderer.render(input)).rejects.toThrow(message)
    }
    expect(shareCardRequestProblem(request('合格'))).toBeNull()
    expect(loadLatinFonts).not.toHaveBeenCalled()
    expect(loadCjkFont).not.toHaveBeenCalled()
    expect(loadProjectFont).not.toHaveBeenCalled()
    expect(engine).not.toHaveBeenCalled()
  })

  it('引擎返回非 2xx 时报错', async () => {
    const renderer = core(async () => new Response('x', { status: 500 }))
    await expect(renderer.render(request('a'))).rejects.toThrow(/Share card render failed: 500/)
  })
})
