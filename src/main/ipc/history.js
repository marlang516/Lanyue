/**
 * 下载历史 IPC
 *
 * 注册：query-history / history-stats / clear-history / remove-history
 *
 * query-history 的 opts 是自由对象（契约 t.obj()），由此多接一个只读开关
 * markMissing：渲染层要如实告诉用户"这条记录的文件已经不在磁盘上了"，而渲染层没有
 * fs，判活只能在主进程做 —— 为此开新通道不值当，判活也只是查询结果上的一个附加字段。
 */

const { handle } = require('./register');
const history = require('../../utils/history');
const { markMissing, pickDeadEntries } = require('../../utils/deadRefs');
// 主进程即 UI 线程：判活必须异步 stat
const fsa = require('../../utils/fsAsync');
const logger = require('../../utils/logger');
const tombstoneStore = require('../tombstoneStore');

function register() {
  handle('query-history', async (_, opts) => {
    const o = opts || {};
    let result;
    try {
      result = history.query(o);
    } catch (e) {
      // 坏行已在 history 内部跳过；这里兜的是库文件损坏/句柄失效一类故障：
      // 历史页应显示空列表 + 错误，而不是整个 IPC reject 成「永远打不开」。
      logger.warn('[query-history] 读取失败，返回空页:', e instanceof Error ? e.message : e);
      return { items: [], total: 0, error: e instanceof Error ? e.message : String(e) };
    }
    /** @type {{ items: Array<Record<string, unknown>>, total: number, deadEntries?: unknown }} */
    const out = /** @type {never} */ (result);
    if (!o.markMissing) return out;
    try {
      out.items = await markMissing(out.items || [], fsa.exists);
      // 「哪些算可删的死账」这条规则只许有一处（渲染层再抄一份必然漂移）：
      // 主进程判完顺手把待删清单算好带上，前端只管报数、确认、送进 remove-history。
      out.deadEntries = pickDeadEntries(out.items);
    } catch (e) {
      // 判活失败不该让整页历史打不开：照常返回，只是少了 missing / deadEntries
      logger.warn('[query-history] 判活失败:', e instanceof Error ? e.message : e);
    }
    return out;
  });
  handle('history-stats', () => history.stats());
  handle('clear-history', () => {
    // 先取快照再清：清空也要逐条记墓碑，否则其它设备会同步回来。
    // 快照读不出来也必须能把库清掉 —— 否则「一条坏数据」会同时废掉
    // 历史页与用户唯一的手动恢复路径（2026-12-12 评审 M-9）。
    /** @type {Array<Record<string, unknown> | null>} */
    let removed = [];
    try {
      removed = history.query({ limit: history.MAX_ENTRIES }).items;
    } catch (e) {
      logger.warn('[clear-history] 快照失败，仍执行清空（本次无墓碑可记）:', e instanceof Error ? e.message : e);
    }
    history.clear();
    for (const e of removed) {
      if (e && e.id != null && e.source) tombstoneStore.recordTombstoneFor('history', e.id + ':' + e.source);
    }
    return true;
  });
  handle('remove-history', (_, entries) => {
    const removed = history.remove(entries);
    if (removed > 0 && Array.isArray(entries)) {
      for (const e of entries) {
        if (e && e.id != null && e.source) tombstoneStore.recordTombstoneFor('history', e.id + ':' + e.source);
      }
    }
    return { removed };
  });
}

module.exports = { register };
