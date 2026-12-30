/**
 * core/dialog.ts —— 确认框 / 输入框的 Promise 封装
 *
 * 用法：
 *   if (await confirmDialog({ title: '移除歌曲', body: '...', danger: true })) ...
 *   const name = await promptDialog({ title: '歌单名称', value: '未命名' });
 *
 * 渲染由 components/shell/DialogHost.vue 负责，一次只允许一个活动对话框
 * （桌面端栈式弹窗会让焦点与 Esc 处理互相打架，旧层为此踩过坑）。
 */
import { reactive } from 'vue';
import { t } from './translate';

/** confirm：确定/取消；prompt：确认后返回输入值；pick：点选项返回其 id；info：只读 */
export type DialogKind = 'confirm' | 'prompt' | 'pick' | 'info';

export interface DialogRow {
  label: string;
  value: string;
}

export interface DialogOption {
  id: string;
  label: string;
  hint?: string;
}

export interface DialogOptions {
  /** 默认按 confirm 处理 */
  kind?: DialogKind;
  title?: string;
  body?: string;
  okText?: string;
  cancelText?: string;
  danger?: boolean;
  inputLabel?: string;
  /** prompt 的初始输入值 */
  value?: string | null;
  placeholder?: string;
  /** info 对话框的只读字段行 */
  rows?: DialogRow[];
  /** pick 对话框的候选项 */
  options?: DialogOption[];
}

interface DialogState {
  open: boolean;
  kind: DialogKind;
  title: string;
  body: string;
  okText: string;
  cancelText: string;
  danger: boolean;
  inputLabel: string;
  inputValue: string;
  placeholder: string;
  rows: DialogRow[];
  options: DialogOption[];
  /** 当前等待结单的 Promise resolve；无活动对话框时 null */
  resolve: ((value: unknown) => void) | null;
}

export const dialogState = reactive<DialogState>({
  open: false,
  kind: 'confirm', // confirm | prompt | pick | info
  title: '',
  body: '',
  // 默认文案在 openDialog 里按当前语言取；这里留空避免模块加载时定死语言。
  okText: '',
  cancelText: '',
  danger: false,
  inputLabel: '',
  inputValue: '',
  placeholder: '',
  rows: [],
  options: [],
  resolve: null,
});

function openDialog(opts: DialogOptions): Promise<unknown> {
  return new Promise<unknown>((resolve) => {
    // 已有对话框：先按取消结掉上一个，避免 Promise 永久挂起
    if (dialogState.open && dialogState.resolve) {
      dialogState.resolve(dialogState.kind === 'prompt' || dialogState.kind === 'pick' ? null : false);
    }
    Object.assign(dialogState, {
      open: true,
      kind: opts.kind || 'confirm',
      title: opts.title || '',
      body: opts.body || '',
      okText: opts.okText !== undefined ? opts.okText : t('common.confirm'),
      cancelText: opts.cancelText || t('local.cancel'),
      danger: !!opts.danger,
      inputLabel: opts.inputLabel || '',
      inputValue: opts.value ?? '',
      placeholder: opts.placeholder || '',
      rows: Array.isArray(opts.rows) ? opts.rows : [],
      options: Array.isArray(opts.options) ? opts.options : [],
      resolve,
    });
  });
}

export function confirmDialog(opts: DialogOptions = {}): Promise<boolean> {
  return openDialog({ kind: 'confirm', ...opts }) as Promise<boolean>;
}

export function promptDialog(opts: DialogOptions = {}): Promise<string | null> {
  return openDialog({ kind: 'prompt', ...opts }) as Promise<string | null>;
}

/** 只读信息对话框：字段行 + 关闭按钮 */
export function infoDialog(opts: DialogOptions = {}): Promise<boolean> {
  return openDialog({ kind: 'info', okText: t('common.gotIt'), cancelText: '', ...opts }) as Promise<boolean>;
}

export function alertDialog(opts: DialogOptions = {}): Promise<boolean> {
  return openDialog({ kind: 'confirm', okText: t('common.gotIt'), cancelText: '', ...opts }) as Promise<boolean>;
}

/** 选项对话框：点中某项返回其 id，取消/关闭返回 null */
export function pickDialog(opts: DialogOptions & { options: DialogOption[] }): Promise<string | null> {
  return openDialog({ ...opts, kind: 'pick', okText: '' }) as Promise<string | null>;
}

/** 由 DialogHost 调用；pick 对话框把点中的 option id 作为 value 传入 */
export function settleDialog(ok: boolean, value?: string): void {
  const { kind, resolve, inputValue } = dialogState;
  dialogState.open = false;
  if (resolve) {
    if (kind === 'prompt') resolve(ok ? inputValue : null);
    else if (kind === 'pick') resolve(ok && typeof value === 'string' ? value : null);
    else resolve(!!ok);
  }
  dialogState.resolve = null;
}