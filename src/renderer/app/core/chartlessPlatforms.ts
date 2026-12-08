/**
 * 发现页没有榜单的平台。有榜的 id 由调用方传入，这里不写死平台名单。
 */
export function chartlessPlatformIds(liveIds: readonly string[], chartIds: readonly string[]): string[] {
  const charts = new Set(chartIds);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of liveIds) {
    const id = String(raw || '').trim();
    if (!id || charts.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
