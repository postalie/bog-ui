import { z } from 'zod';

// Mirrors model.MaxRouteVariantRoute: a standard UUID's own 3rd group starts at 0x1000,
// so routes below it never catch a client's unmodified link.
export const ROUTE_VARIANT_MAX = 0x0fff;
export const ROUTE_VARIANT_NAME_MAX = 64;
export const ROUTE_TARGET_KINDS = ['inbound', 'outbound', 'balancer'] as const;
export type RouteTargetKind = (typeof ROUTE_TARGET_KINDS)[number];

export const RouteVariantSchema = z.object({
  route: z.number().int().min(1, 'bog.routeVariants.errRoute').max(ROUTE_VARIANT_MAX, {
    message: 'bog.routeVariants.errRoute',
  }),
  name: z.string().trim().min(1, 'bog.routeVariants.errName').max(ROUTE_VARIANT_NAME_MAX, {
    message: 'bog.routeVariants.errName',
  }),
  target: z.string().regex(/^(inbound|outbound|balancer):.+$/, 'bog.routeVariants.errTarget'),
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
