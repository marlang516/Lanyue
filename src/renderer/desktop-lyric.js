try {
  /*__COVER_DUST_RUNTIME__*/
  const coverDustCanvas = document.getElementById('coverDust');
  const coverDustApi = window.__coverDustApi;
  if (coverDustApi && coverDustCanvas instanceof HTMLCanvasElement) {
    window.__coverDust = coverDustApi.mountDesktopCoverDust(coverDustCanvas);
    if (window.__pendingCoverDust) window.__coverDust.apply(window.__pendingCoverDust);
  }
} catch (e) { /* 微尘没装上时，桌面歌词照旧 */ }

try {
  /*__SPECTRUM_ATMOSPHERE_RUNTIME__*/
  const spectrumCanvas = document.getElementById('stageSpectrum');
  const spectrumApi = window.__spectrumAtmosphereApi;
  if (spectrumApi && spectrumCanvas instanceof HTMLCanvasElement) {
    window.__spectrumAtmosphere = spectrumApi.mountDesktopSpectrum(spectrumCanvas);
    if (window.__pendingSpectrum) window.__spectrumAtmosphere.apply(window.__pendingSpectrum);
  }
} catch (e) { /* 频谱没装上时，桌面歌词照旧 */ }

// ── 状态 ─────────────────────────────────────────────
let lyrics = [];        // [{t, text, subText, words:[], wordTimes:[]}]
let lyricSig = '';     // 同一轨再推一次时不拆已经建好的行
let currentTime = 0;
let curIdx = -1;       // 当前行索引
let locked = false;     // 锁定 = 正文穿透
let fontSize = 28;     // 主行字号（持久化由主窗口 prefs 代理，本地兜底 localStorage 不可用时用内存）
let lyricLayout = 'scroll'; // 'single' | 'double' | 'scroll'（由主窗口推送）
let fontStack = '';    // CSS font-family 栈（由主窗口推送，空串则沿用默认字体）
let stagePlaying = false;
let stageRate = 1;
let stageAnchorMs = 0;
let stageAnchorTime = 0;
let stageRaf = 0;
try { fontSize = +localStorage.getItem('dlFont') || 28; } catch (e) { /* transparent 窗口有时禁存储 */ }

const FONT_PX_MIN = 16;
const FONT_PX_MAX = 52;
const LYRIC_LAYOUTS = ['single', 'double', 'scroll'];

const lyricStage = document.getElementById('lyricStage');
const elPrev = document.getElementById('lyricPrev');
const elCur  = document.getElementById('lyricCur');
const elNext = document.getElementById('lyricNext');
const elSub  = document.getElementById('lyricSub');
const elScroll = document.getElementById('lyricScroll');
const elTrack = document.getElementById('lyricTrack');

function clampFontPx(n) {
  return Math.min(FONT_PX_MAX, Math.max(FONT_PX_MIN, Math.round(Number(n) || 0)));
}

function applyFontSize() {
  fontSize = clampFontPx(fontSize);
  const sidePx = Math.max(14, Math.round(fontSize * 0.78));
  elCur.style.fontSize = fontSize + 'px';
  elPrev.style.fontSize = sidePx + 'px';
  elNext.style.fontSize = sidePx + 'px';
  elSub.style.fontSize = Math.max(12, Math.round(fontSize * 0.55)) + 'px';
  if (lyricStage) {
    lyricStage.style.setProperty('--dl-row-h', Math.max(24, Math.round(fontSize * 1.55)) + 'px');
    lyricStage.style.setProperty('--dl-cur-font', fontSize + 'px');
    lyricStage.style.setProperty('--dl-side-font', sidePx + 'px');
  }
  try { localStorage.setItem('dlFont', String(fontSize)); } catch (e) { /* ignore */ }
  syncScrollTrack();
}

// 字体栈由主窗口按共享字体表算好送来；空白就退回样式表默认字体。
function applyFontFamily(stack) {
  fontStack = typeof stack === 'string' ? stack : '';
  if (!lyricStage) return;
  if (fontStack) lyricStage.style.fontFamily = fontStack;
  else lyricStage.style.removeProperty('font-family');
}

function applyLayout(layout) {
  lyricLayout = LYRIC_LAYOUTS.includes(layout) ? layout : 'scroll';
  layoutApplied = true;
  document.body.dataset.lyricLayout = lyricLayout;
  syncScrollTrack();
}

// ── 滚动版式 ─────────────────────────────────────────
let scrollRows = [];
let scrollBuiltSig = '';
let scrollCurRow = null;
let scrollCurIdx = -3;
let layoutApplied = false;

function isScrollMode() {
  return lyricLayout === 'scroll' && !document.body.classList.contains('stage-wall');
}

