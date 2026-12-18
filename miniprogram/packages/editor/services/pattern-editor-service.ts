/**
 * 编辑器绘制与坐标换算服务：把 PatternDraft 画到 2d canvas，并处理屏幕↔格子坐标、视图变换、连通域填充。
 *
 * 职责：提供 drawPatternViewport（按当前缩放/平移只画可见格，性能友好）、
 *       计算适配尺寸 calculateFittedImageSize、缩放锚点 scaleAroundViewportPoint、平移边界 clampViewTranslation、
 *       屏幕触点转格子 screenPointToGridCell、油漆桶 fillConnectedCells；不负责手势状态机（在 editor 页）。
 * 调用方：packages/editor/index.ts（编辑器页）。
 * 关键点：所有绘制用「拼豆圆点」风格（带阴影/高光）；坐标换算以 viewport 中心为原点，scale/translate 描述图片相对中心的位置。
 */
import type { GenerationMode, PatternCell, PatternDraft, PatternSettings } from '../../../models/pattern'
import { buildCoordinateTicks } from './pattern-renderer'
import type { PatternCanvasContext } from './pattern-renderer'

export type { PatternCanvasContext } from './pattern-renderer'

/** 鐭╁舰浣嶇疆涓庡昂瀵革紙CSS 鍍忕礌锛?*/
export interface CanvasRect {
  left: number
  top: number
  width: number
  height: number
}

/** 100% 鐘舵€佷笅锛屽畬鏁存嫾璞嗗浘鍦?viewport 鍐呯殑鍩虹灏哄锛圕SS 鍍忕礌锛?*/
export interface FittedImageSize {
  width: number
  height: number
  cellWidth: number
  cellHeight: number
}

/** 鎷艰眴鍥剧浉瀵?viewport 涓績鐨勮鍥惧彉鎹?*/
export interface ViewTransform {
  scale: number
  translateX: number
  translateY: number
}

/** 鏍煎瓙浣嶇疆 */
export interface GridCell {
  row: number
  column: number
  index: number
}

export interface DraftView {
  id: string
  settings: PatternSettings
  generationMode: GenerationMode
}

export interface EditPatch {
  indexes: number[]
  before: PatternCell[]
  after: PatternCell[]
}

export const EDIT_HISTORY_LIMIT = 20

export function toDraftView(draft: PatternDraft): DraftView {
  return { id: draft.id, settings: draft.settings, generationMode: draft.generationMode }
}

export function applyPatch(cells: PatternCell[], patch: EditPatch, side: 'before' | 'after'): void {
  const values = side === 'before' ? patch.before : patch.after
  patch.indexes.forEach((index, i) => { cells[index] = values[i] })
}

function traceRoundedRect(
  context: PatternCanvasContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2))
  context.beginPath()
  context.arc(x + r, y + r, r, Math.PI, Math.PI * 1.5)
  context.arc(x + width - r, y + r, r, Math.PI * 1.5, Math.PI * 2)
  context.arc(x + width - r, y + height - r, r, 0, Math.PI * 0.5)
  context.arc(x + r, y + height - r, r, Math.PI * 0.5, Math.PI)
  context.closePath?.()
}

