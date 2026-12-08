import type { SquadItem } from '@/schemas/squad';

// A config of a squad's subscription: one per key or balancer, named like the server does
// (model.SquadItem.SlotRef), so routes and templates can point at it.
export interface SquadSlot {
  ref: string;
  label: string;
  kind: 'key' | 'external' | 'balancer';
  index: number;
}

export function squadSlotRef(item: SquadItem): string | null {
  if (item.type === 'inbound' && item.route) return `key:${item.inboundId}:${item.route}`;
  if (item.type === 'inbound' || item.type === 'external') return `key:${item.inboundId}`;
  if (item.type === 'balancer') return `bal:${item.ref}`;
  return null;
}

export function squadSlots(
  items: SquadItem[],
  keyLabel: (inboundId: number, route: number) => string,
): SquadSlot[] {
  return items.flatMap((item, index): SquadSlot[] => {
    const ref = squadSlotRef(item);
    if (!ref) return [];
    if (item.type === 'balancer') return [{ ref, label: item.remark, kind: 'balancer', index }];
    if (item.type === 'external') {
      return [{ ref, label: item.remark || item.outboundTag, kind: 'external', index }];
    }
    if (item.type !== 'inbound') return [];
    return [{ ref, label: keyLabel(item.inboundId, item.route), kind: 'key', index }];
  });
}

export function newSquadRef(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(5));
  return (
    prefix +
    Array.from(bytes, (b) => b.toString(36).padStart(2, '0'))
      .join('')
      .slice(0, 8)
  );
}

// Gives balancers saved before refs existed one, so a route can scope to them right away.
export function withSquadRefs(items: SquadItem[]): SquadItem[] {
  return items.map((item) =>
    item.type === 'balancer' && !item.ref ? { ...item, ref: newSquadRef('b') } : item,
  );
}

// Mirrors model.Squad.DropSlotRef: a route left with an empty scope would widen to every config.
export function dropSquadSlot(items: SquadItem[], ref: string): SquadItem[] {
  return items.flatMap((item) => {
    if (item.type !== 'route' || item.scope.length === 0) return [item];
    const scope = item.scope.filter((r) => r !== ref);
    return scope.length === 0 ? [] : [{ ...item, scope }];
  });
}

// Mirrors model.Squad.OrderLineup: balancers, direct and block routes, key routes, keys.
export function lineupGroup(item: SquadItem): number {
  if (item.type === 'balancer') return 0;
  if (item.type === 'route') return item.target === 'key' ? 2 : 1;
  return 3;
}

export function orderLineup(items: SquadItem[]): SquadItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => lineupGroup(a.item) - lineupGroup(b.item) || a.index - b.index)
    .map(({ item }) => item);
}
