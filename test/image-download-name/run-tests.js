const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const test = require('node:test')
const typescript = require('typescript')

require.extensions['.ts'] = (module, filename) => {
  const source = readFileSync(filename, 'utf8')
  module._compile(typescript.transpile(source, {
    module: typescript.ModuleKind.CommonJS,
    target: typescript.ScriptTarget.ES2020,
  }), filename)
}

const {
  buildDefaultImageFileName,
  saveImageWithDefaultName,
} = require('../../miniprogram/services/image-service.ts')

const fixedDate = new Date(2026, 11, 18, 21, 15, 30)

test('buildDefaultImageFileName 生成含时间戳的安全默认文件名', () => {
  assert.equal(
    buildDefaultImageFileName('未命名作品_成品图', 'wxfile://tmp/chart.png', fixedDate),
    '未命名作品_成品图_20261218_211530.png',
  )
  assert.equal(
    buildDefaultImageFileName('我的/测试:*?"<>| 作品..', 'wxfile://tmp/photo.jpeg?v=1', fixedDate),
    '我的_测试_作品_20261218_211530.jpeg',
  )
  assert.equal(
    buildDefaultImageFileName('   \\/:*  ', 'wxfile://tmp/noext', fixedDate),
    '拼豆图纸_20261218_211530.png',
  )
})

function createWxMock({ platform, diskOutcome = 'ok' }) {
  const calls = []
  const unlinked = []
  const copied = []
  return {
    calls,
    unlinked,
    copied,
    wx: {
      env: { USER_DATA_PATH: 'wxfile://usr' },
      getDeviceInfo: () => ({ platform }),
      getFileSystemManager: () => ({
        accessSync() {},
        mkdirSync() {},
        copyFile({ srcPath, destPath, success }) {
          copied.push({ srcPath, destPath })
          success?.()
        },
        unlinkSync(filePath) {
          unlinked.push(filePath)
        },
      }),
      saveFileToDisk({ filePath, success, fail }) {
        calls.push({ api: 'saveFileToDisk', filePath })
        if (diskOutcome === 'ok') success?.()
        else if (diskOutcome === 'cancel') fail?.({ errMsg: 'saveFileToDisk:fail cancel' })
        else fail?.({ errMsg: 'saveFileToDisk:fail 开发者工具暂不支持此API' })
      },
      saveImageToPhotosAlbum({ filePath, success }) {
        calls.push({ api: 'saveImageToPhotosAlbum', filePath })
        success?.()
      },
    },
  }
}

test('PC 端优先调用 wx.saveFileToDisk 并预填默认文件名，结束后清理临时导出文件', async () => {
  const previousWx = global.wx
  const mock = createWxMock({ platform: 'windows', diskOutcome: 'ok' })
  global.wx = mock.wx
  try {
    await saveImageWithDefaultName('wxfile://tmp/result.png', '小猫_施工图')
    assert.equal(mock.calls.length, 1)
    assert.equal(mock.calls[0].api, 'saveFileToDisk')
    assert.match(mock.calls[0].filePath, /^wxfile:\/\/usr\/pindou-exports\/小猫_施工图_\d{8}_\d{6}\.png$/)
    assert.deepEqual(mock.unlinked, [mock.calls[0].filePath])
  } finally {
    global.wx = previousWx
  }
})

test('PC 端用户取消 saveFileToDisk 时直接拒绝且不降级弹窗，并清理临时文件', async () => {
  const previousWx = global.wx
  const mock = createWxMock({ platform: 'windows', diskOutcome: 'cancel' })
  global.wx = mock.wx
  try {
    await assert.rejects(
      () => saveImageWithDefaultName('wxfile://tmp/result.png', '小猫_成品图'),
      /cancel/i,
    )
    assert.equal(mock.calls.length, 1)
    assert.equal(mock.calls[0].api, 'saveFileToDisk')
    assert.deepEqual(mock.unlinked, [mock.copied[0].destPath])
  } finally {
    global.wx = previousWx
  }
})

test('devtools 下 saveFileToDisk 暂不支持时自动降级调用 saveImageToPhotosAlbum', async () => {
  const previousWx = global.wx
  const mock = createWxMock({ platform: 'devtools', diskOutcome: 'unsupported' })
  global.wx = mock.wx
  try {
    await saveImageWithDefaultName('wxfile://tmp/result.png', '小猫_色板参考')
    assert.equal(mock.calls.length, 2)
    assert.equal(mock.calls[0].api, 'saveFileToDisk')
    assert.equal(mock.calls[1].api, 'saveImageToPhotosAlbum')
    assert.equal(mock.calls[0].filePath, mock.calls[1].filePath)
    assert.deepEqual(mock.unlinked, [mock.copied[0].destPath])
  } finally {
    global.wx = previousWx
  }
})

test('移动端直接调用 saveImageToPhotosAlbum，不调用 saveFileToDisk', async () => {
  const previousWx = global.wx
  const mock = createWxMock({ platform: 'ios' })
  global.wx = mock.wx
  try {
    await saveImageWithDefaultName('wxfile://tmp/result.jpg', 'AI拼豆原图')
    assert.equal(mock.calls.length, 1)
    assert.equal(mock.calls[0].api, 'saveImageToPhotosAlbum')
    assert.match(mock.calls[0].filePath, /^wxfile:\/\/usr\/pindou-exports\/AI拼豆原图_\d{8}_\d{6}\.jpg$/)
    assert.deepEqual(mock.unlinked, [mock.copied[0].destPath])
  } finally {
    global.wx = previousWx
  }
})
