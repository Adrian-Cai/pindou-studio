/**
 * 拼豆图画布渲染：把 PatternDraft 绘制为带阴影与高光的圆点网格。
 *
 * 单一来源放在 editor 分包：主包自身不使用它，留在主包会触发
 * 「主包内不应存在主包未使用的 JS 文件」告警并白占主包体积。
 * 调用方：editor 分包（pattern-editor-service，封面绘制）与
 *         ai-generation 分包（require.async 分包异步化按需加载，失败走页面内 patternRenderError 兜底）。
 * 只负责绘制，不负责画布查询、导出或交互。
 */
import type { PatternDraft } from '../../../models/pattern'

/** 2d canvas 上下文的最小子集（绘制拼豆点所需 API）。 */
export interface PatternCanvasContext {
  fillStyle: string
  globalAlpha: number
  strokeStyle: string
  lineWidth: number
  font: string
  textAlign: 'left' | 'right' | 'center' | 'start' | 'end'
  textBaseline: 'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom'
  scale(x: number, y: number): void
  translate(x: number, y: number): void
  save(): void
  restore(): void
  rect(x: number, y: number, width: number, height: number): void
  clip(): void
  fillRect(x: number, y: number, width: number, height: number): void
  clearRect?(x: number, y: number, width: number, height: number): void
  beginPath(): void
  closePath?(): void
  moveTo(x: number, y: number): void
  lineTo(x: number, y: number): void
  stroke(): void
  fillText(text: string, x: number, y: number): void
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void
  fill(): void
}

const COORDINATE_LABEL_STEPS = [1, 2, 5, 10, 20] as const

export interface CoordinateTick {
  coordinate: number
  position: string
  label: string
  major: boolean
}

function getMinCoordinateLabelGap(count: number): number {
  // 8~9px 字号下每个数字约占 6px，额外留白避免相邻坐标数字贴边或重叠
  return Math.max(16, String(count).length * 6 + 4)
}

/**
 * 按当前单格屏幕像素计算不重叠的最小坐标步长（在 [1, 2, 5, 10, 20] 中选择）。
 * 未传入 cellSizePx 时返回 1（如高清导出图需逐格完整标注）。
 */
export function resolveCoordinateStep(size: number, cellSizePx?: number): number {
  if (!cellSizePx || cellSizePx <= 0) return 1
  const count = Math.max(1, Math.floor(size))
  const minLabelGap = getMinCoordinateLabelGap(count)
  return COORDINATE_LABEL_STEPS.find((step) => step * cellSizePx >= minLabelGap)
    ?? COORDINATE_LABEL_STEPS[COORDINATE_LABEL_STEPS.length - 1]
}

/**
 * 按 1 起算生成行列编号刻度；传入单格屏幕像素 cellSizePx 时启用分级标尺，
 * 避免小格或未放大状态下坐标数字密集重叠。
 */
export function buildCoordinateTicks(
  size: number,
  otherSize: number,
  cellSizePx?: number,
): CoordinateTick[] {
  const count = Math.max(1, Math.floor(size))
  const crossCount = Math.max(1, Math.floor(otherSize))
  const extent = Math.min(count, crossCount) / count
  const offset = (1 - extent) / 2
  const validCellPx = cellSizePx && cellSizePx > 0 ? cellSizePx : 0
  const step = resolveCoordinateStep(count, validCellPx)
  const minLabelGap = getMinCoordinateLabelGap(count)
  // 首尾数字仅在与相邻主刻度间距足够时显示，防止 1 与 2、60 与 62 这类边界叠字
  const showFirstLabel = step === 1 || step > count || (step - 1) * validCellPx >= minLabelGap
  const lastAnchor = Math.floor(count / step) * step || (showFirstLabel ? 1 : 0)
  const showLastLabel = step === 1 || (count - lastAnchor) * validCellPx >= minLabelGap
  // 单格小于 6px 时收起逐格细刻度，只保留关键刻度线以降噪并减少渲染节点
  const tickStep = validCellPx > 0 && validCellPx < 6 ? Math.min(step, 5) : 1

  const ticks: CoordinateTick[] = []
  for (let index = 0; index < count; index += 1) {
    const coordinate = index + 1
    const hasLabel = step === 1
      || coordinate % step === 0
      || (coordinate === 1 && showFirstLabel)
      || (coordinate === count && showLastLabel)
    const hasTick = tickStep === 1
      || hasLabel
      || coordinate % tickStep === 0
    if (!hasTick) continue
    const position = offset + ((index + 0.5) / count) * extent
    ticks.push({
      coordinate,
      position: `${position * 100}%`,
      label: hasLabel ? String(coordinate) : '',
      major: (coordinate === 1 && showFirstLabel) || coordinate % 10 === 0,
    })
  }
  return ticks
}

