import type { TFunction } from 'i18next';

import type { InboundOption } from '@/schemas/client';
import type { SquadItem } from '@/schemas/squad';

// What a squad key hands out: an inbound's own config (route 0) or one of its UUID routes.
export interface KeyConfigChoice {
  route: number;
  label: string;
  defaultName: string;
}

function inboundName(option: InboundOption | undefined, id: number): string {
  return option?.remark || option?.tag || `#${id}`;
}

export function keyConfigChoices(
  t: TFunction,
  option: InboundOption | undefined,
  id: number,
): KeyConfigChoice[] {
  const name = inboundName(option, id);
  return [
    { route: 0, label: t('pages.squads.configOwn'), defaultName: name },
    ...(option?.routeVariants ?? []).map((variant) => ({
      route: variant.route,
      label: `${t('bog.routeVariants.route')} ${variant.route.toString(16).padStart(4, '0')} · ${variant.name}`,
      defaultName: `${name} · ${variant.name}`,
    })),
  ];
}

// The picked config, or a stand-in when its UUID route was removed from the inbound.
export function keyConfigChoice(
  t: TFunction,
  option: InboundOption | undefined,
  id: number,
  route: number,
): KeyConfigChoice & { missing: boolean } {
  const found = keyConfigChoices(t, option, id).find((choice) => choice.route === route);
  if (found) return { ...found, missing: false };
  const hex = route.toString(16).padStart(4, '0');
  return {
    route,
    label: `${t('bog.routeVariants.route')} ${hex}`,
    defaultName: inboundName(option, id),
    missing: true,
  };
}

// The title members see for a key: its own name, else the default for the picked config.
export function keyTitle(
  t: TFunction,
  option: InboundOption | undefined,
  id: number,
  route: number,
  remark: string,
): string {
  return remark || keyConfigChoice(t, option, id, route).defaultName;
}

// Labels the key slots of a lineup by the titles members see, for squadSlots.
export function squadKeyLabeler(
  t: TFunction,
  items: SquadItem[],
  optionFor: (id: number) => InboundOption | undefined,
): (id: number, route: number) => string {
  return (id, route) => {
    const key = items.find(
      (item) => item.type === 'inbound' && item.inboundId === id && item.route === route,
    );
    return keyTitle(t, optionFor(id), id, route, key?.type === 'inbound' ? key.remark : '');
  };
}
