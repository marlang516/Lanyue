/**
 * node --test 不走 Vite，渲染层的无后缀 import（./bridge）和 .ts / .json 都解析不到。
 * 给直接 import 新层 .ts / 语言包 .json 的测试共用（播放器时序 runner、发现页、歌词时钟…），
 * 只补扩展名与 JSON 模块化，不改生产模块的引用写法。
 */
export async function resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('.json')) {
    const r = await nextResolve(specifier, context);
    return { ...r, format: 'module', shortCircuit: true };
  }
  const bare = specifier.startsWith('.') && !/\.(?:js|mjs|cjs|ts|json|node)$/.test(specifier);
  if (!bare) return nextResolve(specifier, context);
  let lastErr;
  for (const ext of ['.ts', '.js', '.mjs']) {
    try {
      return await nextResolve(specifier + ext, context);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('.json')) {
    const { readFile } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const text = await readFile(fileURLToPath(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: 'export default ' + text + ';' };
  }
  return nextLoad(url, context);
}