/**
 * 把整张图纸按「拼豆圆点」风格绘制到 canvas。
 * @param context 2d canvas 上下文
 * @param canvasWidth/canvasHeight 画布尺寸（CSS px）
 * @param draft 图纸草稿
 * @param preserveAspectRatio 是否保持网格比例并居中绘制
 */
export function drawPatternOnCanvas(
  context: PatternCanvasContext,
  canvasWidth: number,
  canvasHeight: number,
  draft: PatternDraft,
  preserveAspectRatio = false,
): void {
  context.fillStyle = '#f7f7f7'
  context.fillRect(0, 0, canvasWidth, canvasHeight)
  const columns = draft.settings.width
  const rows = draft.settings.height
  const fittedCellSize = Math.min(canvasWidth / columns, canvasHeight / rows)
  const cellWidth = preserveAspectRatio ? fittedCellSize : canvasWidth / columns
  const cellHeight = preserveAspectRatio ? fittedCellSize : canvasHeight / rows
  const offsetX = preserveAspectRatio ? (canvasWidth - cellWidth * columns) / 2 : 0
  const offsetY = preserveAspectRatio ? (canvasHeight - cellHeight * rows) / 2 : 0
  // 圆点半径取格宽高较小者的 0.44，留出格间缝隙
  const radius = Math.min(cellWidth, cellHeight) * 0.44

  draft.cells.forEach((cell, index) => {
    if (cell.color === 'transparent') return
    const column = index % columns
    const row = Math.floor(index / columns)
    const centerX = offsetX + column * cellWidth + cellWidth / 2
    const centerY = offsetY + row * cellHeight + cellHeight / 2
    // 先画一层半透明黑色作为右下阴影，制造立体感
    context.globalAlpha = 0.18
    context.fillStyle = '#000000'
    context.beginPath()
    context.arc(centerX + cellWidth * 0.06, centerY + cellHeight * 0.08, radius, 0, Math.PI * 2)
    context.fill()
    context.globalAlpha = 1
    context.fillStyle = cell.color
    context.beginPath()
    context.arc(centerX, centerY, radius, 0, Math.PI * 2)
    context.fill()
    // 圆点够大时再点一个白色高光，增强拼豆质感
    if (radius >= 1.8) {
      context.globalAlpha = 0.34
      context.fillStyle = '#ffffff'
      context.beginPath()
      context.arc(centerX - radius * 0.32, centerY - radius * 0.34, radius * 0.22, 0, Math.PI * 2)
      context.fill()
    }
  })
  context.globalAlpha = 1

  context.save()
  context.beginPath()
  context.rect(offsetX, offsetY, cellWidth * columns, cellHeight * rows)
  context.clip()
  context.beginPath()
  for (let column = 0; column <= columns; column += 1) {
    const x = offsetX + column * cellWidth
    context.moveTo(x, offsetY)
    context.lineTo(x, offsetY + cellHeight * rows)
  }
  for (let row = 0; row <= rows; row += 1) {
    const y = offsetY + row * cellHeight
    context.moveTo(offsetX, y)
    context.lineTo(offsetX + cellWidth * columns, y)
  }
  context.strokeStyle = '#d7dce3'
  context.lineWidth = 0.5
  context.stroke()

  context.beginPath()
  for (let column = 0; column <= columns; column += 10) {
    const x = offsetX + column * cellWidth
    context.moveTo(x, offsetY)
    context.lineTo(x, offsetY + cellHeight * rows)
  }
  for (let row = 0; row <= rows; row += 10) {
    const y = offsetY + row * cellHeight
    context.moveTo(offsetX, y)
    context.lineTo(offsetX + cellWidth * columns, y)
  }
  context.strokeStyle = '#bb747e'
  context.lineWidth = 1
  context.stroke()
  context.restore()
}
