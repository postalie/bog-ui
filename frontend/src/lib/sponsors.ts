import type { Sponsor } from '@/generated/types';

export type SponsorSlot = 'dashboard' | 'page' | 'login';

export function pickLocale(map: Record<string, string> | undefined, lang: string): string {
  if (!map) return '';
  const short = lang.split('-')[0].toLowerCase();
  return map[lang] || map[short] || map.en || '';
}

export function sponsorsForSlot(sponsors: Sponsor[], slot: SponsorSlot): Sponsor[] {
  return sponsors.filter((s) => s.slots.includes(slot));
}
