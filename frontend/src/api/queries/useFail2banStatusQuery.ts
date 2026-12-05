import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';

import { HttpUtil } from '@/utils';
import { keys } from '@/api/queryKeys';
import { useNodesQuery } from '@/api/queries/useNodesQuery';
import { ipLimitBoxes, type IpLimitTarget } from '@/lib/clients/ip-limit-gate';

export interface Fail2banStatus {
  enabled: boolean;
  installed: boolean;
  usable: boolean;
  windows: boolean;
}

const FAIL_OPEN_STATUS: Fail2banStatus = {
  enabled: true,
  installed: true,
  usable: true,
  windows: false,
};

async function fetchFail2banStatus(): Promise<Fail2banStatus> {
  const msg = await HttpUtil.get<Fail2banStatus>('/panel/api/server/fail2banStatus', undefined, {
    silent: true,
  });
  if (!msg?.success || !msg.obj) throw new Error(msg?.msg || 'Failed to fetch fail2ban status');
  return { ...FAIL_OPEN_STATUS, ...msg.obj };
}

export function getLimitIpNotice(status: Fail2banStatus, t: (key: string) => string): string {
  if (status.usable) return '';
  if (!status.enabled) return t('pages.clients.limitIpDisabled');
  if (status.windows) return t('pages.clients.limitIpFail2banWindows');
  return t('pages.clients.limitIpFail2banMissing');
}

export function useFail2banStatusQuery() {
  const query = useQuery({
    queryKey: keys.server.fail2banStatus(),
    queryFn: fetchFail2banStatus,
    staleTime: 60_000,
  });

  return query.data ?? FAIL_OPEN_STATUS;
}

export interface IpLimitGate {
  disabled: boolean;
  notice: string;
}

// Each box that runs an inbound enforces the limit with its own fail2ban, so the input
// is disabled only when none of the boxes running the selected inbounds can enforce it.
export function useIpLimitGate(
  inboundIds: readonly number[] | undefined,
  inbounds: readonly (IpLimitTarget & { id: number })[],
  t: TFunction,
): IpLimitGate {
  const master = useFail2banStatusQuery();
  const { nodes } = useNodesQuery();

  return useMemo(() => {
    const selected = new Set(inboundIds ?? []);
    const targets = inbounds.filter((ib) => selected.has(ib.id));
    const boxes = ipLimitBoxes(targets, nodes, master.usable);
    if (boxes.length === 0) {
      return { disabled: !master.usable, notice: getLimitIpNotice(master, t) };
    }
    const unenforced = boxes.filter((box) => box.usable === false);
    const disabled = unenforced.length === boxes.length;
    if (unenforced.length === 0) return { disabled, notice: '' };
    if (disabled && boxes.length === 1 && boxes[0].key === 'master') {
      return { disabled, notice: getLimitIpNotice(master, t) };
    }
    const hosts = unenforced
      .map((box) => box.nodeName || t('pages.inbounds.localPanel'))
      .join(', ');
    return { disabled, notice: t('pages.clients.limitIpNotEnforcedOn', { hosts }) };
  }, [inboundIds, inbounds, nodes, master, t]);
}