/** 鍦ㄥ浐瀹?viewport Canvas 鍐呮寜褰撳墠瑙嗗浘鍙樻崲缁樺埗锛屼粎閬嶅巻鍙 grid cell銆?*/
export function drawPatternViewport(
  context: PatternCanvasContext,
  canvasWidth: number,
  canvasHeight: number,
  board: CanvasRect,
  image: FittedImageSize,
  transform: ViewTransform,
  draft: PatternDraft,
): void {
  const axisWidth = board.left
  const axisHeight = board.top
  context.clearRect?.(0, 0, canvasWidth, canvasHeight)
  const columns = draft.settings.width
  const rows = draft.settings.height
  // 缩放或格子尺寸退化到 <=0 时，下面所有除法都会产出 NaN/Infinity，
  // 进而让循环边界 Math.floor(NaN) 恒为假、整张图静默不画（不报错，最难查的那种）。
  // 与其画出一张空白图让人以为"图纸就是空的"，不如直接返回并保持上一帧。
  if (transform.scale <= 0 || image.cellWidth <= 0 || image.cellHeight <= 0) return
  const cellWidth = image.cellWidth * transform.scale
  const cellHeight = image.cellHeight * transform.scale
  // 图片以中间图纸区域为锚点；四边标尺紧贴可见图纸边界。
  const imageLeft = board.left + board.width / 2 + transform.translateX - image.width * transform.scale / 2
  const imageTop = board.top + board.height / 2 + transform.translateY - image.height * transform.scale / 2
  const imageRight = imageLeft + columns * cellWidth
  const imageBottom = imageTop + rows * cellHeight
  const frameLeft = Math.max(board.left, imageLeft)
  const frameTop = Math.max(board.top, imageTop)
  const frameRight = Math.min(board.left + board.width, imageRight)
  const frameBottom = Math.min(board.top + board.height, imageBottom)
  const frameWidth = frameRight - frameLeft
  const frameHeight = frameBottom - frameTop
  if (frameWidth <= 0 || frameHeight <= 0) return

  const bottomAxisHeight = canvasHeight - board.top - board.height
  const rightAxisWidth = canvasWidth - board.left - board.width
  const outerLeft = frameLeft - axisWidth
  const outerTop = frameTop - axisHeight
  const outerWidth = frameWidth + axisWidth + rightAxisWidth
  const outerHeight = frameHeight + axisHeight + bottomAxisHeight
  const cardRadius = 6

  traceRoundedRect(context, outerLeft, outerTop, outerWidth, outerHeight, cardRadius)
  context.fillStyle = '#ffffff'
  context.fill()

  // 只遍历落在 viewport 内的格子，避免整图重绘（大图缩放时性能关键）
  const firstColumn = Math.max(0, Math.floor((board.left - imageLeft) / cellWidth))
  const lastColumn = Math.min(columns - 1, Math.floor((board.left + board.width - imageLeft) / cellWidth))
  const firstRow = Math.max(0, Math.floor((board.top - imageTop) / cellHeight))
  const lastRow = Math.min(rows - 1, Math.floor((board.top + board.height - imageTop) / cellHeight))
  const radius = Math.min(cellWidth, cellHeight) * 0.44

  context.save()
  context.beginPath()
  context.rect(frameLeft, frameTop, frameWidth, frameHeight)
  context.clip()
  context.fillStyle = '#f7f7f7'
  context.fillRect(imageLeft, imageTop, imageRight - imageLeft, imageBottom - imageTop)
  for (let row = firstRow; row <= lastRow; row++) {
    for (let column = firstColumn; column <= lastColumn; column++) {
      const cell = draft.cells[row * columns + column]
      if (!cell || cell.color === 'transparent') continue
      const centerX = imageLeft + column * cellWidth + cellWidth / 2
      const centerY = imageTop + row * cellHeight + cellHeight / 2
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
      if (radius >= 1.8) {
        context.globalAlpha = 0.34
        context.fillStyle = '#ffffff'
        context.beginPath()
        context.arc(centerX - radius * 0.32, centerY - radius * 0.34, radius * 0.22, 0, Math.PI * 2)
        context.fill()
      }
    }
  }

  const drawGrid = (major: boolean) => {
    context.beginPath()
    for (let column = 0; column <= columns; column += 1) {
      if ((column % 10 === 0) !== major) continue
      const x = imageLeft + column * cellWidth
      context.moveTo(x, imageTop)
      context.lineTo(x, imageBottom)
    }
    for (let row = 0; row <= rows; row += 1) {
      if ((row % 10 === 0) !== major) continue
      const y = imageTop + row * cellHeight
      context.moveTo(imageLeft, y)
      context.lineTo(imageRight, y)
    }
    context.strokeStyle = major ? '#bb747e' : '#d7dce3'
    context.lineWidth = major ? 1 : 0.5
    context.stroke()
  }
  drawGrid(false)
  drawGrid(true)
  context.restore()

  context.globalAlpha = 1
  const getTickLength = (axisSize: number, major: boolean) => (
    major
      ? Math.max(4, Math.min(8, axisSize * 0.28))
      : Math.max(2.5, Math.min(5, axisSize * 0.16))
  )
  const topMajorLen = getTickLength(axisHeight, true)
  const bottomMajorLen = getTickLength(bottomAxisHeight, true)
  const leftMajorLen = getTickLength(axisWidth, true)
  const rightMajorLen = getTickLength(rightAxisWidth, true)
  // 文字放在主刻度线外侧独立区域正中，确保刻度线与数字彻底分离不叠压
  const topLabelY = frameTop - topMajorLen - (axisHeight - topMajorLen) / 2
  const bottomLabelY = frameBottom + bottomMajorLen + (bottomAxisHeight - bottomMajorLen) / 2
  const leftLabelX = frameLeft - leftMajorLen - (axisWidth - leftMajorLen) / 2
  const rightLabelX = frameRight + rightMajorLen + (rightAxisWidth - rightMajorLen) / 2
  const baseFontSize = Math.max(8, Math.min(11, Math.min(axisWidth, axisHeight) * 0.4))
  const rowLabelBand = Math.max(1, Math.min(axisWidth - leftMajorLen, rightAxisWidth - rightMajorLen))
  const rowFontSize = String(rows).length >= 3
    ? Math.max(7, Math.min(baseFontSize, rowLabelBand / 2.05))
    : baseFontSize
  const columnTicks = buildCoordinateTicks(columns, rows, cellWidth)
  const rowTicks = buildCoordinateTicks(rows, columns, cellHeight)
  const visibleLeft = outerLeft
  const visibleRight = outerLeft + outerWidth
  const visibleTop = outerTop
  const visibleBottom = outerTop + outerHeight

  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.save()
  context.beginPath()
  context.rect(frameLeft, outerTop, frameWidth, axisHeight)
  context.rect(frameLeft, frameBottom, frameWidth, bottomAxisHeight)
  context.clip()
  for (const major of [false, true]) {
    context.beginPath()
    const topLength = getTickLength(axisHeight, major)
    const bottomLength = getTickLength(bottomAxisHeight, major)
    columnTicks.forEach((tick) => {
      if (tick.major !== major) return
      const x = imageLeft + (tick.coordinate - 0.5) * cellWidth
      if (x < visibleLeft || x > visibleRight) return
      context.moveTo(x, frameTop - topLength)
      context.lineTo(x, frameTop)
      context.moveTo(x, frameBottom)
      context.lineTo(x, frameBottom + bottomLength)
    })
    context.strokeStyle = major ? '#8391a1' : '#aeb8c4'
    context.lineWidth = major ? 1 : 0.6
    context.stroke()
  }
  context.font = `${baseFontSize}px sans-serif`
  columnTicks.forEach((tick) => {
    if (!tick.label) return
    const x = imageLeft + (tick.coordinate - 0.5) * cellWidth
    if (x < visibleLeft || x > visibleRight) return
    context.fillStyle = tick.major ? '#27313d' : '#5c6876'
    context.fillText(tick.label, x, topLabelY)
    context.fillText(tick.label, x, bottomLabelY)
  })
  context.restore()

  context.save()
  context.beginPath()
  context.rect(outerLeft, frameTop, axisWidth, frameHeight)
  context.rect(frameRight, frameTop, rightAxisWidth, frameHeight)
  context.clip()
  for (const major of [false, true]) {
    context.beginPath()
    const leftLength = getTickLength(axisWidth, major)
    const rightLength = getTickLength(rightAxisWidth, major)
    rowTicks.forEach((tick) => {
      if (tick.major !== major) return
      const y = imageTop + (tick.coordinate - 0.5) * cellHeight
      if (y < visibleTop || y > visibleBottom) return
      context.moveTo(frameLeft - leftLength, y)
      context.lineTo(frameLeft, y)
      context.moveTo(frameRight, y)
      context.lineTo(frameRight + rightLength, y)
    })
    context.strokeStyle = major ? '#8391a1' : '#aeb8c4'
    context.lineWidth = major ? 1 : 0.6
    context.stroke()
  }
  context.font = `${rowFontSize}px sans-serif`
  rowTicks.forEach((tick) => {
    if (!tick.label) return
    const y = imageTop + (tick.coordinate - 0.5) * cellHeight
    if (y < visibleTop || y > visibleBottom) return
    context.fillStyle = tick.major ? '#27313d' : '#5c6876'
    context.fillText(tick.label, leftLabelX, y)
    context.fillText(tick.label, rightLabelX, y)
  })
  context.restore()
  context.textBaseline = 'alphabetic'

  traceRoundedRect(
    context,
    outerLeft + 0.5,
    outerTop + 0.5,
    Math.max(0, outerWidth - 1),
    Math.max(0, outerHeight - 1),
    cardRadius,
  )
  context.strokeStyle = '#eeeeee'
  context.lineWidth = 1
  context.stroke()
}

