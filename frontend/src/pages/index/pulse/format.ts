import i18next from 'i18next';

export function formatCount(value: number): string {
  return new Intl.NumberFormat(i18next.language || undefined).format(Math.round(value));
}

/** Bytes per second → a short bit-rate string such as "465 Мбит/с". */
export function formatBitrate(bytesPerSecond: number): { value: string; unit: string } {
  const bits = Math.max(0, bytesPerSecond) * 8;
  const fmt = (n: number, digits: number) =>
    new Intl.NumberFormat(i18next.language || undefined, {
      maximumFractionDigits: digits,
    }).format(n);
  if (bits >= 1e9) return { value: fmt(bits / 1e9, 2), unit: i18next.t('bog.unit.gbps') };
  if (bits >= 1e6)
    return { value: fmt(bits / 1e6, bits >= 1e8 ? 0 : 1), unit: i18next.t('bog.unit.mbps') };
  return { value: fmt(bits / 1e3, 0), unit: i18next.t('bog.unit.kbps') };
}

export function bitrateText(bytesPerSecond: number): string {
  const { value, unit } = formatBitrate(bytesPerSecond);
  return `${value} ${unit}`;
}

/** Stable pseudo-random number in [0, 1) derived from a string. */
export function hashUnit(seed: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}
