const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const typescript = require('typescript')

require.extensions['.ts'] = (module, filename) => {
  const source = readFileSync(filename, 'utf8')
  module._compile(typescript.transpile(source, {
    module: typescript.ModuleKind.CommonJS,
    target: typescript.ScriptTarget.ES2020,
  }), filename)
}

const renderer = require('../../miniprogram/packages/editor/services/pattern-renderer.ts')
const editor = require('../../miniprogram/packages/editor/services/pattern-editor-service.ts')
const labelsDrawn = []
const segmentsDrawn = []
let currentPoint = null
const context = {
  fillStyle: '',
  globalAlpha: 1,
  strokeStyle: '',
  lineWidth: 1,
  font: '',
  textAlign: 'left',
  textBaseline: 'alphabetic',
  save() {}, restore() {}, rect() {}, clip() {}, fillRect() {}, clearRect() {}, beginPath() {}, closePath() {},
  moveTo(x, y) { currentPoint = { x, y } },
  lineTo(x, y) {
    if (currentPoint) segmentsDrawn.push({ x1: currentPoint.x, y1: currentPoint.y, x2: x, y2: y, strokeStyle: this.strokeStyle })
    currentPoint = { x, y }
  },
  stroke() {}, arc() {}, fill() {},
  fillText(text, x, y) { labelsDrawn.push({ text, x, y }) },
}

for (const [size, otherSize] of [[1, 1], [7, 3], [20, 10], [23, 12], [32, 48], [48, 32], [158, 156]]) {
  const labels = renderer.buildCoordinateTicks(size, otherSize).map((tick) => Number(tick.label))
  assert.deepEqual(labels, Array.from({ length: size }, (_, index) => index + 1))
}
const tenthTick = renderer.buildCoordinateTicks(12, 12)[9]
assert.deepEqual({ coordinate: tenthTick.coordinate, label: tenthTick.label, major: tenthTick.major }, { coordinate: 10, label: '10', major: true })

// 验证动态步长按单格屏幕像素在 [1, 2, 5, 10, 20] 中切换
assert.equal(renderer.resolveCoordinateStep(64), 1)
assert.equal(renderer.resolveCoordinateStep(64, 18), 1)
assert.equal(renderer.resolveCoordinateStep(64, 9), 2)
assert.equal(renderer.resolveCoordinateStep(64, 4.7), 5)
assert.equal(renderer.resolveCoordinateStep(100, 3), 10)
assert.equal(renderer.resolveCoordinateStep(158, 1.9), 20)

// 64x64 @ ~4.7px/格（手机 100% 视角）：步长 5、首尾 1/64 间距充足保留、刻度降噪
const dense64Ticks = renderer.buildCoordinateTicks(64, 64, 4.7)
assert.deepEqual(
  dense64Ticks.filter((tick) => tick.label).map((tick) => Number(tick.label)),
  [1, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 64],
)
assert.equal(dense64Ticks.length, 14)

// 更窄屏幕（3.5px/格）下 1 与 5、60 与 64 间距不足 16px，自动隐藏首尾防止叠字且不留无字孤立刻度
const narrow64Ticks = renderer.buildCoordinateTicks(64, 64, 3.5)
assert.deepEqual(
  narrow64Ticks.filter((tick) => tick.label).map((tick) => Number(tick.label)),
  [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60],
)
assert.deepEqual(
  narrow64Ticks.map((tick) => tick.coordinate),
  [5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60],
)

// 96x96 @ 3.33px/格：不产生 1 号无字长线或紧贴 95 的 96 号双竖线
const ticks96 = renderer.buildCoordinateTicks(96, 96, 320 / 96)
assert.equal(ticks96[0].coordinate, 5)
assert.equal(ticks96[ticks96.length - 1].coordinate, 95)