/**
 * 璁＄畻瀹屾暣鎷艰眴鍥惧湪鍥哄畾 viewport 鍐呯殑 100% 灏哄銆? * 闄愬埗杞撮摵婊?viewport锛屽彟涓€杞存寜缃戞牸姣斾緥瀹屾暣鏄剧ず銆? */
export function calculateFittedImageSize(
  viewportWidth: number,
  viewportHeight: number,
  columns: number,
  rows: number,
): FittedImageSize {
  if (viewportWidth <= 0 || viewportHeight <= 0 || columns <= 0 || rows <= 0) {
    return { width: 0, height: 0, cellWidth: 0, cellHeight: 0 }
  }
  const cellSize = Math.min(viewportWidth / columns, viewportHeight / rows)
  return {
    width: cellSize * columns,
    height: cellSize * rows,
    cellWidth: cellSize,
    cellHeight: cellSize,
  }
}

/**
 * 浠?viewport 鍐呯殑鎸囧畾鐐逛负閿氱偣璁＄畻缂╂斁鍚庣殑骞崇Щ閲忋€? * 缂╂斁鍓嶉敋鐐瑰搴旂殑鍥剧墖鍧愭爣锛屽湪缂╂斁鍚庝粛钀藉湪鍚屼竴涓墜鎸囦綅缃€? */
