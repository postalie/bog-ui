import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Drawer,
  Input,
  InputNumber,
  Segmented,
  Select,
  Switch,
  Tag,
  Tooltip,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowLeftOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  PlusOutlined,
} from '@ant-design/icons';

import JsonEditor from '@/components/form/JsonEditor';
import MatcherEditor from '@/components/form/MatcherEditor';
import { matcherIssue, parseMatchers, type MatcherKind } from '@/lib/xray/matchers';
import {
  DNS_DOMAIN_SUGGESTIONS,
  DNS_PRESETS,
  DNS_QUERY_STRATEGIES,
  asDnsServerObject,
  compactDnsServer,
  dnsServerAddress,
  dnsServerDomains,
  dnsServerExpectIPs,
  dnsServerKind,
  type DnsBlock,
  type DnsServer,
  type DnsServerObject,
} from '@/lib/xray/clientDns';
import './ClientDnsDrawer.css';

interface ClientDnsDrawerProps {
  open: boolean;
  title: string;
  value: DnsBlock | null;
  emptyHint: string;
  onChange: (next: DnsBlock | null) => void;
  onClose: () => void;
}

type ViewMode = 'visual' | 'json';

// Client-side DNS of a JSON subscription: which resolver (DoH, DoQ, plain) answers which domains.
export default function ClientDnsDrawer({
  open,
  title,
  value,
  emptyHint,
  onChange,
  onClose,
}: ClientDnsDrawerProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<number | null>(null);
  const [mode, setMode] = useState<ViewMode>('visual');
  const block: DnsBlock = value ?? {};
  const servers = block.servers ?? [];

  const setServers = (next: DnsServer[]) => onChange({ ...block, servers: next });
  const patchBlock = (patch: Partial<DnsBlock>) => onChange({ ...block, ...patch });

  function addServer(address: string) {
    setServers([...servers, address]);
    if (address === '') setEditing(servers.length);
  }

  function move(from: number, to: number) {
    if (to < 0 || to >= servers.length) return;
    const next = [...servers];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setServers(next);
  }

  const editingServer = editing !== null ? servers[editing] : undefined;

  return (
    <Drawer
      open={open}
      title={title}
      placement="right"
      size="min(640px, 100vw)"
      destroyOnHidden
      rootClassName="bog-glass-drawer client-dns-drawer"
      onClose={() => {
        setEditing(null);
        onClose();
      }}
    >
      {editing !== null && editingServer !== undefined ? (
        <DnsServerFocus
          key={editing}
          position={editing + 1}
          server={editingServer}
          onChange={(next) => setServers(servers.map((s, i) => (i === editing ? next : s)))}
          onBack={() => {
            // A server left without an address would make the client reject the whole config.
            if (!dnsServerAddress(editingServer))
              setServers(servers.filter((_, i) => i !== editing));
            setEditing(null);
          }}
          onDelete={() => {
            setServers(servers.filter((_, i) => i !== editing));
            setEditing(null);
          }}
        />
      ) : (
        <div className="client-dns">
          <div className="client-dns-toolbar">
            <Segmented<ViewMode>
              value={mode}
              onChange={setMode}
              options={[
                { value: 'visual', label: t('bog.dns.visual') },
                { value: 'json', label: 'JSON' },
              ]}
            />
            {value !== null && (
              <Button danger type="text" onClick={() => onChange(null)}>
                {t('bog.dns.reset')}
              </Button>
            )}
          </div>

          {mode === 'json' ? (
            <BlockJsonEditor value={value} onChange={onChange} />
          ) : (
            <>
              {value === null && <Alert type="info" showIcon title={emptyHint} />}
              <div className="client-dns-general">
                <label>
                  <span>{t('bog.dns.queryStrategy')}</span>
                  <Select
                    aria-label={t('bog.dns.queryStrategy')}
                    value={block.queryStrategy ?? 'UseIP'}
                    options={DNS_QUERY_STRATEGIES.map((s) => ({ value: s, label: s }))}
                    onChange={(queryStrategy: string) => patchBlock({ queryStrategy })}
                  />
                </label>
                <label className="client-dns-switch">
                  <Switch
                    checked={block.disableFallback === true}
                    onChange={(disableFallback) => patchBlock({ disableFallback })}
                  />
                  <span>{t('bog.dns.disableFallback')}</span>
                </label>
              </div>

              <div className="client-dns-head">
                <span>{t('bog.dns.servers')}</span>
                <span className="client-dns-help">{t('bog.dns.serversHelp')}</span>
              </div>
              <ol className="client-dns-list">
                {servers.length === 0 && (
                  <li className="client-dns-empty">{t('bog.dns.noServers')}</li>
                )}
                {servers.map((server, index) => {
                  const address = dnsServerAddress(server);
                  const domains = dnsServerDomains(server);
                  const kind = dnsServerKind(address);
                  return (
                    <li key={index} className="client-dns-server">
                      <button
                        type="button"
                        className="client-dns-server-main"
                        onClick={() => setEditing(index)}
                      >
                        <span className="client-dns-server-top">
                          <Tag className={`client-dns-kind is-${kind}`}>
                            {t(`bog.dns.kind.${kind}`)}
                          </Tag>
                          <code>{address || t('bog.dns.noAddress')}</code>
                        </span>
                        <span className="client-dns-server-meta">
                          {domains.length === 0
                            ? t('bog.dns.allDomains')
                            : `${domains.slice(0, 3).join(', ')}${domains.length > 3 ? ` +${domains.length - 3}` : ''}`}
                        </span>
                      </button>
                      <Button
                        type="text"
                        size="small"
                        icon={<ArrowUpOutlined aria-hidden />}
                        aria-label={t('bog.squad.tplMoveUp')}
                        disabled={index === 0}
                        onClick={() => move(index, index - 1)}
                      />
                      <Button
                        type="text"
                        size="small"
                        icon={<ArrowDownOutlined aria-hidden />}
                        aria-label={t('bog.squad.tplMoveDown')}
                        disabled={index === servers.length - 1}
                        onClick={() => move(index, index + 1)}
                      />
                      <Button
                        type="text"
                        size="small"
                        danger
                        icon={<DeleteOutlined aria-hidden />}
                        aria-label={t('delete')}
                        onClick={() => setServers(servers.filter((_, i) => i !== index))}
                      />
                    </li>
                  );
                })}
              </ol>
              <div className="client-dns-head">
                <span>{t('bog.dns.addPreset')}</span>
              </div>
              <div className="client-dns-presets">
                {DNS_PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    className="client-dns-preset"
                    onClick={() => addServer(preset.address)}
                  >
                    <span>
                      <PlusOutlined aria-hidden /> {preset.label}
                    </span>
                    <code>{preset.address}</code>
                  </button>
                ))}
                <button
                  type="button"
                  className="client-dns-preset is-custom"
                  onClick={() => addServer('')}
                >
                  <span>
                    <PlusOutlined aria-hidden /> {t('bog.dns.addCustom')}
                  </span>
                  <code>https://…/dns-query</code>
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Drawer>
  );
}

function BlockJsonEditor({
  value,
  onChange,
}: {
  value: DnsBlock | null;
  onChange: (next: DnsBlock | null) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(() => (value ? JSON.stringify(value, null, 2) : '{}'));
  const [invalid, setInvalid] = useState(false);
  return (
    <div className="bog-code">
      <JsonEditor
        value={text}
        minHeight="320px"
        maxHeight="65vh"
        onChange={(next) => {
          setText(next);
          try {
            const parsed: unknown = JSON.parse(next);
            const ok = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
            setInvalid(!ok);
            if (ok) onChange(parsed as DnsBlock);
          } catch {
            setInvalid(true);
          }
        }}
      />
      {invalid && (
        <div className="bog-code-status">
          <span className="is-error">{t('bog.dns.jsonInvalid')}</span>
        </div>
      )}
    </div>
  );
}

function MatcherPane({
  kind,
  label,
  initial,
  emptyText,
  minHeight,
  version,
  onChange,
}: {
  kind: MatcherKind;
  label: string;
  initial: string[];
  emptyText: string;
  minHeight: string;
  version: number;
  onChange: (next: string[]) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(() => initial.join('\n'));
  const [seenVersion, setSeenVersion] = useState(version);
  if (seenVersion !== version) {
    setSeenVersion(version);
    setText(initial.join('\n'));
  }
  const matchers = parseMatchers(text, kind);
  const issues = matchers.filter((m) => matcherIssue(m, kind) !== null).length;
  return (
    <div className="bog-code">
      <MatcherEditor
        key={version}
        kind={kind}
        ariaLabel={label}
        value={text}
        minHeight={minHeight}
        onChange={(next) => {
          setText(next);
          onChange(parseMatchers(next, kind));
        }}
      />
      <div className="bog-code-status">
        <span>
          {matchers.length === 0
            ? emptyText
            : t('bog.routing.matchers', { count: matchers.length })}
        </span>
        {issues > 0 && (
          <span className="is-error">{t('bog.routing.issues', { count: issues })}</span>
        )}
      </div>
    </div>
  );
}

function DnsServerFocus({
  position,
  server,
  onChange,
  onBack,
  onDelete,
}: {
  position: number;
  server: DnsServer;
  onChange: (next: DnsServer) => void;
  onBack: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const object = asDnsServerObject(server);
  const kind = dnsServerKind(object.address);
  const [domainsVersion, setDomainsVersion] = useState(0);

  const patch = (next: Partial<DnsServerObject>) =>
    onChange(compactDnsServer({ ...object, ...next }));
  const domains = dnsServerDomains(server);

  function suggest(matcher: string) {
    if (domains.includes(matcher)) return;
    patch({ domains: [...domains, matcher] });
    setDomainsVersion((v) => v + 1);
  }

  return (
    <div className="bog-focus client-dns-focus">
      <div className="bog-focus-bar">
        <Button type="text" icon={<ArrowLeftOutlined aria-hidden />} onClick={onBack}>
          {t('bog.dns.servers')}
        </Button>
        <span className="bog-focus-tab">
          <span className="bog-focus-dot" aria-hidden />
          dns-{position}.server
        </span>
        <Button
          type="text"
          danger
          icon={<DeleteOutlined aria-hidden />}
          aria-label={t('delete')}
          onClick={onDelete}
        />
      </div>

      <label className="client-dns-field">
        <span>
          {t('bog.dns.address')}{' '}
          <Tag className={`client-dns-kind is-${kind}`}>{t(`bog.dns.kind.${kind}`)}</Tag>
        </span>
        <Input
          className="client-dns-address"
          aria-label={t('bog.dns.address')}
          value={object.address}
          placeholder="https://1.1.1.1/dns-query"
          autoFocus={object.address === ''}
          spellCheck={false}
          onChange={(event) => patch({ address: event.target.value.trim() })}
        />
      </label>
      <div className="client-dns-chips">
        {DNS_PRESETS.slice(0, 5).map((preset) => (
          <Tooltip key={preset.key} title={preset.address}>
            <Tag.CheckableTag
              checked={object.address === preset.address}
              onChange={() => patch({ address: preset.address })}
            >
              {preset.label}
            </Tag.CheckableTag>
          </Tooltip>
        ))}
      </div>
      {(kind === 'udp' || kind === 'tcp') && (
        <label className="client-dns-field is-narrow">
          <span>{t('bog.dns.port')}</span>
          <InputNumber
            aria-label={t('bog.dns.port')}
            min={1}
            max={65535}
            placeholder="53"
            value={object.port ?? null}
            onChange={(port) => patch({ port: port ? Number(port) : undefined })}
          />
        </label>
      )}

      <div className="client-dns-field">
        <span>{t('bog.dns.domains')}</span>
        <span className="client-dns-help">{t('bog.dns.domainsHelp')}</span>
      </div>
      <MatcherPane
        kind="domain"
        label={t('bog.dns.domains')}
        initial={domains}
        emptyText={t('bog.dns.allDomains')}
        minHeight="200px"
        version={domainsVersion}
        onChange={(next) => patch({ domains: next })}
      />
      <div className="client-dns-chips">
        {DNS_DOMAIN_SUGGESTIONS.map((matcher) => (
          <Tag.CheckableTag
            key={matcher}
            checked={domains.includes(matcher)}
            onChange={() => suggest(matcher)}
          >
            {matcher}
          </Tag.CheckableTag>
        ))}
      </div>

      <div className="client-dns-field">
        <span>{t('bog.dns.expectIPs')}</span>
        <span className="client-dns-help">{t('bog.dns.expectIPsHelp')}</span>
      </div>
      <MatcherPane
        kind="ip"
        label={t('bog.dns.expectIPs')}
        initial={dnsServerExpectIPs(server)}
        emptyText={t('bog.dns.anyIP')}
        minHeight="90px"
        version={0}
        onChange={(next) => patch({ expectIPs: next, expectedIPs: undefined })}
      />

      <div className="client-dns-general">
        <label>
          <span>{t('bog.dns.queryStrategy')}</span>
          <Select
            aria-label={t('bog.dns.queryStrategy')}
            value={object.queryStrategy ?? ''}
            options={[
              { value: '', label: t('bog.dns.inherit') },
              ...DNS_QUERY_STRATEGIES.map((s) => ({ value: s, label: s })),
            ]}
            onChange={(queryStrategy: string) =>
              patch({ queryStrategy: queryStrategy || undefined })
            }
          />
        </label>
        <label className="client-dns-switch">
          <Switch
            checked={object.skipFallback === true}
            onChange={(skipFallback) => patch({ skipFallback })}
          />
          <span>{t('bog.dns.skipFallback')}</span>
        </label>
      </div>

      <div className="bog-focus-preview">
        <div className="bog-focus-preview-title">{t('bog.dns.preview')}</div>
        <div className="bog-code">
          <JsonEditor
            value={JSON.stringify(compactDnsServer(object), null, 2)}
            readOnly
            minHeight="80px"
            maxHeight="260px"
          />
        </div>
      </div>
    </div>
  );
}
