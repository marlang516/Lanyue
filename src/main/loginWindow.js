/**
 * 登录子窗口管理
 * 在 Electron 里内嵌官方登录页（QQ音乐/网易云/B站），用户在子窗口走官方扫码/账号密码流程
 * 登录成功后通过 session.cookies 自动抓取 Cookie 返回给渲染进程
 *
 * 关键点：
 * - QQ音乐子窗口加载 y.qq.com，QQ号登录和微信扫码都走官方页面（无需集成 OAuth）
 * - 微信扫码必须用户在手机上确认（绕不开），但整个流程都在我们子窗口内完成
 * - 轮询检测关键 Cookie 字段（uin / MUSIC_U / SESSDATA）判断登录成功
 */

const { BrowserWindow } = require('electron');
const { pickCookieField } = require('../utils/cookie');
const logger = require('../utils/logger');

// 各平台登录配置
const LOGIN_CONFIGS = {
  qq: {
    loginUrl: 'https://y.qq.com',
    title: '登录 QQ 音乐',
    // 检测登录成功的关键 Cookie 字段（uin 是登录后立即有的）
    detectFields: ['uin', 'wxuin'],
    // 抓取 Cookie 的域名（覆盖主域 + 子域）
    cookieDomains: ['.qq.com', '.y.qq.com', '.open.weixin.qq.com'],
    // uin 出现后继续等到 qm_keyst / qqmusic_key。固定睡 3 秒经常在密钥写入前关窗，
    // 缺播放密钥时 vkey 会回 104003。
    keyWaitMs: 15000,
  },
  netease: {
    loginUrl: 'https://music.163.com',
    title: '登录 网易云音乐',
    detectFields: ['MUSIC_U'],
    cookieDomains: ['.music.163.com', '.163.com'],
  },
  bilibili: {
    loginUrl: 'https://passport.bilibili.com/login',
    title: '登录 哔哩哔哩',
    detectFields: ['SESSDATA'],
    cookieDomains: ['.bilibili.com'],
  },
};

/**
 * 登录窗口的导航/弹窗域判据（抽到模块作用域：判据可离线断言，
 * 不必为测一行 if 就拉起 BrowserWindow + 起一个真实 Electron）
 *
 * 协议：**只放行 https**（2026-09 审计 P1-12）。原实现把 http: 和 https:
 * 一起放行，可这个窗口里握着**活的登录 Cookie** —— 明文一跳就够中间人把
 * 整页内容换成钓鱼页，窗口却照常显示"登录成功"。三个平台当前的登录入口
 * 本身全是 https（见 LOGIN_CONFIGS.loginUrl），放行 http: 在真实用途里
 * 一次都用不上，只是把明文面白白挂着。
 *
 * 域：**范围宽于"实际登录页所需"**，这里保持原样，原因是真实登录流程本身
 * 就要跳出起始 host：
 *   · QQ 走 ptlogin2.qq.com（账号密码）/ open.weixin.qq.com（微信扫码）/
 *     graph.qq.com（OAuth 回调）—— 收窄到 y.qq.com 会直接卡死扫码登录；
 *   · B站 passport.bilibili.com 登录成功后要跳 www.bilibili.com；
 *   · 网易云整条链路都在 music.163.com 内。
 * 且这份 cookieDomains 同时是**抓 Cookie 的清单**（下面轮询按它取），
 * 只收窄导航白名单会让"能导航的域"和"能读到 Cookie 的域"分成两套口径，
 * 反而更难审。残余风险是"同域兄弟站可被导航"，但仍限于腾讯/网易/B站
 * 自己的域，比"任意 http(s)"小两个量级。
 *
 * 注意后缀匹配用的是**带前导点**的 d（'.qq.com'）：'evilqq.com'.endsWith('.qq.com')
 * 为 false，'evil-douyinvod.com' 这类前缀碰撞不成立，别把判据"优化"成 startsWith。
 */
/**
 * QQ 登录窗何时可以关窗抓 cookie。
 * 身份字段（uin / wxuin）先到，播放密钥（qm_keyst / qqmusic_key）往往晚到。
 * 密钥一出现就抓；一直没有则等到 keyWaitMs 再抓，避免窗口永不关闭。
 *
 * @param {Array<{name: string, value: string}>} cookies
 * @param {{ waitedMs?: number, keyWaitMs?: number }} [opts]
 * @returns {{ capture: boolean, reason: string }}
 */
function qqLoginCaptureDecision(cookies, { waitedMs = 0, keyWaitMs = 15000 } = {}) {
  const header = (cookies || [])
    .filter(c => c && c.name && c.value)
    .map(c => `${c.name}=${c.value}`)
    .join('; ');
  const uin = pickCookieField(header, 'uin');
  const wxuin = pickCookieField(header, 'wxuin');
  const hasIdentity = (uin && uin.length > 3) || (wxuin && wxuin.length > 3);
  if (!hasIdentity) return { capture: false, reason: 'no-identity' };
  if (pickCookieField(header, 'qm_keyst', 'qqmusic_key')) {
    return { capture: true, reason: 'playback-key' };
  }
  if (waitedMs >= keyWaitMs) return { capture: true, reason: 'key-timeout' };
  return { capture: false, reason: 'wait-playback-key' };
}