export function scaleAroundViewportPoint(
  transform: ViewTransform,
  nextScale: number,
  anchorX: number,
  anchorY: number,
  viewportWidth: number,
  viewportHeight: number,
): ViewTransform {
  if (transform.scale <= 0 || nextScale <= 0) return transform
  const imageOffsetX = (anchorX - viewportWidth / 2 - transform.translateX) / transform.scale
  const imageOffsetY = (anchorY - viewportHeight / 2 - transform.translateY) / transform.scale
  return {
    scale: nextScale,
    translateX: anchorX - viewportWidth / 2 - imageOffsetX * nextScale,
    translateY: anchorY - viewportHeight / 2 - imageOffsetY * nextScale,
  }
}

/** 由一次双指手势求出锚点缩放与中点平移后的视图，并限制可移动范围。 */
export function transformFromPinch(
  start: ViewTransform,
  startDistance: number,
  currentDistance: number,
  startMidX: number,
  startMidY: number,
  currentMidX: number,
  currentMidY: number,
  viewport: CanvasRect,
  minScale: number,
  maxScale: number,
  image: FittedImageSize,
): ViewTransform {
  if (startDistance <= 0 || currentDistance <= 0) return start
  const scale = Math.min(maxScale, Math.max(minScale, start.scale * currentDistance / startDistance))
  const anchored = scaleAroundViewportPoint(
    start,
    scale,
    startMidX,
    startMidY,
    viewport.width,
    viewport.height,
  )
  const translation = clampViewTranslation(
    anchored.translateX + currentMidX - startMidX,
    anchored.translateY + currentMidY - startMidY,
    scale,
    viewport.width,
    viewport.height,
    image,
  )
  return { scale, translateX: translation.x, translateY: translation.y }
}

/**
 * 闄愬埗鍥剧墖骞崇Щ鑼冨洿銆?00% 鏃堕攣瀹氬眳涓紱鏀惧ぇ鍚庡厑璁告渶澶栦晶 cell 鐨勪腑蹇? * 绉诲姩鍒?viewport 涓績锛屾弧瓒冲洓瑙掑尯鍩熷彲灞呬腑鏌ョ湅锛屽悓鏃剁姝㈠浘鐗囨棤闄愮Щ鍑恒€? */
export function clampViewTranslation(
  translateX: number,
  translateY: number,
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
  image: FittedImageSize,
): { x: number; y: number } {
  if (
    scale <= 1
    || viewportWidth <= 0
    || viewportHeight <= 0
    || image.width <= 0
    || image.height <= 0
  ) {
    return { x: 0, y: 0 }
  }
  const maxX = Math.max(0, (image.width - image.cellWidth) * scale / 2)
  const maxY = Math.max(0, (image.height - image.cellHeight) * scale / 2)
  return {
    x: Math.min(maxX, Math.max(-maxX, translateX)),
    y: Math.min(maxY, Math.max(-maxY, translateY)),
  }
}

