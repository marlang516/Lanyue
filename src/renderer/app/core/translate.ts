/**
 * core/translate.ts —— 词条翻译的晚绑定入口
 *
 * 为什么不让内核模块直接 import core/i18n：
 *   core/i18n.ts 用 `import zh from './lang/zh.json'` 读语言包。node --test
 *   不走 Vite —— JSON 模块在 node 下必须带 import 属性（with { type: 'json' }），
 *   所以凡是会被 node 单测直接 import 的内核模块（stores/player.ts 拉进来的
 *   toast / song / recent / format / dialog / crossfade / wire /
 *   playerSourceBadge）一旦静态引入 i18n，单测就 ERR_IMPORT_ATTRIBUTE_MISSING。
 *
 * 因此这里只留一个「谁来翻译」的插槽：应用启动时（main.ts）把 core/i18n 的
 * t() 装进来，内核模块在运行期取词。取词不缓存 —— 语言切换后重新取一次
 * 就是新文案，行为与直接 import i18n 一致。
 *
 * 组件与 store 仍然直接 `import { t } from '../core/i18n'`：
 * 那些文件不进 node 单测的加载路径。
 */
export type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

/** 未装翻译器时的占位实现：原样返回 key（node 单测不依赖语言包）。 */
const PASSTHROUGH: TranslateFn = (key) => key;

let translate: TranslateFn = PASSTHROUGH;
let langOf: () => string = () => 'zh';

/**
 * 装上翻译器。应用启动时调一次（main.ts）。
 * @param fn 语言包的取词函数（core/i18n 的 t）
 * @param lang 当前语言代码（core/i18n 的 getLang）；分档单位等场合要用
 */
export function setTranslate(fn: TranslateFn, lang?: () => string): void {
  translate = typeof fn === 'function' ? fn : PASSTHROUGH;
  if (typeof lang === 'function') langOf = lang;
}

/** 当前语言代码（zh / en）。未装翻译器时按 zh 处理。 */
export function currentLang(): string {
  return langOf();
}

/** 取词。未装翻译器时原样返回 key —— 单测里宁可露出 key，也不猜文案。 */
export function t(key: string, params: Record<string, unknown> = {}): string {
  return translate(key, params);
}
