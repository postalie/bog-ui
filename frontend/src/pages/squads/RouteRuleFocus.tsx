import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Select } from 'antd';
import { ArrowLeftOutlined, DeleteOutlined } from '@ant-design/icons';

import { JsonEditor } from '@/components/form';
import MatcherEditor from '@/components/form/MatcherEditor';
import { matcherIssue, parseMatchers, type MatcherKind } from '@/lib/xray/matchers';
import type { SquadSlot } from '@/lib/xray/squadSlots';
import { selectTagRender } from '@/components/form';

export type RouteTarget = 'direct' | 'block' | 'key';

interface RouteRuleFocusProps {
  position: number;
  domains: string[];
  ips: string[];
  target: RouteTarget;
  inboundId: number;
  keyOptions: { value: number; label: string }[];
  slots: SquadSlot[];
  scope: string[];
  onScope: (scope: string[]) => void;
  onDomains: (domains: string[]) => void;
  onIps: (ips: string[]) => void;
  onTarget: (target: RouteTarget, inboundId: number) => void;
  onBack: () => void;
  onDelete: () => void;
}

// The squad form shrinks to this one rule while it is edited, like a file open in an editor.
export default function RouteRuleFocus({
  position,
  domains,
  ips,
  target,
  inboundId,
  keyOptions,
  slots,
  scope,
  onScope,
  onDomains,
  onIps,
  onTarget,
  onBack,
  onDelete,
}: RouteRuleFocusProps) {
  const { t } = useTranslation();
  const [domainText, setDomainText] = useState(() => domains.join('\n'));
  const [ipText, setIpText] = useState(() => ips.join('\n'));
  const domainMatchers = parseMatchers(domainText, 'domain');
  const ipMatchers = parseMatchers(ipText, 'ip');
  const outboundTag = target === 'key' ? `bog-route-${inboundId}` : target;
  // Mirrors internal/sub/squad_routes.go: one Xray rule per list, since a rule ANDs its fields.
  const rules = [
    ...(domainMatchers.length > 0 ? [{ type: 'field', domain: domainMatchers, outboundTag }] : []),
    ...(ipMatchers.length > 0 ? [{ type: 'field', ip: ipMatchers, outboundTag }] : []),
  ];
  const preview = JSON.stringify(rules, null, 2);

  return (
    <div className="bog-focus">
      <div className="bog-focus-bar">
        <Button type="text" icon={<ArrowLeftOutlined aria-hidden />} onClick={onBack}>
          {t('pages.squads.lineup')}
        </Button>
        <span className="bog-focus-tab">
          <span className="bog-focus-dot" aria-hidden />
          route-{position}.rules
        </span>
        <Button
          type="text"
          danger
          icon={<DeleteOutlined aria-hidden />}
          aria-label={t('delete')}
          onClick={onDelete}
        />
      </div>

      <label className="bog-focus-target">
        <span>{t('bog.routing.target')}</span>
        <Select
          aria-label={t('bog.routing.target')}
          value={target === 'key' ? `key:${inboundId}` : target}
          options={[
            { value: 'direct', label: 'Direct' },
            { value: 'block', label: 'Block' },
            ...keyOptions.map((option) => ({ value: `key:${option.value}`, label: option.label })),
          ]}
          onChange={(value: string) =>
            value.startsWith('key:')
              ? onTarget('key', Number(value.slice(4)))
              : onTarget(value as RouteTarget, 0)
          }
        />
      </label>

      <label className="bog-focus-target">
        <span>{t('bog.routing.scope')}</span>
        <Select
          mode="multiple"
          aria-label={t('bog.routing.scope')}
          tagRender={selectTagRender}
          value={scope.filter((ref) => slots.some((slot) => slot.ref === ref))}
          placeholder={t('bog.routing.scopeAll')}
          options={slots.map((slot) => ({
            value: slot.ref,
            label: `${slot.index + 1}. ${slot.label}${slot.kind === 'balancer' ? ` · ${t('bog.routing.slotBalancer')}` : ''}`,
          }))}
          onChange={onScope}
        />
      </label>

      <div className="bog-focus-section">
        <span>{t('bog.routing.domainsTitle')}</span>
        <span className="bog-focus-help">{t('bog.routing.domainsHelp')}</span>
      </div>
      <MatcherPane
        kind="domain"
        label={t('bog.routing.domainsTitle')}
        text={domainText}
        minHeight="200px"
        autoFocus={domains.length === 0 && ips.length === 0}
        onText={(next) => {
          setDomainText(next);
          onDomains(parseMatchers(next, 'domain'));
        }}
      />

      <div className="bog-focus-section">
        <span>{t('bog.routing.ipsTitle')}</span>
        <span className="bog-focus-help">{t('bog.routing.ipsHelp')}</span>
      </div>
      <MatcherPane
        kind="ip"
        label={t('bog.routing.ipsTitle')}
        text={ipText}
        minHeight="110px"
        onText={(next) => {
          setIpText(next);
          onIps(parseMatchers(next, 'ip'));
        }}
      />

      <div className="bog-focus-preview">
        <div className="bog-focus-preview-title">{t('bog.routing.preview')}</div>
        <div className="bog-code">
          <JsonEditor value={preview} readOnly minHeight="120px" maxHeight="320px" />
        </div>
      </div>
    </div>
  );
}

function MatcherPane({
  kind,
  label,
  text,
  minHeight,
  autoFocus = false,
  onText,
}: {
  kind: MatcherKind;
  label: string;
  text: string;
  minHeight: string;
  autoFocus?: boolean;
  onText: (next: string) => void;
}) {
  const { t } = useTranslation();
  const matchers = parseMatchers(text, kind);
  const issues = matchers.filter((m) => matcherIssue(m, kind) !== null).length;
  return (
    <div className="bog-code">
      <MatcherEditor
        kind={kind}
        value={text}
        ariaLabel={label}
        minHeight={minHeight}
        autoFocus={autoFocus}
        onChange={onText}
      />
      <div className="bog-code-status">
        <span>{t('bog.routing.matchers', { count: matchers.length })}</span>
        {issues > 0 && (
          <span className="is-error">{t('bog.routing.issues', { count: issues })}</span>
        )}
        <span className="bog-code-hint">{t('bog.routing.editorHint')}</span>
      </div>
    </div>
  );
}
