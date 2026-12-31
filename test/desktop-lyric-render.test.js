/**
 * 桌面歌词页运行时：滚动版式真的建行、定位、切当前句；字体栈/字号应用；
 * A-/A+ 发 IPC 方向；舞台模式不套用滚动版式。
 *
 * 用最小 DOM 桩在 vm 里跑真实 src/renderer/desktop-lyric.js，而不是只对源码做正则。
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SCRIPT = fs.readFileSync(path.join(ROOT, 'src/renderer/desktop-lyric.js'), 'utf8');

class ClassList {
  constructor() { this.set = new Set(); }
  add(...names) { for (const n of names) this.set.add(n); }
  remove(...names) { for (const n of names) this.set.delete(n); }
  contains(name) { return this.set.has(name); }
  toggle(name, force) {
    const on = force === undefined ? !this.set.has(name) : !!force;
    if (on) this.set.add(name);
    else this.set.delete(name);
    return on;
  }
}

function makeStyle() {
  return {
    setProperty(name, value) { this[name] = String(value); },
    removeProperty(name) { delete this[name]; },
  };
}

class El {
  constructor(tag, id) {
    this.tagName = tag;
    this.id = id || '';
    this.children = [];
    this.style = makeStyle();
    this.dataset = {};
    this.classList = new ClassList();
    this.events = {};
    this.attrs = {};
    this.hidden = false;
    this.clientHeight = 120;
    this._text = '';
    this.innerHTML = '';
  }
  get className() { return [...this.classList.set].join(' '); }
  set className(v) {
    this.classList.set = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get textContent() {
    if (!this.children.length) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this._text = String(v ?? '');
    this.children = [];
  }
  appendChild(child) {
    if (child && child.isFragment) {
      for (const c of child.children) this.children.push(c);
    } else {
      this.children.push(child);
    }
    return child;
  }
  querySelectorAll(sel) {
    const out = [];
    const want = sel.replace(/^\./, '');
    const walk = (node) => {
      for (const c of node.children) {
        if (c.classList && c.classList.contains(want)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  addEventListener(type, fn) { (this.events[type] || (this.events[type] = [])).push(fn); }
  click() { for (const fn of this.events.click || []) fn(); }
  mouseenter() { for (const fn of this.events.mouseenter || []) fn(); }
  mouseleave() { for (const fn of this.events.mouseleave || []) fn(); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  removeAttribute(name) { delete this.attrs[name]; }
}

function boot() {
  const ids = {};
  const mk = (id, tag = 'div') => { const el = new El(tag, id); ids[id] = el; return el; };
  for (const id of [
    'coverDust', 'stageSpectrum', 'lyricPrev', 'lyricCur', 'lyricNext', 'lyricSub',
    'stageTitle', 'stageArtist', 'stageCover', 'stageWash', 'stageMeta',
    'btnLock', 'btnClose', 'btnFontUp', 'btnFontDown', 'controlBar', 'stageClose',
    'lyricScroll', 'lyricTrack', 'lyricStage',
  ]) mk(id);
  const body = new El('body');
  const handlers = {};
  const sent = [];
  const sandbox = {
    document: {
      body,
      getElementById: (id) => ids[id] || null,
      createElement: (tag) => new El(tag),
      createDocumentFragment: () => ({
        isFragment: true,
        children: [],
        appendChild(c) { this.children.push(c); return c; },
      }),
    },
    window: {
      miniAPI: {
        on(ch, cb) { handlers[ch] = cb; },
        send(ch, ...args) { sent.push([ch, ...args]); },
      },
    },
    localStorage: { getItem: () => null, setItem() {} },
    performance: { now: () => 0 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SCRIPT, sandbox, { filename: 'desktop-lyric.js' });
  return { ids, body, handlers, sent };
}

const LYRICS = [0, 2, 4, 6, 8].map((t, i) => ({ t, text: `line ${i}` }));

test('滚动版式：建行、当前句居中平移、换句时只移动一格', () => {
  const { ids, body, handlers } = boot();
  handlers['desktop-lyric-data']({
    lyrics: LYRICS,
    currentTime: 1,
    lyricLayout: 'scroll',
    fontSize: 32,
    fontStack: "'LXGW WenKai', serif",
  });
  assert.equal(body.dataset.lyricLayout, 'scroll');
  assert.equal(ids.lyricStage.style.fontFamily, "'LXGW WenKai', serif");
  assert.equal(ids.lyricCur.style.fontSize, '32px');
  assert.equal(ids.lyricTrack.children.length, LYRICS.length);
  assert.equal(ids.lyricTrack.children[0].classList.contains('cur'), true);
  assert.equal(ids.lyricTrack.children[0].textContent, 'line 0');
  // rowH = round(32 * 1.55) = 50；120 / 2 - (0 + 0.5) * 50 = 35
  assert.equal(ids.lyricTrack.style.transform, 'translateY(35px)');
  assert.equal(ids.lyricTrack.style['--dl-row-h'], undefined, '行高写在舞台变量上');

  handlers['desktop-lyric-data']({ currentTime: 3.2 });
  assert.equal(ids.lyricTrack.children[0].classList.contains('cur'), false);
  assert.equal(ids.lyricTrack.children[1].classList.contains('cur'), true);
  assert.equal(ids.lyricTrack.style.transform, 'translateY(-15px)');
  assert.equal(ids.lyricCur.textContent, 'line 1', '传统三行元素也同步更新');
});

test('切换单行/双行：只换 body 上的版式标记，字符内容不丢；未知版式被忽略', () => {
  const { ids, body, handlers } = boot();
  handlers['desktop-lyric-data']({ lyrics: LYRICS, currentTime: 1, lyricLayout: 'scroll' });
  handlers['desktop-lyric-data']({ lyricLayout: 'single' });
  assert.equal(body.dataset.lyricLayout, 'single');
  assert.equal(ids.lyricCur.textContent, 'line 0');
  handlers['desktop-lyric-data']({ lyricLayout: 'double' });
  assert.equal(body.dataset.lyricLayout, 'double');
  assert.equal(ids.lyricNext.textContent, 'line 1');
  handlers['desktop-lyric-data']({ lyricLayout: 'triple' });
  assert.equal(body.dataset.lyricLayout, 'double', '未知版式不能把样式切坏');
});

test('A-/A+ 只发方向给主窗口，不在本地偷改字号', () => {
  const { ids, sent, handlers } = boot();
  handlers['desktop-lyric-data']({ lyrics: LYRICS, currentTime: 0, fontSize: 28 });
  ids.btnFontUp.click();
  ids.btnFontDown.click();
  assert.deepEqual(sent.slice(-2), [
    ['desktop-lyric-font-step', 'up'],
    ['desktop-lyric-font-step', 'down'],
  ]);
  assert.equal(ids.lyricCur.style.fontSize, '28px', '等主窗口回推新字号');
});

test('舞台投桌面时滚动版式让位：回到三行，退出舞台后恢复滚动', () => {
  const { ids, body, handlers } = boot();
  handlers['desktop-lyric-data']({ lyrics: LYRICS, currentTime: 1, lyricLayout: 'scroll' });
  handlers['desktop-lyric-data']({ stage: true, playing: true, rate: 1 });
  assert.equal(body.classList.contains('stage-wall'), true);
  handlers['desktop-lyric-data']({ currentTime: 5 });
  assert.equal(ids.lyricTrack.style.transform, '', '舞台里不摆滚动轨道');
  assert.equal(ids.lyricCur.textContent, 'line 2');
  handlers['desktop-lyric-data']({ stage: false });
  assert.equal(body.classList.contains('stage-wall'), false);
  assert.ok(String(ids.lyricTrack.style.transform).startsWith('translateY('), '退出舞台后滚动重新定位');
});
