import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Form, Input, Switch } from 'antd';
import { useFormContext, useWatch } from 'react-hook-form';

import type { InboundFormValues } from '@/schemas/forms/inbound-form';
import { SockoptStreamSettingsSchema } from '@/schemas/protocols/stream/sockopt';
import type { ExternalProxyEntry } from '@/schemas/protocols/stream/external-proxy';
import ManagedCertificateButton from './ManagedCertificateButton';

const ROUTER_PORT = 443;

interface BehindRouterFieldProps {
  // The address clients reach the box at: the master's inbound domain or the node's host.
  defaultAddress: string;
  nodeId: number | null;
  protocol: string;
  // false when the server that runs the inbound has no nginx router; null while unknown.
  routerReady: boolean | null;
}

// Puts a TLS or REALITY inbound behind the box's nginx SNI router: it listens on 127.0.0.1 with
// the router's PROXY header, links point at :443, and nginx sends its TLS names to it.
export default function BehindRouterField({
  defaultAddress,
  nodeId,
  protocol,
  routerReady,
}: BehindRouterFieldProps) {
  const { t } = useTranslation();
  const id = useId();
  const { control, getValues, setValue } = useFormContext<InboundFormValues>();
  const listen = (useWatch({ control, name: 'listen' }) ?? '') as string;
  const security = useWatch({ control, name: 'streamSettings.security' }) as string | undefined;
  const serverName = (useWatch({ control, name: 'streamSettings.tlsSettings.serverName' }) ??
    '') as string;
  const acceptProxy = useWatch({ control, name: 'streamSettings.sockopt.acceptProxyProtocol' });
  const proxies = (useWatch({ control, name: 'streamSettings.externalProxy' }) ??
    []) as ExternalProxyEntry[];
  const routerEntry = proxies.findIndex((proxy) => proxy.port === ROUTER_PORT);
  const enabled = listen === '127.0.0.1' && acceptProxy === true && routerEntry >= 0;

  if (security !== 'tls' && security !== 'reality') return null;

  // An empty list, not a dropped key: the server then removes the host it imported for the router.
  const setProxies = (next: ExternalProxyEntry[]) =>
    setValue('streamSettings.externalProxy', next, { shouldDirty: true });

  const toggle = (on: boolean) => {
    const sockopt = getValues('streamSettings.sockopt') ?? SockoptStreamSettingsSchema.parse({});
    const others = proxies.filter((proxy) => proxy.port !== ROUTER_PORT);
    if (on) {
      setValue('listen', '127.0.0.1', { shouldDirty: true });
      setValue(
        'streamSettings.sockopt',
        { ...sockopt, acceptProxyProtocol: true },
        { shouldDirty: true },
      );
      const address = proxies[routerEntry]?.dest || defaultAddress;
      setProxies([{ forceTls: 'same', dest: address, port: ROUTER_PORT, remark: '' }, ...others]);
      if (getValues('port') === ROUTER_PORT)
        setValue('port', 20000 + Math.floor(Math.random() * 40000), { shouldDirty: true });
      return;
    }
    setValue('listen', '', { shouldDirty: true });
    // Clients keep reaching it on 443, where the router fronts a public TLS inbound by itself.
    setValue('port', ROUTER_PORT, { shouldDirty: true });
    setValue(
      'streamSettings.sockopt',
      { ...sockopt, acceptProxyProtocol: false },
      { shouldDirty: true },
    );
    setProxies(others);
  };

  const setAddress = (dest: string) =>
    setProxies(proxies.map((proxy, i) => (i === routerEntry ? { ...proxy, dest } : proxy)));

  return (
    <>
      <Form.Item
        htmlFor={`${id}-router`}
        label={t('bog.router.behind')}
        tooltip={t('bog.router.behindHelp')}
      >
        <Switch id={`${id}-router`} checked={enabled} onChange={toggle} />
      </Form.Item>
      {enabled && routerReady === false && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title={t(nodeId === null ? 'bog.router.missingPanel' : 'bog.router.missingNode')}
        />
      )}
      {enabled && (
        <>
          <Form.Item
            htmlFor={`${id}-address`}
            label={t('bog.router.address')}
            tooltip={t('bog.router.addressHelp')}
            validateStatus={proxies[routerEntry]?.dest ? '' : 'error'}
          >
            <Input
              id={`${id}-address`}
              value={proxies[routerEntry]?.dest ?? ''}
              placeholder="vpn.example.com"
              onChange={(e) => setAddress(e.target.value.trim())}
            />
          </Form.Item>
          {security === 'tls' && (
            <Form.Item label=" " colon={false}>
              <ManagedCertificateButton
                nodeId={nodeId}
                protocol={protocol}
                domain={serverName || proxies[routerEntry]?.dest || ''}
              />
            </Form.Item>
          )}
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            title={t(security === 'tls' ? 'bog.router.tlsNote' : 'bog.router.realityNote')}
          />
        </>
      )}
    </>
  );
}
