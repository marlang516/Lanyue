/**
 * core/job.ts —— 渲染层统一的后台 job 会话
 *
 * 主进程 job 层（src/main/jobs.js）通过 job-start / job-cancel 两条 invoke 与
 * job-progress / job-finished 两条推送暴露长任务。这里把「先订阅 → 再拿 jobId →
 * 丢掉别的任务的事件 → 终态解绑」这段协议收成一份，各 store 只处理自己的回包。
 */
import { callSafe, on } from './bridge';

export interface JobProgressPayload {
  jobId: string;
  kind: string;
  status: string;
  done: number;
  total: number;
}

/** 终态错误形状与 shared/errors.js 的 fail 一致 */
export interface JobFailure {
  error?: string;
  code?: string;
  fatal?: boolean;
}

export interface JobFinishedPayload extends JobProgressPayload {
  error?: JobFailure | null;
  result?: unknown;
}

export interface JobSessionHandlers {
  onProgress?: (_payload: JobProgressPayload) => void;
  onFinished: (_payload: JobFinishedPayload) => void;
  /** startJob 没拿到 jobId（未知任务类型、主进程拒绝、通信失败）时回调 */
  onStartFailed?: (_error: unknown) => void;
}

export interface JobSession {
  jobId: string;
  cancel: () => Promise<boolean>;
}

function asRecord(v: unknown): Record<string, unknown> {
  return (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
}

/** 从 startJob 失败回包或 fail 形错误里取可读文案 */
export function jobErrorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const e = (err as { error?: unknown }).error;
    if (typeof e === 'string') return e;
  }
  return '';
}

function toFinished(raw: Record<string, unknown>): JobFinishedPayload {
  return {
    jobId: String(raw.jobId || ''),
    kind: String(raw.kind || ''),
    status: String(raw.status || ''),
    done: Number(raw.done) || 0,
    total: Number(raw.total) || 0,
    error: (raw.error && typeof raw.error === 'object' ? raw.error : null) as JobFailure | null,
    result: raw.result,
  };
}

/** 启动一个 job 会话；返回 null 表示主进程没接住（已回调 onStartFailed） */
export async function startJobSession(
  kind: string,
  params: Record<string, unknown>,
  handlers: JobSessionHandlers,
): Promise<JobSession | null> {
  let jobId = '';
  let settled = false;
  const stash: Array<{ event: 'progress' | 'finished'; payload: unknown }> = [];
  let offProgress: () => void = () => {};
  let offFinished: () => void = () => {};

  const detach = (): void => {
    const offs = [offProgress, offFinished];
    offProgress = () => {};
    offFinished = () => {};
    for (const off of offs) {
      try { off(); } catch { /* 解绑失败不影响状态收尾 */ }
    }
  };

  const dispatch = (event: 'progress' | 'finished', payload: unknown): void => {
    if (settled) return;
    // 事件可能早于 startJob 的返回落地：先存着，拿到 jobId 后再按 id 过滤
    if (!jobId) {
      stash.push({ event, payload });
      return;
    }
    const raw = asRecord(payload);
    if (String(raw.jobId || '') !== jobId) return;
    if (event === 'progress') {
      handlers.onProgress?.({
        jobId,
        kind: String(raw.kind || kind),
        status: String(raw.status || 'running'),
        done: Number(raw.done) || 0,
        total: Number(raw.total) || 0,
      });
      return;
    }
    settled = true;
    detach();
    handlers.onFinished(toFinished(raw));
  };

  offProgress = on('onJobProgress', (payload) => dispatch('progress', payload));
  offFinished = on('onJobFinished', (payload) => dispatch('finished', payload));

  const r = await callSafe<Record<string, unknown> | null>('startJob', [kind, params], null);
  const id = r && typeof r.jobId === 'string' ? r.jobId : '';
  if (!id) {
    if (!settled) {
      settled = true;
      detach();
    }
    const error = r && r.error != null ? r.error : null;
    handlers.onStartFailed?.(error);
    return null;
  }
  jobId = id;
  for (const item of stash.splice(0)) dispatch(item.event, item.payload);

  return {
    jobId,
    cancel: async () => {
      if (settled) return false;
      const res = await callSafe<{ ok?: unknown } | null>('cancelJob', [jobId], null);
      return !!(res && res.ok === true);
    },
  };
}
