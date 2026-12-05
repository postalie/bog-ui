import { z } from 'zod';

export const PanelReleaseSchema = z.object({
  tag: z.string(),
  name: z.string().catch(''),
  prerelease: z.boolean().catch(false),
  commit: z.string().catch(''),
  publishedAt: z.number().catch(0),
  url: z.string().catch(''),
});
export type PanelRelease = z.infer<typeof PanelReleaseSchema>;

export const PanelUpdateInfoSchema = z.object({
  current: z.string().catch(''),
  currentCommit: z.string().catch(''),
  repo: z.string().catch(''),
  canUpdate: z.boolean().catch(false),
  reason: z.string().optional(),
  releases: z.array(PanelReleaseSchema).catch([]),
});
export type PanelUpdateInfo = z.infer<typeof PanelUpdateInfoSchema>;

export const PanelUpdateStatusSchema = z.object({
  runId: z.string().catch(''),
  state: z.string().catch('unknown'),
  exitCode: z.number().catch(0),
  finishedAt: z.number().catch(0),
});

export const NodeUpdateResultSchema = z.object({
  nodeId: z.number(),
  name: z.string().catch(''),
  runId: z.string().optional(),
  result: z.string(),
  error: z.string().optional(),
});
