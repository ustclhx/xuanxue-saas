import type { ZiweiChart, ZiweiPalace } from '@xuanxue/bazi/ziwei'
import { m } from '../../../paraglide/messages.js'
import { BRANCH_HANZI, formatDateTime, STEM_HANZI } from '../bazi/glyphs.ts'
import {
  BRIGHTNESS_LABEL,
  CLASS_LABEL,
  label,
  MUTAGEN_LABEL,
  PALACE_LABEL,
  STAR_LABEL,
} from '../bazi/ziwei-labels.ts'
import { ChartBox, ChartFrame, ChartText } from './chart-frame.tsx'
import { type ChartColors, chartColors } from './colors.ts'
import { estimateTextWidth } from './layout/pillars.ts'
import {
  flowItems,
  layoutZiwei,
  ZIWEI_VARIANTS,
  type ZiweiMetrics,
  type ZiweiPalaceCell,
  type ZiweiVariant,
} from './layout/ziwei.ts'

// 紫微十二宫盘图形（openspec redesign-home-chart-visuals tasks 5.1）：宫内上方列主星（亮度、四化），
// 下方为宫名与宫干支；命宫朱砂粗框并标「命宮」，身宫标「身宮」；中宫只写五行局、排盘时间与命身宫位置，不含姓名。
// 手机与平板为整盘等比缩放的 compact 版（「紫微盘手机版」画布：整盘缩放 + 宫位列表），lg 以上为 wide 版；
// 完整内容见图形下方的宫位列表。

type OkChart = Extract<ZiweiChart, { status: 'ok' }>

function Tag({
  x,
  y,
  text,
  fill,
  color,
  v,
}: {
  x: number
  y: number
  text: string
  fill: string
  color: string
  v: ZiweiMetrics
}) {
  const width = tagWidth(text, v)
  return (
    <>
      <ChartBox
        box={{ x, y: y - v.small, width, height: v.small + v.tagPad + 1 }}
        fill={fill}
        radius={v.tagPad}
      />
      <ChartText x={x + v.tagPad} y={y - 2} color={color} size={v.small}>
        {text}
      </ChartText>
    </>
  )
}

const tagWidth = (text: string, v: ZiweiMetrics) => estimateTextWidth(text, v.small) + v.tagPad * 2

/** 星名与亮度的间隔。英文是两个单词，隔开约一个空格的宽度；汉字、韩文字身自带留白，用原来的窄间隔 */
const starGap = (name: string, v: ZiweiMetrics) =>
  /[a-z]/i.test(name) ? v.small / 2 : v.tagPad / 2

/**
 * 宫内文字的位置：星名、亮度、四化依次排开，放不下时后面的换到下一行（英文的星名与亮度是拼音和单词，
 * 手机版一格放不下）；命宫、身宫标签同理。汉字与韩文一行放得下，位置与格高不变。
 */
function palaceContent(palace: ZiweiPalace, tags: readonly string[], v: ZiweiMetrics) {
  const available = v.size.width / 4 - v.pad * 2
  let y = v.pad + v.star
  let wrapped = false
  const stars = palace.majorStars.map((star, index) => {
    if (index > 0) y += v.star + v.lineGap
    const name = STAR_LABEL[star.star]()
    const brightness = star.brightness ? label(BRIGHTNESS_LABEL, star.brightness) : ''
    const mutagen = star.mutagen ? MUTAGEN_LABEL[star.mutagen]() : ''
    const [, brightnessAt, mutagenAt] = flowItems(
      [
        estimateTextWidth(name, v.star),
        brightness ? estimateTextWidth(brightness, v.small) : 0,
        mutagen ? tagWidth(mutagen, v) : 0,
      ],
      available,
      starGap(name, v),
    )
    const top = y
    const lineY = (line: number) => top + line * (v.small + v.lineGap)
    const placed = {
      key: star.star,
      name,
      y,
      brightness: brightness && {
        text: brightness,
        x: brightnessAt?.x ?? 0,
        y: lineY(brightnessAt?.line ?? 0),
      },
      mutagen: mutagen && {
        text: mutagen,
        x: mutagenAt?.x ?? 0,
        y: lineY(mutagenAt?.line ?? 0),
      },
    }
    y = Math.max(
      y,
      placed.brightness ? placed.brightness.y : 0,
      placed.mutagen ? placed.mutagen.y : 0,
    )
    if (y > top) wrapped = true
    return placed
  })
  const tagsAt = flowItems(
    tags.map((text) => tagWidth(text, v)),
    available,
    v.tagPad * 2,
  )
  const tagLines = (tagsAt.at(-1)?.line ?? -1) + 1
  if (tagLines > 1) wrapped = true
  const tagLine = v.small + v.tagPad * 2
  return {
    stars,
    /** 从宫名往上数：最后一行标签紧贴宫名 */
    tags: tags.map((text, index) => ({
      text,
      x: tagsAt[index]?.x ?? 0,
      up: (tagLines - 1 - (tagsAt[index]?.line ?? 0)) * tagLine,
    })),
    wrapped,
    height: y + v.lineGap + tagLines * tagLine + v.name + v.pad,
  }
}

