import { z } from 'zod';

import { parseNodeEndpoint } from '@/lib/nodes/endpoint';

export const NodeRecordSchema = z
  .object({
    id: z.number(),
    name: z.string().optional(),
    remark: z.string().optional(),
    scheme: z.string().optional(),
    address: z.string().optional(),
    port: z.number().optional(),
    basePath: z.string().optional(),
    apiToken: z.string().optional(),
    hasApiToken: z.boolean().optional(),
    enable: z.boolean().optional(),
    status: z.string().optional(),
    latencyMs: z.number().optional(),
    // ISO country of the node address, from the panel's geoip.dat.
    country: z.string().optional(),
    cpuPct: z.number().optional(),
    memPct: z.number().optional(),
    diskPct: z.number().optional(),
    // Validity (unix seconds) of the certificate the node's panel answers with; 0 over HTTP.
    certNotBefore: z.number().optional(),
    certNotAfter: z.number().optional(),
    // Whether the node enforces per-client IP limits; null/absent from older node builds.
    fail2banUsable: z.boolean().nullish(),
    // Whether the node runs the nginx SNI router; null/absent from older node builds.
    nginxRouter: z.boolean().nullish(),
    netDown: z.number().optional(),
    heartbeatAgeMillis: z.number().nonnegative().optional(),
    netUp: z.number().optional(),
    xrayVersion: z.string().optional(),
    panelVersion: z.string().optional(),
    uptimeSecs: z.number().optional(),
    unavailableMetrics: z.array(z.string()).optional(),
    inboundCount: z.number().optional(),
    clientCount: z.number().optional(),
    onlineCount: z.number().optional(),
    // Clients online on the node itself, including inbounds this panel does not sync.
    onlineTotalCount: z.number().optional(),
    activeCount: z.number().optional(),
    disabledCount: z.number().optional(),
    depletedCount: z.number().optional(),
    lastHeartbeat: z.number().optional(),
    lastError: z.string().optional(),
    // Xray state captured from the remote node's own /panel/api/server/status.
    // Lets the nodes list show a distinct indicator when the panel API is reachable
    // (status=online) but the Xray core on that node has failed.
    xrayState: z.string().optional(),
    xrayError: z.string().optional(),
    allowPrivateAddress: z.boolean().optional(),
    tlsVerifyMode: z.enum(['verify', 'skip', 'pin', 'mtls']).optional(),
    pinnedCertSha256: z.string().optional(),
    inboundSyncMode: z.enum(['all', 'selected']).optional(),
    // Backend serializes a nil []string as null for nodes saved before #5178.
    inboundTags: z.array(z.string()).nullish(),
    outboundTag: z.string().optional(),
    autoUpdate: z.boolean().optional(),
    autoUpdateChannel: z.enum(['release', 'dev']).optional(),
    autoUpdateTime: z.string().optional(),
    autoUpdateDays: z.string().optional(),
    autoUpdateLastAt: z.number().optional(),
    autoUpdateLastResult: z.string().optional(),
    // Multi-hop node tree (#4983): a node's stable GUID, its parent's GUID, and
    // whether it's a read-only transitive sub-node surfaced from a downstream node.
    guid: z.string().optional(),
    parentGuid: z.string().optional(),
    transitive: z.boolean().optional(),
  })
  .loose();

export const NodeListSchema = z.array(NodeRecordSchema);

export const ProbeResultSchema = z
  .object({
    status: z.string(),
    unavailableMetrics: z.array(z.string()).optional(),
    latencyMs: z.number().optional(),
    xrayVersion: z.string().optional(),
    error: z.string().optional(),
    // Present on successful probe; used to surface "connected to panel, but xray failed on node".
    xrayState: z.string().optional(),
    xrayError: z.string().optional(),
  })
  .loose();

// What "fetch and pin" learns about the node's current certificate (unix seconds).
export const NodeCertFingerprintSchema = z
  .object({
    sha256: z.string(),
    notBefore: z.number(),
    notAfter: z.number(),
    caIssued: z.boolean(),
    validForAddress: z.boolean(),
    names: z.array(z.string()),
  })
  .loose();

export const NodeFormSchema = z
  .object({
    id: z.number().optional(),
    name: z.string().trim().min(1, 'pages.nodes.toasts.fillRequired'),
    remark: z.string().optional(),
    scheme: z.enum(['http', 'https']),
    address: z.string().trim().min(1, 'pages.nodes.toasts.fillRequired'),
    port: z.number().int().min(1).max(65535),
    basePath: z.string(),
    // mTLS nodes authenticate via the client certificate, so the token is optional
    // there; every other verify mode still requires one (matches remote.do()).
    apiToken: z.string().trim(),
    hasStoredToken: z.boolean().optional().default(false),
    enable: z.boolean(),
    allowPrivateAddress: z.boolean(),
    tlsVerifyMode: z.enum(['verify', 'skip', 'pin', 'mtls']),
    pinnedCertSha256: z.string().optional().default(''),
    inboundSyncMode: z.enum(['all', 'selected']).optional().default('all'),
    // Unmounted when sync mode is "all" (absent from antd onFinish values) and
    // serialized as null by the backend for a nil slice — tolerate both.
    inboundTags: z
      .array(z.string())
      .nullish()
      .transform((tags) => tags ?? []),
    outboundTag: z.string().optional(),
    autoUpdate: z.boolean().optional().default(false),
    autoUpdateChannel: z.enum(['release', 'dev']).optional().default('release'),
    autoUpdateTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'pages.nodes.autoUpdateTimeInvalid')
      .optional()
      .default('04:00'),
    autoUpdateDays: z.array(z.number().int().min(0).max(6)).optional().default([]),
  })
  .superRefine((val, ctx) => {
    if (val.tlsVerifyMode !== 'mtls' && val.apiToken.length === 0 && !val.hasStoredToken) {
      ctx.addIssue({
        code: 'custom',
        path: ['apiToken'],
        message: 'pages.nodes.toasts.fillRequired',
      });
    }
  });

// The single "address" field of the node dialog: scheme, host, port and base path in one URL.
export const NodeEndpointInputSchema = z
  .string()
  .trim()
  .min(1, 'pages.nodes.endpointInvalid')
  .refine((value) => parseNodeEndpoint(value) !== null, 'pages.nodes.endpointInvalid');

export type NodeRecord = z.infer<typeof NodeRecordSchema>;
export type ProbeResult = z.infer<typeof ProbeResultSchema>;
export type NodeCertFingerprint = z.infer<typeof NodeCertFingerprintSchema>;
export type NodeFormValues = z.infer<typeof NodeFormSchema>;
