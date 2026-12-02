import { useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Input, InputNumber, Modal, Select, Switch, Tooltip, message } from 'antd';
import {
  ArrowLeftOutlined,
  DeleteOutlined,
  DownOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';

import { HttpUtil } from '@/utils';
import { JsonEditor, RemarkTemplateField, selectTagRender } from '@/components/form';
import { useAllSettings } from '@/api/queries/useAllSettings';
import { useSquadMutations } from '@/api/queries/useSquads';
import { SQUAD_STATUS_KEYS, type Squad, type SquadSettings } from '@/schemas/squad';
import type { AllSetting } from '@/models/setting';
import {
  getDnsServers,
  getLocalPort,
  getPath,
  parseTemplate,
  setDnsServers,
  setLocalPort,
  setPath,
  stringifyTemplate,
  type ClientTemplate,
  type LocalProxy,
} from './squadTemplate';

interface SquadDetailProps {
  squad: Squad;
  onBack: () => void;
  onEditKeys: () => void;
}

// Status key -> the settings key that names it and holds the panel-wide configs.
const STATUS_SETTING: Record<(typeof SQUAD_STATUS_KEYS)[number], keyof AllSetting> = {
  expired: 'subExpiredTemplate',
  depleted: 'subTrafficDepletedTemplate',
  disabled: 'subDisabledTemplate',
  deviceLimit: 'subDeviceLimitTemplate',
  deviceBlocked: 'subDeviceBlockedTemplate',
  hwidRequired: 'subHwidRequiredTemplate',
};

const LOG_LEVELS = ['debug', 'info', 'warning', 'error', 'none'];
const DOMAIN_STRATEGIES = ['AsIs', 'IPIfNonMatch', 'IPOnDemand'];

function Section({
  title,
  summary,
  custom,
  children,
}: {
  title: string;
  summary: string;
  custom: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(custom);
  return (
    <section className={`squad-section${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="squad-section-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="squad-section-title">{title}</span>
        <span className={`squad-section-summary${custom ? ' is-custom' : ''}`}>{summary}</span>
        <DownOutlined aria-hidden className="squad-section-chevron" />
      </button>
      <div className="squad-section-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

export default function SquadDetail({ squad, onBack, onEditKeys }: SquadDetailProps) {
  const { t } = useTranslation();
  const [messageApi, messageHolder] = message.useMessage();
  const [modal, modalHolder] = Modal.useModal();
  const { allSetting } = useAllSettings();
  const { update, remove } = useSquadMutations();
  const [settings, setSettings] = useState<SquadSettings>(squad.settings);
  const [saving, setSaving] = useState(false);
  const isJson = squad.subFormat === 'json';

  // A refetched squad (after a save) restarts the draft from what the server stored.
  const [draftOf, setDraftOf] = useState(squad);
  if (draftOf !== squad) {
    setDraftOf(squad);
    setSettings(squad.settings);
  }

  const clientTemplate = useQuery({
    queryKey: ['squads', 'clientTemplate'],
    queryFn: async () => {
      const msg = await HttpUtil.get<string>('/panel/api/squads/clientTemplate', undefined, {
        silent: true,
      });
      if (!msg?.success) throw new Error(msg?.msg || 'clientTemplate');
      return String(msg.obj ?? '');
    },
    enabled: isJson,
    staleTime: 60_000,
  });

  const patch = (next: Partial<SquadSettings>) => setSettings((prev) => ({ ...prev, ...next }));
  const dirty = JSON.stringify(settings) !== JSON.stringify(squad.settings);
  const everyone = (value: string | number) =>
    t('bog.squad.everyone', { value: value === '' ? t('bog.squad.notSet') : value });

  const statusOwn = SQUAD_STATUS_KEYS.filter((key) => settings.statusTemplates[key]);
  const linkOwn =
    [settings.title, settings.supportUrl, settings.profileUrl, settings.announce].filter(Boolean)
      .length +
    (settings.updateHours > 0 ? 1 : 0) +
    settings.headers.length;
  const customParts = [
    linkOwn > 0 && t('bog.squad.partLink'),
    statusOwn.length > 0 && t('bog.squad.partLabels'),
    settings.deviceLimit > 0 && t('bog.squad.partDevices'),
    settings.jsonTemplate !== '' && t('bog.squad.partJson'),
  ].filter((part): part is string => typeof part === 'string');

  const template = parseTemplate(settings.jsonTemplate);
  const editTemplate = (fn: (current: ClientTemplate) => ClientTemplate) => {
    if (template) patch({ jsonTemplate: stringifyTemplate(fn(template)) });
  };

  async function save() {
    setSaving(true);
    try {
      const msg = await update(squad.id, {
        name: squad.name,
        subFormat: squad.subFormat,
        items: squad.items,
        settings,
      });
      if (!msg?.success) messageApi.error(msg?.msg || t('somethingWentWrong'));
    } finally {
      setSaving(false);
    }
  }

  function confirmDelete() {
    modal.confirm({
      title: t('pages.squads.deleteConfirm', { name: squad.name }),
      okButtonProps: { danger: true },
      okText: t('delete'),
      cancelText: t('cancel'),
      onOk: async () => {
        const msg = await remove(squad.id);
        if (msg?.success) onBack();
        else messageApi.error(msg?.msg || t('somethingWentWrong'));
      },
    });
  }

  const keyCount = squad.items.filter(
    (item) => item.type === 'inbound' || item.type === 'external',
  ).length;

  return (
    <div className="squad-detail">
      {messageHolder}
      {modalHolder}
      <button type="button" className="squad-back" onClick={onBack}>
        <ArrowLeftOutlined aria-hidden /> {t('menu.squads')}
      </button>
      <h1 className="squad-detail-name bog-display">{squad.name}</h1>
      <div className="squad-detail-members">
        {t('pages.squads.members', { count: squad.members })}
      </div>

      <div className="squad-hero">
        <div className="squad-hero-title bog-display">
          {customParts.length > 0
            ? t('bog.squad.custom', { list: customParts.join(', ') })
            : t('bog.squad.asEveryone')}
        </div>
        <div className="squad-hero-body">
          {customParts.length > 0
            ? t('bog.squad.customHint', { count: squad.members })
            : t('bog.squad.sameHint')}
        </div>
      </div>

      <Section
        title={t('bog.squad.keys')}
        summary={`${t('pages.squads.keys', { count: keyCount })} · ${isJson ? t('pages.squads.formatJson') : t('pages.squads.formatLinks')}`}
        custom={false}
      >
        <p className="squad-help">{t('bog.squad.keysHelp')}</p>
        <Button onClick={onEditKeys}>{t('bog.squad.editKeys')}</Button>
      </Section>

      <Section
        title={t('bog.squad.link')}
        summary={linkOwn > 0 ? t('bog.squad.ownCount', { count: linkOwn }) : t('bog.squad.same')}
        custom={linkOwn > 0}
      >
        <div className="squad-fields">
          {(
            [
              ['title', 'bog.squad.title', allSetting.subTitle],
              ['supportUrl', 'bog.squad.supportUrl', allSetting.subSupportUrl],
              ['profileUrl', 'bog.squad.profileUrl', allSetting.subProfileUrl],
              ['announce', 'bog.squad.announce', allSetting.subAnnounce],
            ] as const
          ).map(([key, label, panel]) => (
            <label key={key} className="squad-field">
              <span className="squad-field-label">
                {t(label)}
                <span className="squad-field-everyone">{everyone(panel)}</span>
              </span>
              <Input
                aria-label={t(label)}
                value={settings[key]}
                placeholder={panel || t('bog.squad.notSet')}
                allowClear
                onChange={(event) => patch({ [key]: event.target.value })}
              />
            </label>
          ))}
          <label className="squad-field">
            <span className="squad-field-label">
              {t('bog.squad.updateHours')}
              <span className="squad-field-everyone">{everyone(allSetting.subUpdates)}</span>
            </span>
            <InputNumber
              aria-label={t('bog.squad.updateHours')}
              min={0}
              max={8760}
              style={{ width: '100%' }}
              value={settings.updateHours || null}
              placeholder={String(allSetting.subUpdates)}
              onChange={(value) => patch({ updateHours: Number(value) || 0 })}
            />
          </label>
        </div>
        <div className="squad-subhead">{t('bog.squad.headers')}</div>
        <p className="squad-help">{t('bog.squad.headersHelp')}</p>
        {settings.headers.map((header, index) => (
          <div key={index} className="squad-header-row">
            <Input
              aria-label={t('bog.squad.headerName')}
              placeholder={t('bog.squad.headerName')}
              value={header.name}
              onChange={(event) =>
                patch({
                  headers: settings.headers.map((h, i) =>
                    i === index ? { ...h, name: event.target.value } : h,
                  ),
                })
              }
            />
            <Input
              aria-label={t('bog.squad.headerValue')}
              placeholder={t('bog.squad.headerValue')}
              value={header.value}
              onChange={(event) =>
                patch({
                  headers: settings.headers.map((h, i) =>
                    i === index ? { ...h, value: event.target.value } : h,
                  ),
                })
              }
            />
            <Button
              type="text"
              danger
              icon={<DeleteOutlined aria-hidden />}
              aria-label={t('delete')}
              onClick={() => patch({ headers: settings.headers.filter((_, i) => i !== index) })}
            />
          </div>
        ))}
        <Button
          icon={<PlusOutlined aria-hidden />}
          onClick={() => patch({ headers: [...settings.headers, { name: '', value: '' }] })}
        >
          {t('bog.squad.addHeader')}
        </Button>
      </Section>

      <Section
        title={t('bog.squad.labels')}
        summary={
          statusOwn.length > 0
            ? t('bog.squad.ownCount', { count: statusOwn.length })
            : t('bog.squad.same')
        }
        custom={statusOwn.length > 0}
      >
        <p className="squad-help">{t('bog.squad.labelsHelp')}</p>
        <div className="squad-fields is-two">
          {SQUAD_STATUS_KEYS.map((key) => {
            const panel = String(allSetting[STATUS_SETTING[key]] ?? '');
            return (
              <div key={key} className="squad-field">
                <span className="squad-field-label">
                  {t(`pages.settings.${STATUS_SETTING[key]}`)}
                </span>
                <RemarkTemplateField
                  multiline
                  rows={2}
                  aria-label={t(`pages.settings.${STATUS_SETTING[key]}`)}
                  placeholder={panel || t('bog.squad.notSet')}
                  value={settings.statusTemplates[key] ?? ''}
                  maxLength={8192}
                  onChange={(value) =>
                    patch({ statusTemplates: { ...settings.statusTemplates, [key]: value } })
                  }
                />
              </div>
            );
          })}
        </div>
      </Section>

      <Section
        title={t('bog.squad.devices')}
        summary={
          settings.deviceLimit > 0
            ? t('bog.squad.devicesOwn', { count: settings.deviceLimit })
            : t('bog.squad.same')
        }
        custom={settings.deviceLimit > 0}
      >
        <label className="squad-field squad-field-narrow">
          <span className="squad-field-label">{t('bog.squad.deviceLimit')}</span>
          <InputNumber
            aria-label={t('bog.squad.deviceLimit')}
            min={0}
            max={1000}
            style={{ width: '100%' }}
            value={settings.deviceLimit}
            onChange={(value) => patch({ deviceLimit: Number(value) || 0 })}
          />
        </label>
        <p className="squad-help">{t('bog.squad.deviceLimitHelp')}</p>
      </Section>

      <Section
        title={t('bog.squad.json')}
        summary={settings.jsonTemplate ? t('bog.squad.jsonOwnShort') : t('bog.squad.same')}
        custom={settings.jsonTemplate !== ''}
      >
        {!isJson ? (
          <Alert type="info" showIcon title={t('bog.squad.jsonLinksOnly')} />
        ) : (
          <>
            <div className="squad-json-toggle">
              <Switch
                checked={settings.jsonTemplate !== ''}
                aria-label={t('bog.squad.jsonOwn')}
                loading={clientTemplate.isFetching}
                onChange={(on) => patch({ jsonTemplate: on ? (clientTemplate.data ?? '{}') : '' })}
              />
              <span>{t('bog.squad.jsonOwn')}</span>
              {settings.jsonTemplate !== '' && (
                <Tooltip title={t('bog.squad.jsonReset')}>
                  <Button
                    type="text"
                    icon={<ReloadOutlined aria-hidden />}
                    aria-label={t('bog.squad.jsonReset')}
                    onClick={() => patch({ jsonTemplate: clientTemplate.data ?? '{}' })}
                  />
                </Tooltip>
              )}
            </div>
            <p className="squad-help">
              {settings.jsonTemplate ? t('bog.squad.jsonHelp') : t('bog.squad.jsonOff')}
            </p>
            {settings.jsonTemplate !== '' && (
              <>
                {template ? (
                  <div className="squad-fields">
                    <label className="squad-field">
                      <span className="squad-field-label">{t('bog.squad.dns')}</span>
                      <Select
                        mode="tags"
                        aria-label={t('bog.squad.dns')}
                        tagRender={selectTagRender}
                        value={getDnsServers(template)}
                        tokenSeparators={[',', ' ']}
                        placeholder="1.1.1.1"
                        onChange={(servers: string[]) =>
                          editTemplate((current) => setDnsServers(current, servers))
                        }
                      />
                    </label>
                    {(['socks', 'http'] as LocalProxy[]).map((protocol) => (
                      <label key={protocol} className="squad-field">
                        <span className="squad-field-label">
                          {t(protocol === 'socks' ? 'bog.squad.socksPort' : 'bog.squad.httpPort')}
                        </span>
                        <InputNumber
                          aria-label={t(
                            protocol === 'socks' ? 'bog.squad.socksPort' : 'bog.squad.httpPort',
                          )}
                          min={1}
                          max={65535}
                          style={{ width: '100%' }}
                          value={getLocalPort(template, protocol)}
                          placeholder={t('bog.squad.portOff')}
                          onChange={(value) =>
                            editTemplate((current) =>
                              setLocalPort(current, protocol, value ? Number(value) : null),
                            )
                          }
                        />
                      </label>
                    ))}
                    <label className="squad-field">
                      <span className="squad-field-label">{t('bog.squad.logLevel')}</span>
                      <Select
                        aria-label={t('bog.squad.logLevel')}
                        value={getPath(template, 'log', 'loglevel') || undefined}
                        options={LOG_LEVELS.map((value) => ({ value, label: value }))}
                        onChange={(value: string) =>
                          editTemplate((current) => setPath(current, 'log', 'loglevel', value))
                        }
                      />
                    </label>
                    <label className="squad-field">
                      <span className="squad-field-label">{t('bog.squad.domainStrategy')}</span>
                      <Select
                        aria-label={t('bog.squad.domainStrategy')}
                        value={getPath(template, 'routing', 'domainStrategy') || undefined}
                        options={DOMAIN_STRATEGIES.map((value) => ({ value, label: value }))}
                        onChange={(value: string) =>
                          editTemplate((current) =>
                            setPath(current, 'routing', 'domainStrategy', value),
                          )
                        }
                      />
                    </label>
                  </div>
                ) : (
                  <Alert type="warning" showIcon title={t('bog.squad.jsonInvalid')} />
                )}
                <div className="squad-json-editor">
                  <JsonEditor
                    value={settings.jsonTemplate}
                    onChange={(value) => patch({ jsonTemplate: value })}
                    minHeight="260px"
                    maxHeight="560px"
                  />
                </div>
              </>
            )}
          </>
        )}
      </Section>

      <section className="squad-section is-danger is-open">
        <div className="squad-section-head is-static">
          <span className="squad-section-title">{t('bog.squad.danger')}</span>
        </div>
        <div className="squad-section-body">
          <Tooltip title={squad.members > 0 ? t('pages.squads.deleteBlocked') : undefined}>
            <Button
              danger
              icon={<DeleteOutlined aria-hidden />}
              disabled={squad.members > 0}
              onClick={confirmDelete}
            >
              {t('bog.squad.delete')}
            </Button>
          </Tooltip>
        </div>
      </section>

      <div className={`squad-savebar${dirty ? ' is-visible' : ''}`} aria-hidden={!dirty}>
        <span>{t('bog.squad.unsaved')}</span>
        <Button onClick={() => setSettings(squad.settings)} disabled={saving}>
          {t('cancel')}
        </Button>
        <Button type="primary" loading={saving} onClick={save}>
          {t('save')}
        </Button>
      </div>
    </div>
  );
}