function PalaceCell({
  cell,
  content,
  wrapped,
  colors,
  v,
}: {
  cell: ZiweiPalaceCell
  content: ReturnType<typeof palaceContent>
  wrapped: boolean
  colors: ChartColors
  v: ZiweiMetrics
}) {
  const { box, palace, isSoul, isBody } = cell
  const left = box.x + v.pad
  const bottom = box.y + box.height - v.pad
  return (
    <g data-palace={palace.key} data-soul={isSoul || undefined} data-body={isBody || undefined}>
      <ChartBox box={box} fill={colors.surface} stroke={colors.line} />
      {content.stars.length === 0 ? (
        <ChartText x={left} y={box.y + v.pad + v.star} color={colors.inkSubtle} size={v.small}>
          {m.bazi_ziwei_empty()}
        </ChartText>
      ) : (
        content.stars.map(({ key, name, y, brightness, mutagen }) => (
          <g key={key}>
            <ChartText x={left} y={box.y + y} color={colors.accentInk} size={v.star} font="heading">
              {name}
              {brightness && (
                <tspan
                  {...(brightness.y > y
                    ? { x: left, y: box.y + brightness.y }
                    : { dx: starGap(name, v) })}
                  style={{ fill: colors.inkSubtle, fontSize: v.small }}
                >
                  {brightness.text}
                </tspan>
              )}
            </ChartText>
            {mutagen && (
              <Tag
                x={left + mutagen.x}
                y={box.y + mutagen.y}
                text={mutagen.text}
                fill={colors.surface2}
                color={colors.accentInk}
                v={v}
              />
            )}
          </g>
        ))
      )}
      {content.tags.map(({ text, x, up }, index) => {
        const soul = isSoul && index === 0
        return (
          <Tag
            key={text}
            x={left + x}
            y={bottom - v.name - v.tagPad * 2 - up}
            text={text}
            fill={soul ? colors.accent : colors.inverse}
            color={soul ? colors.onAccent : colors.onInverse}
            v={v}
          />
        )
      })}
      <ChartText
        x={left}
        y={bottom}
        color={colors.ink}
        // 拼写的宫名与右侧干支同在一行，用最小字号才不相接
        size={wrapped ? v.small : v.name}
        weight={600}
      >
        {PALACE_LABEL[palace.key]()}
      </ChartText>
      <ChartText
        x={box.x + box.width - v.pad}
        y={bottom}
        color={colors.inkSubtle}
        size={v.small}
        textAnchor="end"
        font="heading"
      >
        {STEM_HANZI[palace.stem]}
        {BRANCH_HANZI[palace.branch]}
      </ChartText>
    </g>
  )
}

/** 中宫与读屏摘要共用：「水二局 · 命宮在巳 · 身宮在申」 */
export function ziweiCenterText(chart: OkChart): string {
  return m.bazi_ziwei_center({
    class: label(CLASS_LABEL, chart.fiveElementsClass),
    soul: BRANCH_HANZI[chart.soulPalaceBranch],
    body: BRANCH_HANZI[chart.bodyPalaceBranch],
  })
}

