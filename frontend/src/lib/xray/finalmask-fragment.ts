// A fragment mask is emitted in the one shape every xray-core accepts: single `packets`,
// `length`, `delay` and `maxSplit` ranges. Per-segment arrays crash older cores.
const RANGE_KEYS = ['packets', 'length', 'delay', 'maxSplit'] as const;

function lastFilled(list: unknown): string | undefined {
  if (!Array.isArray(list)) return undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    const value = typeof list[i] === 'string' ? list[i].trim() : '';
    if (value) return value;
  }
  return undefined;
}

// strictFragmentSettings folds `lengths`/`delays` arrays into their last entry (the one xray
// applies to every later segment) and drops blank ranges, which xray cannot parse.
export function strictFragmentSettings(settings: Record<string, unknown>): {
  next: Record<string, unknown>;
  changed: boolean;
} {
  const next: Record<string, unknown> = { ...settings };
  let changed = false;
  for (const [list, single] of [
    ['lengths', 'length'],
    ['delays', 'delay'],
  ] as const) {
    if (!(list in next)) continue;
    const folded = lastFilled(next[list]);
    if (folded !== undefined && !(typeof next[single] === 'string' && next[single])) {
      next[single] = folded;
    }
    delete next[list];
    changed = true;
  }
  for (const key of RANGE_KEYS) {
    const value = next[key];
    if (typeof value === 'number') {
      next[key] = String(value);
      changed = true;
    } else if (key in next && (typeof value !== 'string' || value.trim() === '')) {
      delete next[key];
      changed = true;
    } else if (typeof value === 'string' && value !== value.trim()) {
      next[key] = value.trim();
      changed = true;
    }
  }
  return { next, changed };
}
