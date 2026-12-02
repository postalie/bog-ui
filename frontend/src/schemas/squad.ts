import { z } from 'zod';

export const SquadStrategySchema = z.enum(['leastPing', 'leastLoad', 'random', 'roundRobin']);
export type SquadStrategy = z.infer<typeof SquadStrategySchema>;

// What a member's subscription link returns; balancers only exist in Xray JSON.
export const SquadFormatSchema = z.enum(['links', 'json']);
export type SquadFormat = z.infer<typeof SquadFormatSchema>;

export const SquadKeyItemSchema = z.object({
  type: z.literal('inbound'),
  inboundId: z.number().int().positive(),
});

export const SquadBalancerItemSchema = z.object({
  type: z.literal('balancer'),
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
    domains: z.array(z.string().trim().min(1).max(512)).min(1).max(1024),
    target: z.enum(['direct', 'block', 'key']),
    inboundId: z.number().int().default(0),
  }),
  // An Xray template outbound handed to clients; its negative id lets balancers and routes name it.
  z.object({
    type: z.literal('external'),
    inboundId: z.number().int().negative().min(-1000000000),
    outboundTag: z.string().trim().min(1, 'pages.squads.errOutbound'),
    remark: z.string().default(''),
  }),
  SquadKeyItemSchema,
  SquadBalancerItemSchema,
]);
export type SquadItem = z.infer<typeof SquadItemSchema>;
export type SquadBalancerItem = z.infer<typeof SquadBalancerItemSchema>;

export const SquadSchema = z.object({
  id: z.number(),
  name: z.string(),
  subFormat: SquadFormatSchema.catch('links'),
  items: z
    .array(SquadItemSchema)
    .nullish()
    .transform((v) => v ?? []),
  jsonPatch: z
    .string()
    .nullish()
    .transform((v) => v ?? ''),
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
      ),
    jsonPatch: z.string().refine(isJsonObjectOrEmpty, 'pages.squads.errJsonPatch'),
  })
  .refine(
    (squad) =>
      squad.subFormat === 'json' ||
      squad.items.every((item) => item.type !== 'balancer' && item.type !== 'route'),
    { message: 'pages.squads.errBalancersNeedJson', path: ['subFormat'] },
  );
export type SquadFormValues = z.infer<typeof SquadFormSchema>;