/** compact 与 wide 两张图同时输出，按断点只显示一张（隐藏的一张为 display:none，不进入读屏） */
export function ZiweiChartGraphic({
  chart,
  colors,
}: {
  chart: OkChart
  colors?: Partial<ChartColors> | undefined
}) {
  return (
    <>
      <ZiweiBoard chart={chart} colors={colors} variant="compact" className="max-w-3xl lg:hidden" />
      <ZiweiBoard
        chart={chart}
        colors={colors}
        variant="wide"
        className="hidden max-w-4xl lg:block"
      />
    </>
  )
}

export function ZiweiBoard({
  chart,
  colors: overrides,
  variant,
  className,
}: {
  chart: OkChart
  colors?: Partial<ChartColors> | undefined
  variant: ZiweiVariant
  className?: string | undefined
}) {
  const colors = chartColors(overrides)
  const v = ZIWEI_VARIANTS[variant]
  const contents = chart.palaces.map((palace) =>
    palaceContent(
      palace,
      [
        palace.branch === chart.soulPalaceBranch && m.bazi_ziwei_soul(),
        palace.branch === chart.bodyPalaceBranch && m.bazi_ziwei_body(),
      ].filter((text) => text !== false),
      v,
    ),
  )
  const wrapped = contents.some((content) => content.wrapped)
  const layout = layoutZiwei(
    chart.palaces,
    chart.soulPalaceBranch,
    chart.bodyPalaceBranch,
    variant,
    Math.max(...contents.map((content) => content.height)),
  )
  const soul = layout.cells.find((cell) => cell.isSoul)
  const cx = layout.center.x + layout.center.width / 2
  const cy = layout.center.y + layout.center.height / 2
  const line = v.small * 1.6
  const palaces = m.chart_ziwei_center_palaces({
    soul: BRANCH_HANZI[chart.soulPalaceBranch],
    body: BRANCH_HANZI[chart.bodyPalaceBranch],
  })
  // 中宫放不下一行时在「·」处分成两行
  const palaceLines =
    estimateTextWidth(palaces, v.small) > layout.center.width - v.pad * 2
      ? palaces.split(' · ')
      : [palaces]
  return (
    <ChartFrame
      name="ziwei-palaces"
      size={layout.size}
      title={m.chart_ziwei_title({ center: ziweiCenterText(chart) })}
      description={m.chart_ziwei_equivalent_hint()}
      className={className}
    >
      {layout.cells.map((cell, index) => {
        const content = contents[index]
        return (
          content && (
            <PalaceCell
              key={cell.palace.key}
              cell={cell}
              content={content}
              wrapped={wrapped}
              colors={colors}
              v={v}
            />
          )
        )
      })}
      <ChartBox box={layout.center} fill={colors.surface2} stroke={colors.line} />
      <ChartText
        x={cx}
        y={cy - line}
        color={colors.ink}
        size={v.title}
        font="heading"
        textAnchor="middle"
      >
        {label(CLASS_LABEL, chart.fiveElementsClass)}
      </ChartText>
      <ChartText
        x={cx}
        y={cy + v.small * 0.5}
        color={colors.inkMuted}
        size={v.small}
        textAnchor="middle"
        // 出生时间：分享图未勾选「显示出生日期」时据此移除（share-card/chart-markup.ts）
        data-birth=""
      >
        {formatDateTime(chart.used)}
      </ChartText>
      {palaceLines.map((text, index) => (
        <ChartText
          key={text}
          x={cx}
          y={cy + v.small * 0.5 + line * (index + 1)}
          color={colors.inkMuted}
          size={v.small}
          textAnchor="middle"
        >
          {text}
        </ChartText>
      ))}
      {/* 命宫粗框最后绘制，避免被相邻宫位的细线覆盖 */}
      {soul && (
        <ChartBox
          box={{
            x: soul.box.x + v.soulStroke / 2,
            y: soul.box.y + v.soulStroke / 2,
            width: soul.box.width - v.soulStroke,
            height: soul.box.height - v.soulStroke,
          }}
          stroke={colors.accent}
          strokeWidth={v.soulStroke}
        />
      )}
    </ChartFrame>
  )
}
