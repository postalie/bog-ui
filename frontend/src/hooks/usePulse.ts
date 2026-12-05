import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

import { HttpUtil } from '@/utils';
import { parseMsg } from '@/utils/zodValidate';
import { keys } from '@/api/queryKeys';
import { useStatusQuery } from '@/api/queries/useStatusQuery';
import { useNodesQuery } from '@/api/queries/useNodesQuery';
import type { NodeRecord } from '@/api/queries/useNodesQuery';
import { ClientPageResponseSchema } from '@/schemas/client';
import type { ClientsSummary } from '@/schemas/client';
import { USAGE_CRIT_PERCENT, USAGE_WARN_PERCENT } from '@/models/status';
import type { Status } from '@/models/status';

const SUMMARY_POLL_MS = 15000;

export type PulseSeverity = 'critical' | 'warning' | 'info';

export type PulseAction =
  | { kind: 'restartXray' }
  | { kind: 'restartNodeXray'; nodeId: number }
  | { kind: 'openFirewallPort'; port: number; proto: string }
  | { kind: 'navigate'; to: string };

export interface PulseIssue {
  key: string;
  severity: PulseSeverity;
  title: string;
  detail: string;
  action?: PulseAction;
  actionLabel?: string;
}

async function fetchClientsSummary(): Promise<ClientsSummary | null> {
  const msg = await HttpUtil.get('/panel/api/clients/list/paged?page=1&pageSize=1', undefined, {
    silent: true,
  });
  if (!msg?.success || !msg.obj) throw new Error(msg?.msg || 'Failed to fetch clients');
  const validated = parseMsg(msg, ClientPageResponseSchema, 'clients/list/paged');
  return validated.obj?.summary ?? null;
}

export function useClientsSummary() {
  return useQuery({
    queryKey: keys.clients.summary(),
    queryFn: fetchClientsSummary,
    refetchInterval: SUMMARY_POLL_MS,
    refetchIntervalInBackground: false,
  });
}

function nodeLabel(node: NodeRecord): string {
  return node.name || node.address || `#${node.id}`;
}

const SEVERITY_ORDER: Record<PulseSeverity, number> = { critical: 0, warning: 1, info: 2 };

export function usePulse() {
  const { t } = useTranslation();
  const statusQuery = useStatusQuery();
  const { nodes } = useNodesQuery();
  const summaryQuery = useClientsSummary();
  const summary = summaryQuery.data ?? null;
  const { status, fetched, fetchError } = statusQuery;

  const enabledNodes = useMemo(() => nodes.filter((node) => node.enable), [nodes]);
  const offlineNodes = useMemo(
    () => enabledNodes.filter((node) => node.status === 'offline'),
    [enabledNodes],
  );

  const issues = useMemo<PulseIssue[]>(() => {
    if (!fetched || fetchError) return [];
    const list: PulseIssue[] = [];
    const xrayState = status.xray.state;
    if (xrayState !== 'running') {
      list.push({
        key: 'xray',
        severity: 'critical',
        title: xrayState === 'error' ? t('bog.pulse.xrayFailed') : t('bog.pulse.xrayStopped'),
        detail: status.xray.errorMsg?.trim() || t('bog.pulse.xrayStoppedDetail'),
        action: { kind: 'restartXray' },
        actionLabel: t('bog.pulse.restart'),
      });
    }
    for (const node of offlineNodes) {
      list.push({
        key: `node-${node.id}`,
        severity: 'critical',
        title: t('bog.pulse.nodeDown', { name: nodeLabel(node) }),
        detail: node.lastError?.trim() || t('bog.pulse.nodeDownDetail'),
        action: { kind: 'navigate', to: '/nodes' },
        actionLabel: t('bog.pulse.open'),
      });
    }
    for (const node of enabledNodes) {
      if (node.status !== 'online' || !node.xrayState || node.xrayState === 'running') continue;
      list.push({
        key: `node-xray-${node.id}`,
        severity: 'critical',
        title: t('bog.pulse.nodeXrayDown', { name: nodeLabel(node) }),
        detail: node.xrayError?.trim() || t('bog.pulse.xrayStoppedDetail'),
        action: { kind: 'restartNodeXray', nodeId: node.id ?? 0 },
        actionLabel: t('bog.pulse.restart'),
      });
    }
    pushResourceIssues(list, status, t);
    pushHealthIssues(list, status, t);
    pushNodeHealthIssues(list, enabledNodes, t);
    for (const closed of status.firewall) {
      list.push({
        key: `firewall-${closed.kind}-${closed.rule}`,
        severity: 'warning',
        title:
          closed.kind === 'inbound'
            ? t('bog.pulse.firewallInbound', { name: closed.name ?? '', rule: closed.rule })
            : t('bog.pulse.firewallSub', { rule: closed.rule }),
        detail: t('bog.pulse.firewallDetail'),
        action: { kind: 'openFirewallPort', port: closed.port, proto: closed.proto ?? '' },
        actionLabel: t('bog.pulse.openPort'),
      });
    }
    if (summary && summary.depletedCount > 0) {
      list.push({
        key: 'depleted',
        severity: 'warning',
        title: t('bog.pulse.depleted', { count: summary.depletedCount }),
        detail: t('bog.pulse.depletedDetail'),
        action: { kind: 'navigate', to: '/clients' },
        actionLabel: t('bog.pulse.show'),
      });
    }
    if (summary && summary.expiringCount > 0) {
      list.push({
        key: 'expiring',
        severity: 'info',
        title: t('bog.pulse.expiring', { count: summary.expiringCount }),
        detail: t('bog.pulse.expiringDetail'),
        action: { kind: 'navigate', to: '/clients' },
        actionLabel: t('bog.pulse.show'),
      });
    }
    return list.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  }, [fetched, fetchError, status, offlineNodes, enabledNodes, summary, t]);

  const criticalCount = issues.filter((issue) => issue.severity === 'critical').length;
  const attentionCount = issues.filter((issue) => issue.severity !== 'info').length;

  return {
    ...statusQuery,
    nodes,
    enabledNodes,
    offlineNodes,
    summary,
    issues,
    criticalCount,
    attentionCount,
  };
}