function hostAllowed(u, config) {
  if (u.protocol !== 'https:') return false;
  const host = u.hostname;
  return config.cookieDomains.some(d =>
    host === d.replace(/^\./, '') || host.endsWith(d));
}

// 已挂过 webRequest 兜底的登录分区会话：同一 partition（如 login-qq）在重复打开
// 登录窗时复用同一个 Session，onBeforeRequest 重复注册会叠加监听器；按会话去重。
// 监听器闭包用的 config 来自稳定的 LOGIN_CONFIGS[platform]，跨次开窗是同一引用。
const hookedLoginSessions = new WeakSet();

/**
 * 打开登录子窗口
 * @param {string} platform  平台标识 (qq / netease / bilibili)
 * @param {BrowserWindow} parentWindow  父窗口（主窗口）
 * @returns {Promise<{success: boolean, cookie?: string, cookies?: object[], cancelled?: boolean, error?: string}>}
 */
async function openLoginWindow(platform, parentWindow) {
  const config = LOGIN_CONFIGS[platform];
  if (!config) {
    return { success: false, error: '不支持的平台: ' + platform };
  }

  const loginWin = new BrowserWindow({
    width: 1000,
    height: 760,
    parent: parentWindow || undefined,
    modal: false,
    title: config.title,
    backgroundColor: '#1a1a2e',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // M3: 独立内存会话 —— 原实现共用 defaultSession，clearStorageData
      // 会无差别清掉所有站点/其他平台登录态；不带 persist: 前缀意味着
      // 登录 Cookie 只活在本次登录窗口，抓到即弃，不落第二份。
      partition: `login-${platform}`,
    },
  });

  // M3: 页面内跳转同样限域（原先只有弹窗守卫，will-navigate 不设防，
  // 被诱导导航到 file:///内网 即可在本窗口上下文里读其他域）
  loginWin.webContents.on('will-navigate', (event, url) => {
    let ok = false;
    try { ok = hostAllowed(new URL(url), config); } catch (_e) { ok = false; }
    if (!ok) {
      logger.warn('[loginWindow] 拒绝越域导航:', url);
      event.preventDefault();
    }
  });

  // 服务端 30x 重定向由 will-redirect 管辖（will-navigate 对程序化 loadURL 起始
  // 导航与逐跳 302 不保证触发）。受信登录域若存在开放重定向，顶层被带到外域时
  // 同样拦下 —— 主框架 OAuth 跳转才是开放重定向 / UI redress 的威胁面。
  loginWin.webContents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame === false) return; // 子框架嵌入跳转不在本闸
    let ok = false;
    try { ok = hostAllowed(new URL(url), config); } catch (_e) { ok = false; }
    if (!ok) {
      logger.warn('[loginWindow] 拒绝越域重定向:', url);
      event.preventDefault();
    }
  });

  // 拦截窗口弹出（OAuth跳转时可能被强制新窗口打开）。
  // 只允许 http(s) 协议且域名限于该平台配置的 cookie 域，防止被导向
  // file://、内网地址或钓鱼页（登录窗口能读取这些域的 Cookie）。
  loginWin.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (hostAllowed(new URL(url), config)) {
        loginWin.webContents.loadURL(url);
      } else {
        logger.warn('[loginWindow] 拒绝弹出导航:', url);
      }
    } catch (_) {
      logger.warn('[loginWindow] 无效的弹出 URL:', url);
    }
    return { action: 'deny' };
  });

  // 内存分区会话天然无历史 Cookie；仍显式清一次以防同窗口期残留
  const ses = loginWin.webContents.session;
  try {
    // clearStorageData 的选项是 { storages: [...] }；未识别键会被忽略而清空全部存储。
    // 这里只清 Cookie，与注释里的意图一致。
    await ses.clearStorageData({ storages: ['cookies'] });
  } catch (e) {
    logger.warn('[loginWindow] clearStorageData failed:', e.message);
  }

  // 网络层兜底（与 will-navigate / will-redirect 复用同一个 hostAllowed 判据）：
  // webContents 事件对程序化 loadURL 起始导航、某些逐跳 30x / 开放重定向不保证都触发，
  // 在登录分区 webRequest 上对主框架请求再拦一次，外域在发出前 cancel。只盯 mainFrame：
  // 子框架 iframe、验证码、脚本 / 图片 / XHR 等子资源不能被这层误伤。
  if (!hookedLoginSessions.has(ses)) {
    hookedLoginSessions.add(ses);
    try {
      ses.webRequest.onBeforeRequest((details, callback) => {
        if (details.resourceType !== 'mainFrame') { callback({}); return; }
        // 浏览器初始空文档不是网络请求、也无 https 域，放行以免干扰窗口创建。
        if (details.url === 'about:blank') { callback({}); return; }
        let ok = false;
        try { ok = hostAllowed(new URL(details.url), config); } catch (_e) { ok = false; }
        if (ok) { callback({}); return; }
        logger.warn('[loginWindow] 网络层拒绝越域主框架请求:', details.url);
        callback({ cancel: true });
      });
    } catch (e) {
      hookedLoginSessions.delete(ses);
      logger.warn('[loginWindow] onBeforeRequest 兜底注册失败:', e && e.message);
    }
  }

  // 生命周期先于 loadURL 建立：closed 监听、轮询、5 分钟超时都在 loadURL 之前挂好。
  // 这样加载失败、loadURL 尚未 resolve 时用户提前关窗、加载期间超时都能 settle 并清理定时器。
  let resolveOutcome;
  const outcomePromise = new Promise((resolve) => { resolveOutcome = resolve; });
  let settled = false;
  let checkCount = 0;
  let identityAt = 0;
  let timeoutId = null;
  let checkInterval = null;

  // 统一出口：只 settle 一次，总是清理 interval + timeout；
  // 成功/失败/超时由这里关窗，用户取消来自 closed（窗口已销毁）不重复关。
  const finish = (result) => {
    if (settled) return;
    settled = true;
    if (checkInterval) {
      clearInterval(checkInterval);
      checkInterval = null;
    }
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (!result || !result.cancelled) {
      try {
        if (!loginWin.isDestroyed()) loginWin.close();
      } catch (_e) { /* 关窗失败不影响回包 */ }
    }
    resolveOutcome(result);
  };

  checkInterval = setInterval(async () => {
    if (settled) return;
    if (loginWin.isDestroyed()) {
      finish({ success: false, cancelled: true });
      return;
    }
    checkCount++;
    try {
      const allCookies = [];
      for (const domain of config.cookieDomains) {
        const cookies = await ses.cookies.get({ domain });
        allCookies.push(...cookies);
      }

      // 检测是否有关键登录字段
      const hasLoginField = config.detectFields.some(field =>
        allCookies.some(c => c.name === field && c.value && c.value.length > 3)
      );

      let shouldCapture = hasLoginField;
      let captureReason = 'login-field';
      if (platform === 'qq') {
        if (hasLoginField) {
          if (!identityAt) identityAt = Date.now();
        } else {
          identityAt = 0;
        }
        const decision = qqLoginCaptureDecision(allCookies, {
          waitedMs: identityAt ? Date.now() - identityAt : 0,
          keyWaitMs: config.keyWaitMs,
        });
        shouldCapture = decision.capture;
        captureReason = decision.reason;
      }

      if (shouldCapture && !settled) {
        const cookieStr = allCookies
          .filter(c => c.value)
          .map(c => `${c.name}=${c.value}`)
          .join('; ');

        logger.log('[loginWindow] 登录成功，捕获', allCookies.length, '个 Cookie（共检查', checkCount, '次，', captureReason, '）');
        finish({
          success: true,
          // Cookie 只在主进程内流转（open-login-window 会立即加密写入
          // cookieStore 并交给 api），不再附带逐条 value 的 cookies 数组：
          // 回包会经 contextBridge 进渲染层，渲染层没有任何使用场景。
          cookie: cookieStr,
        });
      }
    } catch (e) {
      logger.warn('[loginWindow] check cookies error:', e.message);
    }
  }, 1500);

  // 用户手动关闭窗口 → 取消登录
  loginWin.on('closed', () => {
    if (settled) return;
    logger.log('[loginWindow] 用户取消登录');
    finish({ success: false, cancelled: true });
  });

  // 超时 5 分钟（窗口已销毁但 closed 未触发时同样 resolve，避免 Promise 挂起）
  timeoutId = setTimeout(() => {
    timeoutId = null;
    if (settled) return;
    logger.log('[loginWindow] 登录超时');
    finish({ success: false, error: '登录超时（5分钟）' });
  }, 5 * 60 * 1000);

  // 加载登录页：loadURL 可能 reject（DNS/网络/会话错误），也可能长期 pending。
  // 用 try/catch + .catch 统一收口到 finish，且不阻塞 outcomePromise：
  // loadURL 未 resolve 前用户关窗也能立刻 settle，且 async 函数不会直接 reject。
  try {
    const loadResult = loginWin.loadURL(config.loginUrl);
    if (loadResult && typeof loadResult.catch === 'function') {
      loadResult.catch((e) => {
        finish({ success: false, error: (e && e.message) ? e.message : String(e) });
      });
    }
  } catch (e) {
    finish({ success: false, error: (e && e.message) ? e.message : String(e) });
  }

  return outcomePromise;
}

module.exports = { openLoginWindow, LOGIN_CONFIGS, hostAllowed, qqLoginCaptureDecision };