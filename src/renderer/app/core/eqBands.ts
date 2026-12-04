/**
 * core/eqBands.ts —— EQ 五段频段定义（**唯一事实来源**）
 *
 * 家：共享内核。原先住在旧层 src/renderer/js/playback/eqBands.js，
 * 旧层整层删除后它的家在 app/core —— 音频池（audioPool.ts）要按它装配
 * 滤波链，两边共用这一份定义才不会出现两份数值各自漂移。
 *
 * 为什么抽出来
 * ------------
 * 此前 EQ_BANDS 在 engine.js:50-56 内联定义，注释写着「必须与
 * player/eq.js:36-42 逐字一致。这里复制而不是 import，是因为 eq.js 依赖
 * DOM，而引擎的硬约束是零 DOM 依赖」。
 *
 * 也就是说：当时为了绕开 eq.js 的 DOM 依赖，**复制**了一份定义，
 * 并靠一条守卫测试保证两份不漂移。交叉淡入淡出引入了第三个使用方
 * （audioPool），复制会变成三份。
 *
 * 正确的解法：把纯数据抽到这个零依赖模块里，让各使用方直接 import，
 * 谁都不再复制，漂移从「靠测试盯」变成「结构上不可能」。
 *
 * 频段数值本身**一个字都没改**：与原 engine.js:50-56 完全一致，
 * 改它等于改 EQ 曲线手感。
 */

/** EQ 的一段频带：中心频率 + WebAudio 滤波类型 */
export interface EqBand {
  /** 中心频率（Hz） */
  freq: number;
  /** WebAudio BiquadFilterNode 的滤波器类型 */
  type: BiquadFilterType;
}

/**
 * EQ 五段频段定义。
 *
 * 链序固定：lowshelf → peaking×3 → highshelf。
 * 与原 engine.js 逐字一致（freq / type / Q=1）。
 */
export const EQ_BANDS: readonly EqBand[] = Object.freeze([
  { freq: 60, type: 'lowshelf' },
  { freq: 230, type: 'peaking' },
  { freq: 910, type: 'peaking' },
  { freq: 3600, type: 'peaking' },
  { freq: 14000, type: 'highshelf' },
]);