function resetScrollTrack() {
  if (!elTrack) return;
  elTrack.textContent = '';
  elTrack.style.transform = '';
  scrollRows = [];
  scrollBuiltSig = '';
  scrollCurRow = null;
  scrollCurIdx = -3;
}

function ensureScrollRows() {
  if (!elTrack) return;
  if (scrollBuiltSig === lyricSig && scrollRows.length === lyrics.length) return;
  scrollBuiltSig = lyricSig;
  elTrack.textContent = '';
  scrollRows = [];
  scrollCurRow = null;
  scrollCurIdx = -3;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < lyrics.length; i++) {
    const row = document.createElement('div');
    row.className = 'scroll-line';
    row.textContent = lyrics[i].text || '';
    frag.appendChild(row);
    scrollRows.push(row);
  }
  elTrack.appendChild(frag);
  elTrack.style.transform = 'translateY(0px)';
}

function fillScrollWords(row, line) {
  if (!line) { row.textContent = ''; return; }
  if (line.words && line.words.length) {
    row.textContent = '';
    const frag = document.createDocumentFragment();
    line.words.forEach((w, j) => {
      const span = document.createElement('span');
      span.className = 'w';
      span.dataset.j = String(j);
      span.textContent = w === ' ' ? '\u00a0' : String(w ?? '');
      frag.appendChild(span);
    });
    row.appendChild(frag);
  } else {
    row.textContent = line.text || '';
  }
}

function highlightScrollWords() {
  if (!scrollCurRow) return;
  const c = lyrics[scrollCurIdx];
  if (!c) return;
  const spans = scrollCurRow.querySelectorAll('.w');
  for (let j = 0; j < spans.length; j++) {
    const wt = c.wordTimes && c.wordTimes[j];
    if (wt !== undefined && currentTime + 1e-6 >= wt) spans[j].classList.add('lit');
    else spans[j].classList.remove('lit');
  }
}

// 滚动版式把当前句定位在窗口中线：track 整体平移，当前行放大高亮。
function syncScrollTrack() {
  if (!isScrollMode() || !lyrics.length) {
    if (elTrack) elTrack.style.transform = '';
    return;
  }
  ensureScrollRows();
  const rowH = Math.max(24, Math.round(fontSize * 1.55));
  const h = (elScroll && elScroll.clientHeight) || 120;
  const idx = curIdx >= 0 ? Math.min(curIdx, lyrics.length - 1) : 0;
  const y = Math.round(h / 2 - (idx + 0.5) * rowH);
  elTrack.style.transform = `translateY(${y}px)`;
  for (let i = 0; i < scrollRows.length; i++) {
    const row = scrollRows[i];
    const isCur = i === idx;
    if (row.classList.contains('cur') !== isCur) row.classList.toggle('cur', isCur);
  }
  if (idx !== scrollCurIdx) {
    if (scrollCurRow) {
      const prevLine = lyrics[scrollCurIdx];
      scrollCurRow.textContent = prevLine ? (prevLine.text || '') : '';
    }
    scrollCurRow = scrollRows[idx] || null;
    scrollCurIdx = idx;
    if (scrollCurRow && curIdx >= 0) fillScrollWords(scrollCurRow, lyrics[idx]);
  }
  highlightScrollWords();
}

// ── 渲染 ─────────────────────────────────────────────
function renderLines() {
  if (!lyrics.length) {
    elCur.classList.add('empty');
    elCur.textContent = '';
    elPrev.textContent = '';
    elNext.textContent = '';
    elSub.textContent = '';
    elSub.style.display = 'none';
    resetScrollTrack();
    return;
  }
  elCur.classList.remove('empty');
  elSub.style.display = '';

  const p = lyrics[curIdx - 1];
  const c = lyrics[curIdx] || lyrics[0];
  const n = lyrics[curIdx + 1];

  elPrev.textContent = p ? p.text : '';
  elNext.textContent = n ? n.text : '';
  elSub.textContent = c && c.subText ? c.subText : '';

  // 当前行：逐字 span（卡拉 OK）。C4：歌词来自远端 LRC，必须走
  // textContent 建节点 —— 原 innerHTML 拼接允许 <img onerror> 直接执行
  if (c && c.words && c.words.length) {
    elCur.textContent = '';
    const frag = document.createDocumentFragment();
    c.words.forEach((w, j) => {
      const span = document.createElement('span');
      span.className = 'w';
      span.dataset.j = String(j);
      span.textContent = w === ' ' ? '\u00a0' : String(w ?? '');
      frag.appendChild(span);
    });
    elCur.appendChild(frag);
  } else {
    elCur.textContent = c ? c.text : '';
  }
  highlightWords();
  syncScrollTrack();
}

