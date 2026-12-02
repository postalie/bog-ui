import { z } from 'zod';

// One reason the core would not run a config: where the check failed and what it said.
export const ConfigProblemSchema = z.object({
  source: z.string(),
  message: z.string(),
});
export type ConfigProblem = z.infer<typeof ConfigProblemSchema>;

export const ConfigCheckSchema = z.object({
  problems: z.array(ConfigProblemSchema).min(1),
  // False when the panel cannot even store the config, so forcing it would change nothing.
  forceable: z.boolean().catch(true),
});
