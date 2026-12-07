import { z } from 'zod';

export const SquadStrategySchema = z.enum(['leastPing', 'leastLoad', 'random', 'roundRobin']);
export type SquadStrategy = z.infer<typeof SquadStrategySchema>;

// What a member's subscription link returns; balancers only exist in Xray JSON.
export const SquadFormatSchema = z.enum(['links', 'json']);
export type SquadFormat = z.infer<typeof SquadFormatSchema>;

// A named template a key or balancer uses instead of the squad's main one; '' keeps the main.
const SlotTemplateSchema = z.string().default('');

// Hides or renames one config of a key: route 0 is the key's own config, others its UUID routes.
export const SquadKeyConfigSchema = z.object({
  route: z.number().int().min(0).max(0xffff),
  off: z.boolean().default(false),
  name: z.string().trim().max(64, 'pages.squads.errConfigName').default(''),
});
export type SquadKeyConfig = z.infer<typeof SquadKeyConfigSchema>;

export const SquadKeyItemSchema = z.object({
  type: z.literal('inbound'),
  inboundId: z.number().int().positive(),
  template: SlotTemplateSchema,
  configs: z
    .array(SquadKeyConfigSchema)
    .nullish()
    .transform((v) => v ?? []),
});

export const SquadBalancerItemSchema = z.object({
  type: z.literal('balancer'),
  // Names the balancer for route scopes, since its position changes on reorder.
  ref: z.string().default(''),
  template: SlotTemplateSchema,
  remark: z
    .string()
    .trim()
    .min(1, 'pages.squads.errBalancerName')
    .max(256, 'pages.squads.errBalancerName'),
  strategy: SquadStrategySchema,
  inboundIds: z
    .array(
      z
        .number()
        .int()
        .refine((id) => id !== 0),
    )
    .min(1, 'pages.squads.errBalancerKeys'),
  // inboundId (stringified, as JSON object keys are) -> leastLoad cost; absent means 1.
  costs: z
    .record(z.string(), z.number().positive('pages.squads.errCost'))
    .nullish()
    .transform((v) => v ?? undefined),
});

export const SquadItemSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('route'),
    domains: z.array(z.string().trim().min(1).max(512)).max(1024).default([]),
    // Addresses, subnets or geoip:; a domain that resolves into one is routed too.
    ips: z.array(z.string().trim().min(1).max(512)).max(1024).default([]),
    target: z.enum(['direct', 'block', 'key']),
    inboundId: z.number().int().default(0),
    // The configs (squadSlotRef) the route applies to; empty applies it to every config.
    scope: z.array(z.string()).default([]),
  }),
  // An Xray template outbound handed to clients; its negative id lets balancers and routes name it.
  z.object({
    type: z.literal('external'),
    inboundId: z.number().int().negative().min(-1000000000),
    outboundTag: z.string().trim().min(1, 'pages.squads.errOutbound'),
    remark: z.string().default(''),
    template: SlotTemplateSchema,
  }),
  SquadKeyItemSchema,
  SquadBalancerItemSchema,
]);
export type SquadItem = z.infer<typeof SquadItemSchema>;

export const SQUAD_STATUS_KEYS = [
  'expired',
  'depleted',
  'disabled',
  'deviceLimit',
  'deviceBlocked',
  'hwidRequired',
] as const;
export type SquadStatusKey = (typeof SQUAD_STATUS_KEYS)[number];

// Per-squad overrides of the panel-wide subscription settings; empty means "as everyone".
export const SquadSettingsSchema = z.object({
  title: z.string().default(''),
  supportUrl: z.string().default(''),
  profileUrl: z.string().default(''),
  announce: z.string().default(''),
  updateHours: z.number().int().min(0).max(8760).default(0),
  headers: z
    .array(z.object({ name: z.string(), value: z.string() }))
    .nullish()
    .transform((v) => v ?? []),
  statusTemplates: z
    .record(z.string(), z.string())
    .nullish()
    .transform((v) => v ?? {}),
  deviceLimit: z.number().int().min(0).max(1000).default(0),
  jsonTemplate: z.string().default(''),
  templates: z
    .array(z.object({ id: z.string(), name: z.string(), json: z.string() }))
    .nullish()
    .transform((v) => v ?? []),
});
export type SquadTemplate = SquadSettings['templates'][number];
export type SquadSettings = z.infer<typeof SquadSettingsSchema>;
export const EMPTY_SQUAD_SETTINGS: SquadSettings = SquadSettingsSchema.parse({});
export type SquadBalancerItem = z.infer<typeof SquadBalancerItemSchema>;

export const SquadSchema = z.object({
  id: z.number(),
  name: z.string(),
  subFormat: SquadFormatSchema.catch('links'),
  items: z
    .array(SquadItemSchema)
    .nullish()
    .transform((v) => v ?? []),
  settings: SquadSettingsSchema.nullish().transform((v) => v ?? EMPTY_SQUAD_SETTINGS),
  members: z.number(),
  createdAt: z.number().optional(),
  updatedAt: z.number().optional(),
});
export type Squad = z.infer<typeof SquadSchema>;

export const SquadListSchema = z.array(SquadSchema);

function isJsonObjectOrEmpty(text: string): boolean {
  if (text.trim() === '') return true;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

export const SquadFormSchema = z
  .object({
    name: z.string().trim().min(1, 'pages.squads.errName').max(64, 'pages.squads.errName'),
    subFormat: SquadFormatSchema,
    items: z
      .array(SquadItemSchema)
      .refine(
        (items) => items.some((item) => item.type === 'inbound' || item.type === 'external'),
        'pages.squads.errNoKeys',
      )
      .refine(
        (items) =>
          items.every((item) => item.type !== 'route' || item.domains.length + item.ips.length > 0),
        'bog.routing.errEmpty',
      ),
    settings: SquadSettingsSchema.refine((settings) => isJsonObjectOrEmpty(settings.jsonTemplate), {
      message: 'pages.squads.errJsonTemplate',
      path: ['jsonTemplate'],
    }),
  })
  .refine(
    (squad) =>
      squad.subFormat === 'json' ||
      squad.items.every((item) => item.type !== 'balancer' && item.type !== 'route'),
    { message: 'pages.squads.errBalancersNeedJson', path: ['subFormat'] },
  );
export type SquadFormValues = z.infer<typeof SquadFormSchema>;