/**
 * 灏嗗睆骞曡Е鐐瑰潗鏍囪浆鎹负鏍煎瓙鍧愭爣锛堝叕鍏卞嚱鏁帮紝渚涙墍鏈夊伐鍏峰鐢級
 * @param touchClientX  touch.clientX
 * @param touchClientY  touch.clientY
 * @param viewportRect 鍥哄畾缂栬緫宸ヤ綔鍖哄湪灞忓箷涓婄殑浣嶇疆
 * @param image        100% 鐘舵€佷笅鐨勫畬鏁村浘鐗囧昂瀵? * @param transform    褰撳墠 scale 涓?translate
 * @param draft         褰撳墠鑽夌
 * @returns GridCell 鎴?null锛堣秴鍑虹敾甯冭寖鍥达級
 */
export function screenPointToGridCell(
  touchClientX: number,
  touchClientY: number,
  viewportRect: CanvasRect,
  image: FittedImageSize,
  transform: ViewTransform,
  draft: PatternDraft,
): GridCell | null {
  if (transform.scale <= 0 || image.cellWidth <= 0 || image.cellHeight <= 0) return null
  const localX = touchClientX - viewportRect.left
  const localY = touchClientY - viewportRect.top
  if (localX < 0 || localX >= viewportRect.width || localY < 0 || localY >= viewportRect.height) {
    return null
  }
  // 反向套用 scale/translate，把屏幕坐标换算回 100% 图片下的像素坐标
  const imageX = (
    (localX - viewportRect.width / 2 - transform.translateX) / transform.scale
    + image.width / 2
  )
  const imageY = (
    (localY - viewportRect.height / 2 - transform.translateY) / transform.scale
    + image.height / 2
  )
  if (imageX < 0 || imageX >= image.width || imageY < 0 || imageY >= image.height) {
    return null
  }
  const column = Math.floor(imageX / image.cellWidth)
  const row = Math.floor(imageY / image.cellHeight)
  if (column < 0 || column >= draft.settings.width || row < 0 || row >= draft.settings.height) {
    return null
  }
  return { row, column, index: row * draft.settings.width + column }
}

/** 一次填充中被替换掉的格子：下标 + 替换前的颜色，供撤销栈做增量回滚。 */
export interface CellReplacement {
  index: number
  before: PatternCell
}

/**
 * 油漆桶/连通域填充：从 startIndex 出发，把 4 邻接且与 target 同色的整片区域替换为 replacement。
 * 原地修改 cells；用 visited 集合防止回环死循环。
 * @param cells 网格数组（行优先）
 * @param startIndex 起点格子索引
 * @param width/height 网格尺寸
 * @param target 被填充的目标色（匹配条件）
 * @param replacement 替换成的新色（直接放入数组，PatternCell 一律整体替换、不原地改字段）
 * @returns 被替换的格子（下标 + 旧值），供调用方生成撤销用的增量记录；一格都没换到时为空数组
 */
export function fillConnectedCells(
  cells: PatternCell[],
  startIndex: number,
  width: number,
  height: number,
  target: PatternCell,
  replacement: PatternCell,
): CellReplacement[] {
  const replaced: CellReplacement[] = []
  const queue = [startIndex]
  const visited = new Set<number>()
  while (queue.length > 0) {
    const index = queue.pop()
    if (index === undefined || visited.has(index)) continue
    visited.add(index)
    const cell = cells[index]
    if (!cell || !sameCell(cell, target)) continue
    replaced.push({ index, before: cell })
    cells[index] = replacement
    // 把上下左右 4 邻接格子入队，下一轮继续扩散
    const column = index % width
    const row = Math.floor(index / width)
    if (column > 0) queue.push(index - 1)
    if (column + 1 < width) queue.push(index + 1)
    if (row > 0) queue.push(index - width)
    if (row + 1 < height) queue.push(index + width)
  }
  return replaced
}

/** 判断两格是否为同一颜色（同时比 color 与 colorCode）。 */
export function sameCell(left: PatternCell, right: PatternCell): boolean {
  return left.color === right.color && left.colorCode === right.colorCode
}