const DAY_MS = 86_400_000;
const CERT_WARN_MAX_MS = 14 * DAY_MS;

// Mirrors certWarnWindow in health_check.go: renewal clients act at a third of the lifetime left,
// so a short-lived auto-renewed certificate warns only once that renewal is missed.
function certWarnWindowMs(notBefore: number, notAfter: number): number {
  const third = (notAfter - notBefore) / 3;
  return notBefore > 0 && third > 0 && third < CERT_WARN_MAX_MS ? third : CERT_WARN_MAX_MS;
}

function pushHealthIssues(list: PulseIssue[], status: Status, t: TFunction) {
  for (const issue of status.health) {
    // Only the panel's own certificates come without an inbound; an inbound may be called "panel".
    const own = !issue.inboundId;
    const name =
      own && issue.name === 'panel'
        ? t('bog.pulse.certPanel')
        : own && issue.name === 'sub'
          ? t('bog.pulse.certSub')
          : issue.name;
    const to = issue.inboundId ? '/inbounds' : '/settings';
    if (issue.kind === 'realityDown') {
      list.push({
        key: `reality-${issue.inboundId}`,
        severity: 'critical',
        title: t('bog.pulse.realityDown', { name, target: issue.target ?? '' }),
        detail: issue.detail?.trim() || t('bog.pulse.realityDownDetail'),
        action: { kind: 'navigate', to },
        actionLabel: t('bog.pulse.open'),
      });
      continue;
    }
    const expired = issue.kind === 'certExpired';
    list.push({
      key: `cert-${issue.inboundId ?? 0}-${issue.name}`,
      severity: expired ? 'critical' : 'warning',
      title: expired
        ? t('bog.pulse.certExpired', { name })
        : t('bog.pulse.certExpiring', { name, days: issue.days ?? 0 }),
      detail: t(expired ? 'bog.pulse.certExpiredDetail' : 'bog.pulse.certDetail'),
      action: { kind: 'navigate', to },
      actionLabel: t('bog.pulse.open'),
    });
  }
}

function pushNodeHealthIssues(list: PulseIssue[], nodes: NodeRecord[], t: TFunction) {
  const now = Date.now();
  for (const node of nodes) {
    if (node.status !== 'online') continue;
    const name = nodeLabel(node);
    const disk = node.diskPct ?? 0;
    if (disk >= USAGE_WARN_PERCENT && !node.unavailableMetrics?.includes('disk')) {
      list.push({
        key: `node-disk-${node.id}`,
        severity: disk >= USAGE_CRIT_PERCENT ? 'critical' : 'warning',
        title: t('bog.pulse.nodeDisk', { name, value: disk.toFixed(0) }),
        detail: t('bog.pulse.nodeDiskDetail'),
        action: { kind: 'navigate', to: '/nodes' },
        actionLabel: t('bog.pulse.open'),
      });
    }
    const notBefore = (node.certNotBefore ?? 0) * 1000;
    const notAfter = (node.certNotAfter ?? 0) * 1000;
    // With verification skipped the link survives an expired certificate; nothing to warn about.
    const checksCert = node.tlsVerifyMode !== 'skip';
    if (checksCert && notAfter > 0 && notAfter - now < certWarnWindowMs(notBefore, notAfter)) {
      const expired = notAfter <= now;
      list.push({
        key: `node-cert-${node.id}`,
        severity: expired ? 'critical' : 'warning',
        title: expired
          ? t('bog.pulse.nodeCertExpired', { name })
          : t('bog.pulse.nodeCertExpiring', { name, days: Math.ceil((notAfter - now) / DAY_MS) }),
        detail: t(
          node.tlsVerifyMode === 'pin' ? 'bog.pulse.nodeCertPinDetail' : 'bog.pulse.nodeCertDetail',
        ),
        action: { kind: 'navigate', to: '/nodes' },
        actionLabel: t('bog.pulse.open'),
      });
    }
  }
}

function pushResourceIssues(list: PulseIssue[], status: Status, t: TFunction) {
  const metrics = [
    { key: 'cpu', label: t('pages.index.cpu'), value: status.cpu.percent },
    { key: 'mem', label: t('pages.index.memory'), value: status.mem.percent },
    { key: 'disk', label: t('pages.index.storage'), value: status.disk.percent },
  ];
  for (const metric of metrics) {
    if (metric.value < USAGE_WARN_PERCENT) continue;
    list.push({
      key: `res-${metric.key}`,
      severity: metric.value >= USAGE_CRIT_PERCENT ? 'critical' : 'warning',
      title: t('bog.pulse.resourceHigh', { name: metric.label, value: metric.value.toFixed(0) }),
      detail: t('bog.pulse.resourceHighDetail'),
    });
  }
}
