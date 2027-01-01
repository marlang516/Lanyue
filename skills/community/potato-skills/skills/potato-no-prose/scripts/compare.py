"""Evaluate one pre-registered pair of prose variants. Never modifies files."""

import argparse
import json
import math
from statistics import median


def compare(full, short, probes, threshold=2):
    if len(full) != len(short) or len(full) < 3:
        raise ValueError("两组需要相同且至少各三次独立测量")
    if any(not math.isfinite(n) for n in [*full, *short, threshold]) or threshold < 0:
        raise ValueError("分数须为有限值，阈值不可为负")
    delta = median(full) - median(short)
    if probes == "unknown":
        verdict = "证据不足，暂缓剪枝"
    elif probes == "regressed":
        verdict = "完整说明未通过，先排查检查退步"
    elif probes == "ok":
        verdict = "保留完整说明" if delta >= threshold else "采用精简说明"
    else:
        raise ValueError("未知的自动检查状态")
    return {
        "完整中位数": median(full),
        "精简中位数": median(short),
        "完整减精简": delta,
        "建议": verdict,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--full", nargs="+", type=float, required=True)
    parser.add_argument("--short", nargs="+", type=float, required=True)
    parser.add_argument(
        "--probes", choices=["ok", "regressed", "unknown"], required=True
    )
    parser.add_argument("--threshold", type=float, default=2)
    args = parser.parse_args()
    try:
        print(json.dumps(compare(**vars(args)), ensure_ascii=False))
    except ValueError as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
