import { z } from 'zod';

// Mirrors model.ValidRouteVariantRoute: 3rd-group values no RFC 9562 UUID uses as its own,
// version 0 (0001-0fff) or the undefined versions 9-15 (9000-ffff).
export const ROUTE_LEGACY_MAX = 0x0fff;
export const ROUTE_RANDOM_MIN = 0x9000;
export const ROUTE_RANDOM_MAX = 0xffff;

export function validRoute(route: number): boolean {
  return (
    Number.isInteger(route) &&
    ((route >= 1 && route <= ROUTE_LEGACY_MAX) ||
      (route >= ROUTE_RANDOM_MIN && route <= ROUTE_RANDOM_MAX))
  );
}

// A random unused route from 9000-ffff, so variant UUIDs look as random as the base one.
export function randomRoute(used: Iterable<number>): number {
  const taken = new Set(used);
  const span = ROUTE_RANDOM_MAX - ROUTE_RANDOM_MIN + 1;
  if (taken.size >= span) return 0;
  const buf = new Uint16Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const route = ROUTE_RANDOM_MIN + (buf[0] % span);
    if (!taken.has(route)) return route;
  }
}

export function formatRoute(route: number): string {
  return route.toString(16).padStart(4, '0');
}
export const ROUTE_VARIANT_NAME_MAX = 64;
export const ROUTE_TARGET_KINDS = ['inbound', 'bridge', 'outbound', 'balancer'] as const;
export type RouteTargetKind = (typeof ROUTE_TARGET_KINDS)[number];

export const RouteVariantSchema = z.object({
  route: z.number().refine(validRoute, 'bog.routeVariants.errRoute'),
  name: z.string().trim().min(1, 'bog.routeVariants.errName').max(ROUTE_VARIANT_NAME_MAX, {
    message: 'bog.routeVariants.errName',
  }),
  target: z
    .string()
    .regex(/^(inbound|bridge|outbound|balancer):.+$/, 'bog.routeVariants.errTarget'),
});
export type RouteVariant = z.infer<typeof RouteVariantSchema>;

export const RouteVariantListSchema = z.array(RouteVariantSchema).superRefine((list, ctx) => {
  const seen = new Set<number>();
  list.forEach((v, i) => {
    if (seen.has(v.route)) {
      ctx.addIssue({
        code: 'custom',
        path: [i, 'route'],
        message: 'bog.routeVariants.errDuplicate',
      });
    }
    seen.add(v.route);
  });
});

// Editing keeps half-filled rows, so the stored text is read loosely and checked on save.
const LooseRouteVariantSchema = z.object({
  route: z.number().catch(0),
  name: z.string().catch(''),
  target: z.string().catch(''),
});

export function parseRouteVariants(raw: string | null | undefined): RouteVariant[] {
  if (!raw || raw.trim() === '') return [];
  try {
    const parsed = z.array(LooseRouteVariantSchema).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function serializeRouteVariants(list: RouteVariant[]): string {
  return list.length === 0 ? '' : JSON.stringify(list);
}

export function splitRouteTarget(target: string): { kind: RouteTargetKind; tag: string } {
  const at = target.indexOf(':');
  const kind = target.slice(0, at) as RouteTargetKind;
  return ROUTE_TARGET_KINDS.includes(kind)
    ? { kind, tag: target.slice(at + 1) }
    : { kind: 'inbound', tag: '' };
}

// Mirror of the Go routeVariantRemark: the base remark, then the variant name.
export function routeVariantRemark(remark: string, name: string): string {
  return remark === '' ? name : `${remark} · ${name}`;
}