// 32x32 在 100%（10px/格 -> 步长 2）与 200%（20px/格 -> 步长 1）下自适应切换且刻度与文字分离
const draft = { settings: { width: 32, height: 32 }, cells: Array(1024).fill({ color: 'transparent' }) }
const board = { left: 44, top: 44, width: 320, height: 320 }
const fitted = editor.calculateFittedImageSize(board.width, board.height, 32, 32)
editor.drawPatternViewport(context, 408, 408, board, fitted, { scale: 1, translateX: 0, translateY: 0 }, draft)
const topLabelsAt1x = labelsDrawn.filter((item) => item.y === 18).map((item) => Number(item.text))
assert.deepEqual(topLabelsAt1x, Array.from({ length: 16 }, (_, index) => (index + 1) * 2))
const baseLabel = labelsDrawn.find((item) => item.text === '10' && item.y === 18)
labelsDrawn.length = 0
editor.drawPatternViewport(context, 408, 408, board, fitted, { scale: 2, translateX: 7, translateY: 5 }, draft)
const topLabelsAt2x = labelsDrawn.filter((item) => item.y === 18).map((item) => Number(item.text))
assert(topLabelsAt2x.includes(10) && topLabelsAt2x.includes(11) && topLabelsAt2x.includes(12))
const transformedColumn = labelsDrawn.find((item) => item.text === '10' && item.y === 18)
const transformedRow = labelsDrawn.find((item) => item.text === '10' && item.x === 18)
assert.equal(baseLabel.x, 139)
assert.equal(transformedColumn.x, 81)
assert.equal(transformedRow.y, 79)

// 非正方形工作区（竖屏高画布）下，Y 轴坐标与网格线均限制在图纸实际范围内，不画进上下留白
labelsDrawn.length = 0
segmentsDrawn.length = 0
const draft64 = { settings: { width: 64, height: 64 }, cells: Array(4096).fill({ color: 'transparent' }) }
const tallBoard = { left: 22, top: 22, width: 320, height: 420 }
const fitted64 = editor.calculateFittedImageSize(tallBoard.width, tallBoard.height, 64, 64)
editor.drawPatternViewport(context, 364, 464, tallBoard, fitted64, { scale: 1, translateX: 0, translateY: 0 }, draft64)
const firstRowLabel = labelsDrawn.find((item) => item.text === '1' && item.x < tallBoard.left)
const expectedImageTop = tallBoard.top + (tallBoard.height - fitted64.height) / 2
const expectedImageBottom = expectedImageTop + fitted64.height
assert.equal(firstRowLabel.y, expectedImageTop + fitted64.cellHeight / 2)
// 刻度线最长仅占外轴 28%（约 6.16px），文字中心位于外侧独立区域，与刻度线无重叠
assert(firstRowLabel.x < tallBoard.left - Math.max(4, Math.min(8, tallBoard.left * 0.28)))
// 竖向网格线仅覆盖图纸高度，不得延伸到 board.top / board.top + board.height 的留白区
const verticalGridLines = segmentsDrawn.filter((seg) => seg.x1 === seg.x2 && seg.y1 !== seg.y2 && seg.y2 - seg.y1 > 50)
assert(verticalGridLines.length > 0)
assert(verticalGridLines.every((seg) => seg.y1 === expectedImageTop && seg.y2 === expectedImageBottom))
// 上下标尺刻度线段与数字应紧贴 expectedImageTop / expectedImageBottom，而不是悬停在 tallBoard 边缘
const topTicks1x = segmentsDrawn.filter((seg) => seg.x1 === seg.x2 && seg.y2 === expectedImageTop)
const bottomTicks1x = segmentsDrawn.filter((seg) => seg.x1 === seg.x2 && seg.y1 === expectedImageBottom)
assert(topTicks1x.length > 0 && bottomTicks1x.length > 0)
assert(!segmentsDrawn.some((seg) => seg.x1 === seg.x2 && (seg.y2 === tallBoard.top || seg.y1 === tallBoard.top + tallBoard.height)))
const topColumnLabel1x = labelsDrawn.find((item) => item.text === '10' && item.y < expectedImageTop)
const bottomColumnLabel1x = labelsDrawn.find((item) => item.text === '10' && item.y > expectedImageBottom)
assert(topColumnLabel1x && topColumnLabel1x.y > expectedImageTop - tallBoard.top && topColumnLabel1x.y < expectedImageTop)
assert(bottomColumnLabel1x && bottomColumnLabel1x.y > expectedImageBottom && bottomColumnLabel1x.y < expectedImageBottom + tallBoard.top)

