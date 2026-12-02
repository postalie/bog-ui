import { z } from 'zod';
import { ExternalInboundSchema } from '@/generated/zod';

export { ExternalInboundSchema };
export type ExternalInbound = z.infer<typeof ExternalInboundSchema>;
export const ExternalInboundLinkSchema = z
  .string()
  .trim()
  .max(8192, 'bog.externalCatalog.invalidLink')
  .refine((value) => {
    try {
      const url = new URL(value);
      const port = Number(url.port);
      return (
        url.protocol === 'vless:' &&
        !!url.username &&
        !url.password &&
        !!url.hostname &&
        port > 0 &&
        port <= 65535
      );
    } catch {
      return false;
    }
  }, 'bog.externalCatalog.invalidLink');
export const ExternalInboundFormSchema = ExternalInboundSchema.omit({ id: true }).extend({
  name: z
    .string()
    .trim()
    .min(1, 'bog.externalCatalog.invalidName')
    .max(256, 'bog.externalCatalog.invalidName'),
  uri: ExternalInboundLinkSchema,
});
export type ExternalInboundForm = z.infer<typeof ExternalInboundFormSchema>;
