/**
 * core/errorBoundary.ts —— 渲染层错误归口
 *
 * 主进程已有 rejectionGuard 与 crash 处理，渲染层此前一个入口都没有：
 * watch 回调、事件回调里抛错只留在 devtools 里，用户看到白屏，主进程日志
 * 里一个字都没有。这里补齐三个入口（Vue errorHandler、window error、
 * unhandledrejection），统一做两件事：
 *   1. 经 IPC 的 renderer-error 通道送主进程写日志；
 *   2. 同一会话同一错误只弹一次 toast —— 用户可见反馈要克制，不刷屏。
 *
 * 取词走 core/translate（main.ts 启动时装入语言包的 t），这样本模块能被
 * node 单测直接 import。
 */
import type { App } from 'vue';
import { callSafe } from './bridge';
import { toast } from './toast';
import { t } from './translate';

export type RendererErrorKind = 'vue' | 'error' | 'unhandledrejection';

export interface RendererErrorReport {
  kind: RendererErrorKind;
  message: string;
  stack: string;
  info: string;
  source: string;
  line: number;
  col: number;
}

export interface ReportContext {
  info?: string;
  source?: string;
  line?: number;
  col?: number;
}

/** 契约字段上限：超长内容先在渲染层截断，避免畸形堆栈把日志撑爆 */
const MAX_MESSAGE = 2000;
const MAX_STACK = 4000;
const MAX_CONTEXT = 500;
/** 单会话最多上报条数：错误风暴时保证 UI 线程不被 IPC 与日志拖死 */
const MAX_REPORTS = 200;

const notified = new Set<string>();
let reports = 0;

function text(value: unknown, max: number): string {
  if (value === null || value === undefined) return '';
  let s: string;
  if (typeof value === 'string') s = value;
  else if (typeof value === 'object') {
    try {
      s = JSON.stringify(value) ?? String(value);
    } catch {
      s = String(value);
    }
  } else s = String(value);
  return s.slice(0, max);
}

function position(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** 把任意 throw 出来的东西收成可序列化、可去重的描述 */
export function describeError(err: unknown): { message: string; stack: string } {
  if (err && typeof err === 'object') {
    const o = err as { message?: unknown; stack?: unknown };
    const message = o.message !== undefined ? text(o.message, MAX_MESSAGE) : text(err, MAX_MESSAGE);
    return { message: message || 'Unknown error', stack: text(o.stack, MAX_STACK) };
  }
  const message = text(err, MAX_MESSAGE) || 'Unknown error';
  return { message, stack: '' };
}

function fingerprint(report: RendererErrorReport): string {
  const firstFrame = report.stack.split('\n')[1] || '';
  return `${report.kind}|${report.message}|${firstFrame.trim()}`;
}

export function buildRendererErrorReport(
  kind: RendererErrorKind,
  err: unknown,
  ctx: ReportContext = {},
): RendererErrorReport {
  const { message, stack } = describeError(err);
  return {
    kind,
    message,
    stack,
    info: text(ctx.info, MAX_CONTEXT),
    source: text(ctx.source, MAX_CONTEXT),
    line: position(ctx.line),
    col: position(ctx.col),
  };
}

/** 上报一次渲染层错误。同一会话同一签名只提示一次 toast。 */
export function reportRendererError(
  kind: RendererErrorKind,
  err: unknown,
  ctx: ReportContext = {},
): RendererErrorReport {
  const report = buildRendererErrorReport(kind, err, ctx);
  const fp = fingerprint(report);
  if (!notified.has(fp)) {
    notified.add(fp);
    toast.error(t('toast.rendererError'));
  }
  if (reports < MAX_REPORTS) {
    reports += 1;
    void callSafe('reportRendererError', [report]);
  }
  return report;
}

/** window 的错误事件宿主：真实 window 与测试替身都满足它 */
export interface ErrorEventHost {
  addEventListener(type: string, cb: (event: unknown) => void): void;
  removeEventListener(type: string, cb: (event: unknown) => void): void;
}

/**
 * 安装三个全局入口。返回解绑函数（仅供测试与热重载清理）。
 * 已有 app.config.errorHandler 会被覆盖：启动期尚未有其他安装者。
 */
export function installRendererErrorHandlers(app: App, host?: ErrorEventHost | null): () => void {
  app.config.errorHandler = (err, _instance, info) => {
    reportRendererError('vue', err, { info });
  };
  const target = host !== undefined
    ? host
    : typeof window !== 'undefined' ? (window as unknown as ErrorEventHost) : null;
  if (!target) return () => {};

  const onError = (event: unknown): void => {
    const e = (event || {}) as { error?: unknown; message?: unknown; filename?: unknown; lineno?: unknown; colno?: unknown };
    const err = e.error !== undefined && e.error !== null ? e.error : e.message;
    reportRendererError('error', err, {
      source: typeof e.filename === 'string' ? e.filename : '',
      line: typeof e.lineno === 'number' ? e.lineno : 0,
      col: typeof e.colno === 'number' ? e.colno : 0,
    });
  };
  const onRejection = (event: unknown): void => {
    const e = (event || {}) as { reason?: unknown };
    reportRendererError('unhandledrejection', e.reason);
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
