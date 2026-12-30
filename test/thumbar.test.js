/**
 * Windows 任务栏缩略图播放按钮（src/main/thumbar.js）。
 * 纯逻辑 + 注入假 nativeImage / 假窗口，不启动 Electron。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const thumbar = require('../src/main/thumbar.js');

function fakeWindow() {
  const sent = [];
  const calls = [];
  return {
    sent,
    calls,
    isDestroyed: () => false,
    webContents: { send: (ch) => sent.push(ch) },
    setThumbarButtons: (buttons) => { calls.push(buttons); return true; },
  };
}

function fakeNativeImage() {
  const created = [];
  return {
    created,
    createFromBuffer: (buf, opts) => {
      const img = { buf, opts };
      created.push(img);
      return img;
    },
  };
}

test('按钮布局：上一首 / 播放·暂停 / 下一首，图标随播放态切换', () => {
  const paused = thumbar.buildButtonActions(false);
  assert.deepEqual(paused.map((b) => b.action), ['prev', 'toggle', 'next']);
  assert.deepEqual(paused.map((b) => b.channel), ['tray-prev', 'tray-toggle-play', 'tray-next']);
  assert.equal(paused[1].icon, 'play');
  assert.equal(paused[1].tooltip, '播放');
  const playing = thumbar.buildButtonActions(true);
  assert.equal(playing[1].icon, 'pause');
  assert.equal(playing[1].tooltip, '暂停');
});

test('内嵌图标是合法 PNG（32×32 RGBA）', () => {
  for (const [name, b64] of Object.entries(thumbar.ICONS)) {
    const buf = Buffer.from(b64, 'base64');
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${name} 不是 PNG`);
    assert.equal(buf.readUInt32BE(16), 32, `${name} 宽应为 32`);
    assert.equal(buf.readUInt32BE(20), 32, `${name} 高应为 32`);
    assert.equal(buf[25], 6, `${name} 应为 RGBA`);
  }
});

test('Windows：按播放态构建并去重，点击走既有 tray-* 通道', () => {
  const win = fakeWindow();
  const ni = fakeNativeImage();
  thumbar.init({ getMainWindow: () => win, nativeImage: ni, platform: 'win32' });
  thumbar._reset();

  assert.equal(thumbar.update({ isPlaying: false }), true);
  assert.equal(win.calls.length, 1);
  const buttons = win.calls[0];
  assert.equal(buttons.length, 3);
  assert.equal(buttons[1].tooltip, '播放');
  assert.deepEqual(buttons[1].flags, ['enabled']);
  assert.ok(buttons[1].icon, '应创建 nativeImage');
  assert.equal(buttons[0].icon.opts.scaleFactor, 2, '32px 位图按 2x 密度 → 16 DIP');

  // 同状态重复推送不重建
  assert.equal(thumbar.update({ isPlaying: false }), false);
  assert.equal(win.calls.length, 1);

  // 点击派发
  buttons[0].click();
  buttons[1].click();
  buttons[2].click();
  assert.deepEqual(win.sent, ['tray-prev', 'tray-toggle-play', 'tray-next']);

  // 切到播放态重建按钮与图标
  assert.equal(thumbar.update({ isPlaying: true }), true);
  assert.equal(win.calls.length, 2);
  assert.equal(win.calls[1][1].tooltip, '暂停');
  assert.notEqual(win.calls[1][1].icon, win.calls[0][1].icon);
});

test('非 Windows 或窗口已销毁：静默 no-op', () => {
  const win = fakeWindow();
  const ni = fakeNativeImage();
  thumbar.init({ getMainWindow: () => win, nativeImage: ni, platform: 'linux' });
  thumbar._reset();
  assert.equal(thumbar.update({ isPlaying: true }), false);
  assert.equal(win.calls.length, 0);

  thumbar.init({ getMainWindow: () => ({ ...win, isDestroyed: () => true }), nativeImage: ni, platform: 'win32' });
  thumbar._reset();
  assert.equal(thumbar.update({ isPlaying: true }), false);
});