// 按 currentTime 点亮已唱过的字
function highlightWords() {
  const c = lyrics[curIdx];
  if (!c) return;
  const spans = elCur.querySelectorAll('.w');
  for (let j = 0; j < spans.length; j++) {
    const wt = c.wordTimes && c.wordTimes[j];
    if (wt !== undefined && currentTime + 1e-6 >= wt) spans[j].classList.add('lit');
    else spans[j].classList.remove('lit');
  }
  highlightScrollWords();
}

// 定位当前行（二分查找第一个 t > currentTime 的行）
function locate() {
  if (!lyrics.length) { if (curIdx !== -1) { curIdx = -1; renderLines(); } return; }
  let lo = 0, hi = lyrics.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].t <= currentTime) lo = mid + 1;
    else hi = mid;
  }
  const idx = lo - 1;
  if (idx !== curIdx) {
    curIdx = idx;
    renderLines();
  } else {
    highlightWords();
  }
}

// 与 lyricMotion.desktopTrackSignature 同一算法：认不出变化就不重建 DOM。
function desktopTrackSignature(list) {
  if (!list || !list.length) return '';
  let out = String(list.length);
  for (let i = 0; i < list.length; i++) {
    const line = list[i] || {};
    const text = typeof line.text === 'string' ? line.text : '';
    out += '\n' + line.t + '\t' + text;
  }
  return out;
}

const stageTitle = document.getElementById('stageTitle');
const stageArtist = document.getElementById('stageArtist');
const stageCover = document.getElementById('stageCover');
const stageWash = document.getElementById('stageWash');
const stageMeta = document.getElementById('stageMeta');

function stopStageClock() {
  if (stageRaf) cancelAnimationFrame(stageRaf);
  stageRaf = 0;
}

// 舞台模式自己按播放态往前走。暂停停住，不拆已经建好的行。
function stageClock(now) {
  stageRaf = 0;
  if (!document.body.classList.contains('stage-wall') || !stagePlaying) return;
  currentTime = stageAnchorTime + ((now - stageAnchorMs) / 1000) * (stageRate || 1);
  locate();
  stageRaf = requestAnimationFrame(stageClock);
}

function armStageClock() {
  stopStageClock();
  stageAnchorMs = performance.now();
  stageAnchorTime = currentTime;
  if (document.body.classList.contains('stage-wall') && stagePlaying) {
    stageRaf = requestAnimationFrame(stageClock);
  }
}

function applyStage(data) {
  if (typeof data.stage !== 'boolean') return;
  document.body.classList.toggle('stage-wall', data.stage);
  syncScrollTrack();
  if (stageWash) stageWash.hidden = !data.stage;
  if (stageMeta) stageMeta.hidden = !data.stage;
  if (typeof data.cover === 'string' && stageCover && stageCover.getAttribute('src') !== data.cover) {
    if (data.cover) stageCover.setAttribute('src', data.cover);
    else stageCover.removeAttribute('src');
  }
  if (typeof data.title === 'string' && stageTitle) stageTitle.textContent = data.title;
  if (typeof data.artist === 'string' && stageArtist) stageArtist.textContent = data.artist;
  if (!data.stage) {
    stopStageClock();
    if (typeof setStageHit === 'function') setStageHit(false);
  }
}

// ── 数据接收 ─────────────────────────────────────────
window.miniAPI.on('desktop-lyric-data', (data) => {
  if (!data) return;
  // 只带频谱柱的抽样。不重置歌词时钟，也不改歌词数组。
  if (isSpectrumSample(data)) {
    publishSpectrum(data);
    return;
  }
  if (typeof data.playing === 'boolean') stagePlaying = data.playing;
  if (typeof data.rate === 'number' && data.rate > 0) stageRate = data.rate;
  applyStage(data);
  if (data.lyrics) {
    // 整份歌词（换歌时推送；含 wordTimes 供逐字高亮）
    // 暂停或重复推送同一轨时签名不变，保留已经建好的行。
    const next = Array.isArray(data.lyrics) ? data.lyrics : [];
    const sig = desktopTrackSignature(next);
    if (sig !== lyricSig) {
      lyrics = next;
      lyricSig = sig;
      curIdx = -2; // 换轨才强制重渲染
    }
  }
  if (typeof data.currentTime === 'number') currentTime = data.currentTime;
  if (typeof data.fontSize === 'number' && data.fontSize > 0 && data.fontSize !== fontSize) {
    fontSize = data.fontSize;
    applyFontSize();
  }
  if (typeof data.fontStack === 'string' && data.fontStack !== fontStack) {
    applyFontFamily(data.fontStack);
  }
  if (typeof data.lyricLayout === 'string' && LYRIC_LAYOUTS.includes(data.lyricLayout)
      && (!layoutApplied || data.lyricLayout !== lyricLayout)) {
    applyLayout(data.lyricLayout);
  }
  locate();
  if (document.body.classList.contains('stage-wall')) armStageClock();
  publishSpectrum(data);
  publishCoverDust(data);
});