// 竖长图纸（32x64）在正方形工作区内 1x 状态下，左右标尺紧贴 expectedImageLeft / expectedImageRight
labelsDrawn.length = 0
segmentsDrawn.length = 0
const portraitDraft = { settings: { width: 32, height: 64 }, cells: Array(2048).fill({ color: 'transparent' }) }
const squareBoard = { left: 22, top: 22, width: 320, height: 320 }
const fittedPortrait = editor.calculateFittedImageSize(squareBoard.width, squareBoard.height, 32, 64)
editor.drawPatternViewport(context, 364, 364, squareBoard, fittedPortrait, { scale: 1, translateX: 0, translateY: 0 }, portraitDraft)
const expectedImageLeft = squareBoard.left + (squareBoard.width - fittedPortrait.width) / 2
const expectedImageRight = expectedImageLeft + fittedPortrait.width
const leftTicks = segmentsDrawn.filter((seg) => seg.y1 === seg.y2 && seg.x2 === expectedImageLeft)
const rightTicks = segmentsDrawn.filter((seg) => seg.y1 === seg.y2 && seg.x1 === expectedImageRight)
assert(leftTicks.length > 0 && rightTicks.length > 0)
const leftRowLabel = labelsDrawn.find((item) => item.text === '10' && item.x < expectedImageLeft)
const rightRowLabel = labelsDrawn.find((item) => item.text === '10' && item.x > expectedImageRight)
assert(leftRowLabel && leftRowLabel.x > expectedImageLeft - squareBoard.left && leftRowLabel.x < expectedImageLeft)
assert(rightRowLabel && rightRowLabel.x > expectedImageRight && rightRowLabel.x < expectedImageRight + squareBoard.left)

// 非正方形工作区（tallBoard）放大 2x 后，图纸超出 board 范围，上下标尺回归 tallBoard 边缘以释放最大视野
labelsDrawn.length = 0
segmentsDrawn.length = 0
editor.drawPatternViewport(context, 364, 464, tallBoard, fitted64, { scale: 2, translateX: 0, translateY: 0 }, draft64)
assert(segmentsDrawn.some((seg) => seg.x1 === seg.x2 && seg.y2 === tallBoard.top))
assert(segmentsDrawn.some((seg) => seg.x1 === seg.x2 && seg.y1 === tallBoard.top + tallBoard.height))

const viewport = { left: 10, top: 20, width: 200, height: 200 }
const image = { width: 200, height: 200, cellWidth: 10, cellHeight: 10 }
const pinch = editor.transformFromPinch(
  { scale: 2, translateX: 0, translateY: 0 },
  100,
  200,
  100,
  100,
  120,
  110,
  viewport,
  1,
  6,
  image,
)
assert.deepEqual(pinch, { scale: 4, translateX: 20, translateY: 10 })
assert.equal(editor.transformFromPinch({ scale: 5, translateX: 0, translateY: 0 }, 100, 200, 100, 100, 100, 100, viewport, 1, 6, image).scale, 6)
assert.equal(editor.transformFromPinch({ scale: 2, translateX: 0, translateY: 0 }, 100, 25, 100, 100, 100, 100, viewport, 1, 6, image).scale, 1)
assert.deepEqual(editor.clampViewTranslation(999, -999, 6, 200, 200, image), { x: 570, y: -570 })

const touchDraft = { settings: { width: 2, height: 2 } }
assert.equal(editor.screenPointToGridCell(9, 20, viewport, image, { scale: 1, translateX: 0, translateY: 0 }, touchDraft), null)
assert.deepEqual(editor.screenPointToGridCell(10, 20, viewport, image, { scale: 1, translateX: 0, translateY: 0 }, touchDraft), { row: 0, column: 0, index: 0 })

