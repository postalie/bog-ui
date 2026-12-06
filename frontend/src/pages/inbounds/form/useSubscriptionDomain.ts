import { useCallback, useRef, useState } from 'react';

import { HttpUtil, type Msg } from '@/utils';

const JSON_SILENT = { headers: { 'Content-Type': 'application/json' }, silent: true } as const;
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}(?::\d{1,5})?$/i;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?$/;

interface HostGroupRow {
  groupId: string;
  hosts?: string[] | null;
  [key: string]: unknown;
}

// The field owns one host group per inbound, so it never edits a host made on the Hosts page.
export const subscriptionDomainGroupId = (inboundId: number) => `inbound-${inboundId}-domain`;

export function isValidSubscriptionDomain(value: string): boolean {
  const v = value.trim();
  return v === '' || DOMAIN_RE.test(v) || IPV4_RE.test(v);
}

// "Subscription domain" of the inbound form: the address links in the subscription point to,
// stored as a host of this inbound so it shows up on the Hosts page.
export function useSubscriptionDomain() {
  const [domain, setDomain] = useState('');
  const [initialDomain, setInitialDomain] = useState('');
  const loaded = useRef<HostGroupRow | null>(null);

  const load = useCallback(async (inboundId: number | null) => {
    loaded.current = null;
    setDomain('');
    setInitialDomain('');
    if (!inboundId) return;
    const msg = await HttpUtil.get<HostGroupRow[]>(
      `/panel/api/hosts/byInbound/${inboundId}`,
      undefined,
      { silent: true },
    );
    const group = msg.success
      ? (msg.obj ?? []).find((g) => g.groupId === subscriptionDomainGroupId(inboundId))
      : undefined;
    if (!group) return;
    loaded.current = group;
    setDomain(group.hosts?.[0] ?? '');
    setInitialDomain(group.hosts?.[0] ?? '');
  }, []);

  const save = useCallback(
    async (inboundId: number, remark: string): Promise<Msg<unknown> | null> => {
      const groupId = subscriptionDomainGroupId(inboundId);
      const next = domain.trim();
      const current = loaded.current;
      if (!next) {
        if (!current) return null;
        const msg = await HttpUtil.post(`/panel/api/hosts/del/${groupId}`, {}, JSON_SILENT);
        if (msg.success) {
          loaded.current = null;
          setInitialDomain('');
        }
        return msg;
      }
      if (current?.hosts?.length === 1 && current.hosts[0] === next) return null;
      const body: HostGroupRow = current
        ? { ...current, hosts: [next] }
        : {
            groupId,
            inboundIds: [inboundId],
            hosts: [next],
            remark: remark.trim() || next,
            security: 'same',
          };
      const url = current ? `/panel/api/hosts/update/${groupId}` : '/panel/api/hosts/add';
      const msg = await HttpUtil.post(url, body, JSON_SILENT);
      if (msg.success) {
        loaded.current = body;
        setInitialDomain(next);
      }
      return msg;
    },
    [domain],
  );

  const dirty = domain.trim() !== initialDomain;
  return { domain, setDomain, load, save, dirty };
}