// ── 控制条 ───────────────────────────────────────────
const ICON_UNLOCKED = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.9-1"/></svg>';
const ICON_LOCKED = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';

// 频谱抽样没有 currentTime / stage / lyrics。整包状态仍走下面的歌词路径。
function isSpectrumSample(data) {
  return !!(data && Array.isArray(data.spectrum)
    && typeof data.currentTime !== 'number'
    && typeof data.stage !== 'boolean'
    && !data.lyrics);
}

// 频谱只改自己的画布。不改歌词数组，也不改签名。
function publishSpectrum(data) {
  const packet = data || {};
  if (!Object.prototype.hasOwnProperty.call(packet, 'spectrumAtmosphere')
      && !Object.prototype.hasOwnProperty.call(packet, 'spectrum')) return;
  const slot = window.__spectrumAtmosphere;
  if (slot && typeof slot.apply === 'function') {
    slot.apply(packet);
    return;
  }
  window.__pendingSpectrum = packet;
  const canvas = document.getElementById('stageSpectrum');
  if (canvas) canvas.hidden = !(packet.stage && packet.spectrumAtmosphere && packet.playing);
}

// 微尘只看 stage 与 coverParticles。不改歌词数组，也不改签名。
function publishCoverDust(data) {
  const packet = data || {};
  const slot = window.__coverDust;
  if (slot && typeof slot.apply === 'function') {
    slot.apply(packet);
    return;
  }
  window.__pendingCoverDust = packet;
  const canvas = document.getElementById('coverDust');
  if (canvas) canvas.hidden = !(packet.stage && packet.coverParticles);
}

function setLocked(v) {
  locked = !!v;
  const btn = document.getElementById('btnLock');
  btn.innerHTML = locked ? ICON_LOCKED : ICON_UNLOCKED;
  btn.title = locked ? '解锁歌词（当前正文鼠标穿透）' : '锁定歌词（锁定后正文鼠标穿透，仅控制条可点）';
  btn.classList.toggle('active', locked);
  // 锁定：整窗穿透（控制条靠 mouseenter 恢复）；解锁：恢复点击
  window.miniAPI.send('desktop-lyric-lock', locked);
}

document.getElementById('btnLock').addEventListener('click', () => setLocked(!locked));
document.getElementById('btnClose').addEventListener('click', () => window.miniAPI.send('desktop-lyric-close'));
// A-/A+ 不改本地字号：把方向交给主窗口渲染层，由它按同一份 5% 档位写偏好并回推，
// 这样设置页档位、桌面窗与主窗口下发值保持同源。
document.getElementById('btnFontUp').addEventListener('click', () => {
  window.miniAPI.send('desktop-lyric-font-step', 'up');
});
document.getElementById('btnFontDown').addEventListener('click', () => {
  window.miniAPI.send('desktop-lyric-font-step', 'down');
});

// 穿透模式：正文区域忽略鼠标（hover 控制条时恢复点击）
// body:hover .control-bar 显示；但锁定后窗口 ignoreMouseEvents(true) 会导致
// body 永远不 hover —— 用 forward:true 让事件继续转发进来，mouseenter 仍能触发
document.getElementById('controlBar').addEventListener('mouseenter', () => {
  window.miniAPI.send('desktop-lyric-set-ignore-mouse', false);
});
document.getElementById('controlBar').addEventListener('mouseleave', () => {
  if (locked) window.miniAPI.send('desktop-lyric-set-ignore-mouse', true);
});

// 舞台关闭钮：平时整窗穿透（移动仍转发）。指针进入按钮才开孔，离开立刻回到穿透。
// 不 focus。关闭走既有 desktop-lyric-close，主窗口播放条的开关仍然能关这扇窗。
let stageHitOpen = false;
function setStageHit(open) {
  const next = document.body.classList.contains('stage-wall') && open === true;
  if (stageHitOpen === next) return;
  stageHitOpen = next;
  window.miniAPI.send('desktop-stage-hit', next);
}
const stageClose = document.getElementById('stageClose');
stageClose.addEventListener('mouseenter', () => setStageHit(true));
stageClose.addEventListener('mousemove', () => setStageHit(true));
stageClose.addEventListener('mouseleave', () => setStageHit(false));
stageClose.addEventListener('click', () => window.miniAPI.send('desktop-lyric-close'));

applyFontSize();
renderLines();