async function verifyChartExport() {
  const { drawChartImages } = require('../../miniprogram/packages/result/services/pattern-render-service.ts')
  const previousWx = global.wx
  const previousAsync = Function.prototype.async
  try {
    // 小程序分包异步加载在 Node 测试环境中由同一个共享刻度模块代替。
    Function.prototype.async = async () => renderer
    for (const [width, height, expectedLines] of [
      [23, 12, [[288, 48, 288, 336], [528, 48, 528, 336], [48, 288, 600, 288]]],
      [7, 3, []],
      [20, 10, [[288, 48, 288, 288]]],
    ]) {
      const calls = []
      const makeCanvas = (record) => {
        let start
        let lines = []
        const ctx = {
          fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
          scale() {}, fillRect() {}, arc() {}, fill() {},
          beginPath() { lines = [] },
          moveTo(x, y) { start = [x, y] },
          lineTo(x, y) { lines.push([...start, x, y]) },
          stroke() { record.push({ kind: 'lines', width: this.lineWidth, lines: [...lines] }) },
          strokeRect(...rect) { record.push({ kind: 'border', width: this.lineWidth, rect }) },
          fillText(text, x, y) { record.push({ kind: 'text', text, x, y, align: this.textAlign, baseline: this.textBaseline }) },
        }
        return { getContext: () => ctx }
      }
      const canvases = {
        '#chartRenderCanvas': makeCanvas([]),
        '#chartHdRenderCanvas': makeCanvas(calls),
      }
      global.wx = {
        getWindowInfo: () => ({ pixelRatio: 1 }),
        createSelectorQuery: () => {
          let selector
          return {
            in() { return this }, select(value) { selector = value; return this },
            fields() { return this },
            exec(callback) { callback([{ node: canvases[selector], width: 300, height: 200 }]) },
          }
        },
        canvasToTempFilePath: ({ canvas, success }) => success({
          tempFilePath: canvas === canvases['#chartHdRenderCanvas'] ? 'hd.png' : 'preview.png',
        }),
      }
      const cells = Array.from({ length: width * height }, () => ({ color: 'transparent', colorCode: '' }))
      cells[0] = { color: '#ff0000', colorCode: 'C047' }
      cells[cells.length - 1] = { color: '#0000ff', colorCode: 'C048' }
      const draft = { settings: { width, height }, cells }
      assert.deepEqual(await drawChartImages({}, draft), { chartSrc: 'preview.png', chartHdSrc: 'hd.png' })
      assert.equal(canvases['#chartHdRenderCanvas'].width, width * 24 + 96)
      assert.equal(canvases['#chartHdRenderCanvas'].height, height * 24 + 96)
      assert.deepEqual(calls.find((call) => call.kind === 'lines' && call.width === 2).lines, expectedLines)
      assert.deepEqual(calls.find((call) => call.kind === 'border' && call.width === 2), {
        kind: 'border', width: 2, rect: [48, 48, width * 24, height * 24],
      })
      assert(calls.some((call) => call.kind === 'text' && call.text === '47' && call.x === 60 && call.y === 60))
      assert(calls.some((call) => call.kind === 'text' && call.text === '48'
        && call.x === 48 + (width - 0.5) * 24 && call.y === 48 + (height - 0.5) * 24))
      assert.deepEqual(
        calls.filter((call) => call.kind === 'text' && call.y === 24).map((call) => call.text),
        Array.from({ length: width }, (_, index) => String(index + 1)),
      )
      assert(calls.filter((call) => call.kind === 'text' && call.y === 24)
        .every((call) => call.align === 'center'))
      assert.deepEqual(
        calls.filter((call) => call.kind === 'text' && call.x === 24).map((call) => call.text),
        Array.from({ length: height }, (_, index) => String(index + 1)),
      )
      assert(calls.filter((call) => call.kind === 'text' && call.x === 24)
        .every((call) => call.baseline === 'middle'))
    }
  } finally {
    global.wx = previousWx
    if (previousAsync === undefined) delete Function.prototype.async
    else Function.prototype.async = previousAsync
  }
}

verifyChartExport().then(
  () => console.log('Coordinate ruler and chart export assertions passed.'),
  (error) => { console.error(error); process.exitCode = 1 },
)
