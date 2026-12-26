function send(channel) { window.miniAPI.send(channel); }
// 内联 onclick 已移除：CSP 收紧到 script-src 'self' 后，内联事件属性不会被执行；
// 统一走 data-action + 事件委托（m-21）。
document.addEventListener('click', (e) => {
  const el = e.target instanceof Element ? e.target.closest('[data-action]') : null;
  if (el) send(el.getAttribute('data-action'));
});

const ICON_PLAY = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>';
const ICON_PAUSE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';

window.miniAPI.on('mini-player-update', (data) => {
  const title = document.getElementById('miniTitle');
  const artist = document.getElementById('miniArtist');
  const cover = document.getElementById('miniCover');
  const coverPh = document.getElementById('miniCoverPh');
  const playBtn = document.getElementById('miniPlayBtn');
  const progress = document.getElementById('miniProgressFill');
  const lyric = document.getElementById('miniLyric');
  const timeEl = document.getElementById('miniTime');
  const qualityEl = document.getElementById('miniQuality');
  const QLAB = { standard: '128k', hq: '320k', lossless: '无损' };

  if (data.title) {
    title.textContent = data.title;
    // 溢出则跑马灯：移除动画类后实测，再写滚动距离
    title.classList.remove('marquee');
    const overflow = title.scrollWidth - title.parentElement.clientWidth;
    if (overflow > 2) {
      title.style.setProperty('--marquee-shift', '-' + (overflow + 12) + 'px');
      title.classList.add('marquee');
    }
  }
  if (data.artist !== undefined) artist.textContent = data.artist || '未知艺术家';
  // M13: 元信息（title/artist/cover）只在换曲时推送，进度帧不带——
  // 未提供时保持上一次渲染，不能用 falsy 分支误清封面
  if (data.cover !== undefined) {
    if (data.cover) {
      cover.src = data.cover;
      cover.style.display = 'block';
      coverPh.style.display = 'none';
    } else {
      cover.style.display = 'none';
      coverPh.style.display = 'flex';
      cover.classList.remove('playing');
    }
  }
  if (data.playing !== undefined) {
    cover.classList.toggle('playing', !!data.playing);
    playBtn.innerHTML = data.playing ? ICON_PAUSE : ICON_PLAY;
    playBtn.title = data.playing ? '暂停' : '播放';
  }
  if (typeof data.progress === 'number') {
    progress.style.width = data.progress + '%';
  }
  if (data.lyric) {
    lyric.textContent = data.lyric;
    lyric.style.display = 'block';
  } else {
    lyric.style.display = 'none';
  }
  if (data.time) {
    timeEl.textContent = data.time;
  }
  // M13 同款约定：quality 只在换曲时推送，未提供时保持上一次显示
  if (data.quality !== undefined) {
    const ql = QLAB[data.quality] || '';
    if (ql) { qualityEl.textContent = ql; qualityEl.style.display = 'inline-block'; }
    else qualityEl.style.display = 'none';
  }
});
