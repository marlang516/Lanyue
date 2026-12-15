/**
 * core/handoffSeal.ts —— 单源交接进行中的封印
 *
 * 从 stores/player.ts 抽出的一块状态。交接把出声元素从 from 换成 to 的
 * 那一小段里，元素自己的 pause / play / ended / error 不是用户操作，
 * 不能改播放状态、也不能推进队列。
 *
 * 为什么单独成模块：这段必须短、必须成对。漏掉 end() 会留下「永久封印」
 * （进度不走、暂停没反应、播完不切下一首）。收敛成对象后，开始和结束
 * 都有名字，也能脱离 DOM 单测。
 */

export interface HandoffSeal {
  /** 交接进行中：这段时间元素的 pause / play 不是用户操作。 */
  readonly active: boolean;
  /** 开始一次交接封印。重复 begin 仍是封印中。 */
  begin(): void;
  /** 交接收口，无论成功失败都要调用。 */
  end(): void;
}

export function createHandoffSeal(): HandoffSeal {
  let active = false;
  return {
    get active() { return active; },
    begin() { active = true; },
    end() { active = false; },
  };
}
