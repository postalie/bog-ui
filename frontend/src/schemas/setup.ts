import { z } from 'zod';

import { ROUTE_VARIANT_NAME_MAX } from '@/schemas/route-variant';

export const SETUP_PASSWORD_MIN = 8;
export const SETUP_PASSWORD_MAX = 128;
export const SETUP_CLIENT_MAX = 64;

const domainPattern =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export const SetupStateSchema = z.object({
  panelDomain: z.string().catch(''),
  subDomain: z.string().catch(''),
  nginxEnabled: z.boolean().catch(false),
  nginxFrontPort: z.number().catch(0),
  publicIPv4: z.string().catch(''),
  publicIPv6: z.string().catch(''),
  username: z.string().catch(''),
  realityTargets: z.array(z.string()).catch([]),
  outbounds: z.array(z.string()).catch([]),
  balancers: z.array(z.string()).catch([]),
  frontInboundId: z.number().catch(0),
  postgresAvailable: z.boolean().catch(false),
});
export type SetupState = z.infer<typeof SetupStateSchema>;

export const SetupJobSchema = z.object({
  id: z.string(),
  status: z.string(),
  error: z.string().optional(),
});
export type SetupJob = z.infer<typeof SetupJobSchema>;

export const SetupFrontResultSchema = z.object({
  inboundId: z.number(),
  tag: z.string(),
  subscriptionUrl: z.string().catch(''),
});
export type SetupFrontResult = z.infer<typeof SetupFrontResultSchema>;

export const SetupFinishSchema = z.object({
  username: z.string().catch(''),
  restarting: z.boolean().catch(false),
  databaseError: z.string().catch(''),
});

export const SetupDsnSchema = z
  .string()
  .trim()
  .regex(/^postgres(ql)?:\/\/\S+$/, 'bog.setup.errDsn');

export const SetupSubDomainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(253, 'bog.setup.errDomain')
  .regex(domainPattern, 'bog.setup.errDomain');

export const SetupCredentialFields = z.object({
  username: z.string().trim().min(1, 'bog.setup.errUsername').max(256, 'bog.setup.errUsername'),
  password: z
    .string()
    .min(SETUP_PASSWORD_MIN, 'bog.setup.errPassword')
    .max(SETUP_PASSWORD_MAX, 'bog.setup.errPassword'),
  confirm: z.string(),
});

export const SetupCredentialsSchema = SetupCredentialFields.refine(
  (v) => v.password === v.confirm,
  {
    path: ['confirm'],
    message: 'bog.setup.errConfirm',
  },
);
export type SetupCredentials = z.infer<typeof SetupCredentialsSchema>;

export const SetupRouteRowSchema = z.object({
  route: z.number(),
  name: z.string().trim().min(1, 'bog.routeVariants.errName').max(ROUTE_VARIANT_NAME_MAX, {
    message: 'bog.routeVariants.errName',
  }),
  target: z.string().regex(/^(outbound|balancer):.+$/, 'bog.routeVariants.errTarget'),
});

export const SETUP_FRONT_SECURITIES = ['tls', 'reality'] as const;

export const SetupFrontSchema = z.object({
  security: z.enum(SETUP_FRONT_SECURITIES),
  domain: z.string().trim().toLowerCase().max(253, 'bog.setup.errDomain'),
  target: z
    .string()
    .trim()
    .regex(/^[^\s:]+:\d{1,5}$/, 'bog.setup.errTarget'),
  serverName: z.string().trim().toLowerCase().max(253, 'bog.setup.errDomain'),
  address: z.string().trim().max(253, 'bog.setup.errAddress'),
  clientEmail: z.string().trim().max(SETUP_CLIENT_MAX, 'bog.setup.errClient'),
  routes: z.array(SetupRouteRowSchema),
});
export type SetupFrontForm = z.infer<typeof SetupFrontSchema>;

// 0-4: length and character variety, the hint shown under the password field.
export function passwordStrength(password: string): number {
  if (password.length === 0) return 0;
  let score = password.length >= SETUP_PASSWORD_MIN ? 1 : 0;
  if (password.length >= 12) score++;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(password)).length;
  if (classes >= 2) score++;
  if (classes >= 3 && password.length >= 14) score++;
  return Math.min(score, 4);
}
