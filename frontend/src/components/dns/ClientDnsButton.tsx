import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from 'antd';
import { GlobalOutlined } from '@ant-design/icons';

import { dnsServerAddress, dnsServerDomains, type DnsBlock } from '@/lib/xray/clientDns';
import ClientDnsDrawer from './ClientDnsDrawer';

interface ClientDnsButtonProps {
  value: DnsBlock | null;
  title: string;
  emptySummary: string;
  emptyHint: string;
  onChange: (next: DnsBlock | null) => void;
}

// A one-line summary of a client DNS block that opens the full editor beside the page.
export default function ClientDnsButton({
  value,
  title,
  emptySummary,
  emptyHint,
  onChange,
}: ClientDnsButtonProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const servers = value?.servers ?? [];
  const routed = servers.filter((server) => dnsServerDomains(server).length > 0).length;
  const summary =
    value === null
      ? emptySummary
      : [
          t('bog.dns.serverCount', { count: servers.length }),
          servers.slice(0, 2).map(dnsServerAddress).join(', '),
          routed > 0 ? t('bog.dns.routedCount', { count: routed }) : '',
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <div className="client-dns-button">
      <span className="client-dns-button-summary">{summary}</span>
      <Button icon={<GlobalOutlined aria-hidden />} onClick={() => setOpen(true)}>
        {t('bog.dns.configure')}
      </Button>
      <ClientDnsDrawer
        open={open}
        title={title}
        value={value}
        emptyHint={emptyHint}
        onChange={onChange}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
