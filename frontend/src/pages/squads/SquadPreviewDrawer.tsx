import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Drawer, Empty, Select, Spin, Tag, message } from 'antd';
import { CopyOutlined, ReloadOutlined } from '@ant-design/icons';

import { ClipboardManager, HttpUtil } from '@/utils';
import JsonEditor from '@/components/form/JsonEditor';
import { useInboundOptions } from '@/api/queries/useInboundOptions';
import type { Squad } from '@/schemas/squad';
import { squadSlots } from '@/lib/xray/squadSlots';
import SquadSection from './SquadSection';
import { squadKeyLabeler } from './squadKeyConfig';
import { previewFacts } from './squadPreview';

interface SquadPreviewDrawerProps {
  squad: Squad;
  open: boolean;
  onClose: () => void;
}

interface PreviewResponse {
  email: string;
  members: string[];
  configs: { slot: string; config: unknown }[];
}

// What one member's JSON subscription returns, built by the server from the squad as saved.
export default function SquadPreviewDrawer({ squad, open, onClose }: SquadPreviewDrawerProps) {
  const { t } = useTranslation();
  const [messageApi, messageHolder] = message.useMessage();
  const [email, setEmail] = useState('');
  const { data: inboundOptions = [] } = useInboundOptions();

  const preview = useQuery({
    queryKey: ['squads', squad.id, 'preview', email, squad.updatedAt],
    queryFn: async () => {
      const query = email ? `?email=${encodeURIComponent(email)}` : '';
      const msg = await HttpUtil.get<PreviewResponse>(
        `/panel/api/squads/${squad.id}/preview${query}`,
        undefined,
        { silent: true },
      );
      if (!msg?.success || !msg.obj) throw new Error(msg?.msg || 'preview');
      return msg.obj;
    },
    enabled: open,
    staleTime: 0,
  });

  const slots = squadSlots(
    squad.items,
    squadKeyLabeler(t, squad.items, (id) => inboundOptions.find((option) => option.id === id)),
  );
  const templateName = (slot: string) => {
    const index = slots.find((s) => s.ref === slot)?.index;
    const item = index === undefined ? undefined : squad.items[index];
    const id = item && item.type !== 'route' ? item.template : '';
    return id ? (squad.settings.templates.find((tpl) => tpl.id === id)?.name ?? id) : '';
  };
  const slotLabel = (slot: string) => {
    if (slot === 'own') return t('bog.preview.slotOwn');
    if (slot === 'status') return t('bog.preview.slotStatus');
    return slots.find((s) => s.ref === slot)?.label ?? slot;
  };
  const routesFor = (slot: string) =>
    squad.items.filter(
      (item) =>
        item.type === 'route' &&
        (item.scope.length === 0 || item.scope.includes(slot)) &&
        slot !== 'status',
    ).length;

  const data = preview.data;

  return (
    <Drawer
      open={open}
      title={t('bog.preview.title')}
      placement="right"
      size="min(720px, 100vw)"
      destroyOnHidden
      rootClassName="bog-glass-drawer squad-drawer"
      onClose={onClose}
      extra={
        <Button
          type="text"
          icon={<ReloadOutlined aria-hidden />}
          aria-label={t('refresh')}
          loading={preview.isFetching}
          onClick={() => preview.refetch()}
        />
      }
    >
      {messageHolder}
      <div className="squad-preview">
        <p className="squad-help">{t('bog.preview.help')}</p>
        {data && data.members.length > 1 && (
          <label className="squad-field">
            <span className="squad-field-label">{t('bog.preview.member')}</span>
            <Select
              showSearch
              aria-label={t('bog.preview.member')}
              value={data.email}
              options={data.members.map((member) => ({ value: member, label: member }))}
              onChange={setEmail}
            />
          </label>
        )}
        {preview.isError && (
          <Alert type="error" showIcon title={String((preview.error as Error)?.message ?? '')} />
        )}
        <Spin aria-live="off" spinning={preview.isFetching && !data}>
          {data && data.members.length === 0 && <Empty description={t('bog.preview.noMembers')} />}
          {data && data.members.length > 0 && data.configs.length === 0 && (
            <Empty description={t('bog.preview.noConfigs')} />
          )}
          <div className="squad-preview-list">
            {data?.configs.map((entry, index) => {
              const facts = previewFacts(entry.config);
              const template = templateName(entry.slot);
              const routes = routesFor(entry.slot);
              return (
                <SquadSection
                  key={`${index}-${entry.slot}`}
                  compact
                  defaultOpen={false}
                  title={
                    <span className="squad-preview-title">
                      <span className="bog-num">{index + 1}</span>{' '}
                      {facts.remark || slotLabel(entry.slot)}
                    </span>
                  }
                  summary={
                    facts.balancer
                      ? t('bog.preview.balancer', {
                          strategy: facts.balancer.strategy,
                          count: facts.balancer.members,
                        })
                      : facts.proxy
                  }
                >
                  <div className="squad-preview-tags">
                    <Tag>{slotLabel(entry.slot)}</Tag>
                    {entry.slot !== 'status' && (
                      <Tag color={template ? 'blue' : undefined}>
                        {t('bog.preview.template', { name: template || t('bog.squad.tplMain') })}
                      </Tag>
                    )}
                    {routes > 0 && (
                      <Tag color="green">{t('bog.preview.routes', { count: routes })}</Tag>
                    )}
                  </div>
                  <dl className="squad-preview-facts">
                    <dt>{t('bog.preview.rules')}</dt>
                    <dd>
                      {facts.rules}
                      {facts.domainStrategy ? ` · ${facts.domainStrategy}` : ''}
                    </dd>
                    <dt>DNS</dt>
                    <dd>{facts.dns.length > 0 ? facts.dns.join(', ') : '—'}</dd>
                    <dt>{t('bog.squad.logLevel')}</dt>
                    <dd>{facts.logLevel || '—'}</dd>
                  </dl>
                  <div className="bog-code">
                    <JsonEditor
                      value={JSON.stringify(entry.config, null, 2)}
                      readOnly
                      minHeight="160px"
                      maxHeight="420px"
                    />
                  </div>
                  <Button
                    className="squad-inline-button"
                    icon={<CopyOutlined aria-hidden />}
                    onClick={async () => {
                      if (await ClipboardManager.copyText(JSON.stringify(entry.config, null, 2))) {
                        messageApi.success(t('copied'));
                      }
                    }}
                  >
                    {t('bog.preview.copy')}
                  </Button>
                </SquadSection>
              );
            })}
          </div>
        </Spin>
      </div>
    </Drawer>
  );
}
