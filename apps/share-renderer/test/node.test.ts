// 真实字体端到端：Node 渲染器与 Worker 共用同一渲染核心与 satori / resvg，只是字体来源不同。
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createNodeShareCardRenderer } from '../src/node.ts'
import {
  SHARE_RENDER_VERSION,
  type ShareCardFontPlan,
  type ShareCardNode,
} from '../src/protocol.ts'

const fontDir = fileURLToPath(new URL('../../web/public/fonts/share-card/', import.meta.url))
const korean = { name: 'Noto Sans KR', file: 'NotoSansKR-Regular.otf', weight: 400 } as const

/** PNG 签名与 IHDR 中的宽高。 */
function pngSize(png: Uint8Array) {
  expect([...png.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

/** 与 web 默认版式同样结构的最小卡片：两行截断的标题。 */
function card(title: string): ShareCardNode {
  return {
    type: 'div',
    props: {
      style: {
        width: 1200,
        height: 630,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: '64px 72px',
        background: '#ffffff',
        color: '#111111',
        fontFamily: "Inter, 'Noto Sans SC', 'Noto Sans KR'",
      },
      children: [
        {
          type: 'div',
          props: {
            style: {
              display: 'block',
              lineClamp: 2,
              fontSize: 60,
              lineHeight: '74px',
              maxHeight: 148,
              overflow: 'hidden',
            },
            children: title,
          },
        },
        null,
        false,
      ],
    },
  }
}

async function render(title: string, fonts: ShareCardFontPlan) {
  const result = await createNodeShareCardRenderer(fontDir).render({
    version: SHARE_RENDER_VERSION,
    element: card(title),
    fonts,
  })
  if (result.status !== 'ok') throw new Error(`unexpected ${result.status}`)
  return result.png
}

describe('Node 渲染器（真实字体）', () => {
  it('中文标题渲染为 1200×630 PNG，加载 Noto Sans SC 后与缺字时不同', async () => {
    const withCjk = await render('2026 年第三季度用户调研要点', { cjk: true, project: [] })
    expect(pngSize(withCjk)).toEqual({ width: 1200, height: 630 })
    const without = await render('2026 年第三季度用户调研要点', { cjk: false, project: [] })
    expect(Buffer.from(withCjk).equals(Buffer.from(without))).toBe(false)
  }, 30_000)

  it('韩文标题按计划读取项目字体，与缺字时不同', async () => {
    const withFont = await render('자주 묻는 질문: 크레딧, 환불, 개인정보', {
      cjk: false,
      project: [korean],
    })
    expect(pngSize(withFont)).toEqual({ width: 1200, height: 630 })
    const without = await render('자주 묻는 질문: 크레딧, 환불, 개인정보', {
      cjk: false,
      project: [],
    })
    expect(Buffer.from(withFont).equals(Buffer.from(without))).toBe(false)
  }, 30_000)

  it('超长标题仍输出完整尺寸的图片（版式按两行截断）', async () => {
    const title = '面向中小团队的跨部门协作流程梳理：'.repeat(20)
    expect(pngSize(await render(title, { cjk: true, project: [] }))).toEqual({
      width: 1200,
      height: 630,
    })
  }, 30_000)

  it('同一目录复用同一个渲染器实例', () => {
    expect(createNodeShareCardRenderer(fontDir)).toBe(createNodeShareCardRenderer(fontDir))
  })

  it('计划列出的字体文件缺失时渲染失败，不静默输出缺字图片', async () => {
    await expect(
      render('한국어', { cjk: false, project: [{ ...korean, file: 'missing-font.otf' }] }),
    ).rejects.toThrow(/missing-font\.otf/)
  }, 30_000)
})
