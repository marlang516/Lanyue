/**
 * node --test 不走 Vite，渲染层的无后缀 import（./bridge）和 .ts / .json 都解析不到。
 * 加载钩子只在 test/esm-ts-resolve.mjs 里有一份实现，这里只负责注册它，
 * 取代原先散在 6 个测试里逐字复制的 HOOK 字符串（以及从别的测试源码里抠字符串的写法）。
 */
import { register } from 'node:module';

export function registerEsmHook(parentURL = import.meta.url) {
  register(new URL('../esm-ts-resolve.mjs', import.meta.url).href, { parentURL });
}
