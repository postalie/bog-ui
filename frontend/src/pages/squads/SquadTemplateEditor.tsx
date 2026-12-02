import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  Alert,
  Button,
  Dropdown,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Tooltip,
  message,
} from 'antd';
import type { MenuProps } from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  DownOutlined,
  ImportOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons';

import { JsonEditor, selectTagRender } from '@/components/form';
import SquadSection from './SquadSection';
import {
  TEMPLATE_PRESETS,
  TEMPLATE_SECTIONS,
  TemplateFragmentError,
  addFragment,
  describeEntry,
  getDnsServers,
  getLocalPort,
  getPath,
  moveEntry,
  parseFragment,
  parseTemplate,
  removeEntry,
  sectionEntries,
  setDnsServers,
  setLocalPort,
  setPath,
  stringifyTemplate,
  type ClientTemplate,
  type LocalProxy,
  type TemplateAddition,
} from './squadTemplate';

const LOG_LEVELS = ['debug', 'info', 'warning', 'error', 'none'];
const DOMAIN_STRATEGIES = ['AsIs', 'IPIfNonMatch', 'IPOnDemand'];
const ARRAY_SECTIONS = new Set(['inbounds', 'outbounds', 'fakedns']);

type EditorMode = 'blocks' | 'raw';

interface SquadTemplateEditorProps {
  value: string;
  onChange: (next: string) => void;
  onReset: () => void;
  resetting: boolean;
}

function additionText(t: TFunction, added: TemplateAddition): string {
  const parts = [
    added.rules > 0 && t('bog.squad.tplRules', { count: added.rules }),
    added.outbounds > 0 && t('bog.squad.tplOutbounds', { count: added.outbounds }),
    added.inbounds > 0 && t('bog.squad.tplInbounds', { count: added.inbounds }),
    added.dnsServers > 0 && t('bog.squad.tplDnsServers', { count: added.dnsServers }),
    added.sections.length > 0 && t('bog.squad.tplSections', { list: added.sections.join(', ') }),
  ].filter((part): part is string => typeof part === 'string');
  return parts.join(', ');
}

function errorKey(error: unknown): string {
  return error instanceof TemplateFragmentError ? error.key : 'bog.squad.tplPasteUnknown';
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function sameJson(text: string, value: unknown): boolean {
  try {
    return JSON.stringify(JSON.parse(text)) === JSON.stringify(value);
  } catch {
    return false;
  }
}

// Edits one top-level section; a typo stays local until the JSON parses again.
function SubtreeEditor({ value, onChange }: { value: unknown; onChange: (next: unknown) => void }) {
  const { t } = useTranslation();
  const canonical = JSON.stringify(value, null, 2);
  const [text, setText] = useState(canonical);
  const [seen, setSeen] = useState(canonical);
  if (seen !== canonical) {
    setSeen(canonical);
    if (!sameJson(text, value)) setText(canonical);
  }
  const valid = isJson(text);
  return (
    <div className="squad-json-editor">
      <JsonEditor
        value={text}
        minHeight="120px"
        maxHeight="420px"
        onChange={(next) => {
          setText(next);
          try {
            onChange(JSON.parse(next) as unknown);
          } catch {
            // keep the draft until it parses
          }
        }}
      />
      {!valid && <div className="squad-block-error">{t('bog.squad.tplBlockInvalid')}</div>}
    </div>
  );
}

export default function SquadTemplateEditor({
  value,
  onChange,
  onReset,
  resetting,
}: SquadTemplateEditorProps) {
  const { t } = useTranslation();
  const [messageApi, messageHolder] = message.useMessage();
  const [mode, setMode] = useState<EditorMode>('blocks');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const template = parseTemplate(value);
  const shownMode: EditorMode = template ? mode : 'raw';

  const edit = (fn: (current: ClientTemplate) => ClientTemplate) => {
    if (template) onChange(stringifyTemplate(fn(template)));
  };

  function insert(fragment: unknown) {
    if (!template) return;
    try {
      const result = addFragment(template, fragment);
      onChange(stringifyTemplate(result.template));
      messageApi.success(t('bog.squad.tplAdded', { list: additionText(t, result.added) }));
    } catch (error) {
      messageApi.error(t(errorKey(error)));
    }
  }

  let pastePreview: { ok: boolean; text: string } | null = null;
  if (pasteOpen && template && pasteText.trim() !== '') {
    try {
      const { added } = addFragment(template, parseFragment(pasteText));
      pastePreview = {
        ok: true,
        text: t('bog.squad.tplWillAdd', { list: additionText(t, added) }),
      };
    } catch (error) {
      pastePreview = { ok: false, text: t(errorKey(error)) };
    }
  }

  function applyPaste() {
    try {
      insert(parseFragment(pasteText));
      setPasteOpen(false);
      setPasteText('');
    } catch (error) {
      messageApi.error(t(errorKey(error)));
    }
  }

  const present = template ? Object.keys(template) : [];
  const ordered = [
    ...TEMPLATE_SECTIONS.filter((key) => present.includes(key)),
    ...present.filter((key) => !(TEMPLATE_SECTIONS as readonly string[]).includes(key)),
  ];

  const addMenu: MenuProps['items'] = [
    {
      type: 'group',
      key: 'rules',
      label: t('bog.squad.tplPresetRules'),
      children: TEMPLATE_PRESETS.filter((p) => p.group === 'rules').map((p) => ({
        key: p.key,
        label: t(`bog.squad.${p.key}`),
      })),
    },
    {
      type: 'group',
      key: 'dns',
      label: t('bog.squad.tplPresetDns'),
      children: TEMPLATE_PRESETS.filter((p) => p.group === 'dns').map((p) => ({
        key: p.key,
        label: t(`bog.squad.${p.key}`),
      })),
    },
    {
      type: 'group',
      key: 'sections',
      label: t('bog.squad.tplPresetSections'),
      children: TEMPLATE_SECTIONS.filter((key) => !present.includes(key)).map((key) => ({
        key: `section:${key}`,
        label: key,
      })),
    },
  ];

  function onAddMenu(key: string) {
    if (key.startsWith('section:')) {
      const section = key.slice('section:'.length);
      edit((current) => ({
        ...current,
        [section]: ARRAY_SECTIONS.has(section) ? [] : {},
      }));
      return;
    }
    const preset = TEMPLATE_PRESETS.find((p) => p.key === key);
    if (preset) insert(preset.fragment);
  }

  const dnsByAddress = new Map(
    (template ? (sectionEntries(template, 'dns') ?? []) : []).flatMap((server) =>
      typeof server === 'object' && server !== null && 'address' in server
        ? [[String((server as { address: unknown }).address), server] as const]
        : [],
    ),
  );

  return (
    <div className="squad-template">
      {messageHolder}
      <div className="squad-template-toolbar">
        <Segmented<EditorMode>
          value={shownMode}
          disabled={!template}
          onChange={setMode}
          options={[
            { value: 'blocks', label: t('bog.squad.tplBlocks') },
            { value: 'raw', label: t('bog.squad.tplRaw') },
          ]}
        />
        <div className="squad-template-actions">
          <Dropdown
            disabled={!template}
            trigger={['click']}
            menu={{ items: addMenu, onClick: ({ key }) => onAddMenu(key) }}
          >
            <Button icon={<PlusOutlined aria-hidden />}>
              {t('bog.squad.tplAdd')} <DownOutlined aria-hidden />
            </Button>
          </Dropdown>
          <Button
            icon={<ImportOutlined aria-hidden />}
            disabled={!template}
            onClick={() => setPasteOpen(true)}
          >
            {t('bog.squad.tplPaste')}
          </Button>
          <Tooltip title={t('bog.squad.jsonReset')}>
            <Button
              type="text"
              icon={<ReloadOutlined aria-hidden />}
              aria-label={t('bog.squad.jsonReset')}
              loading={resetting}
              onClick={onReset}
            />
          </Tooltip>
        </div>
      </div>

      {!template && <Alert type="warning" showIcon title={t('bog.squad.jsonInvalid')} />}

      {template && shownMode === 'blocks' && (
        <>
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
                  edit((current) =>
                    setDnsServers(
                      current,
                      servers.map((address) => dnsByAddress.get(address) ?? address),
                    ),
                  )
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
                  onChange={(port) =>
                    edit((current) => setLocalPort(current, protocol, port ? Number(port) : null))
                  }
                />
              </label>
            ))}
            <label className="squad-field">
              <span className="squad-field-label">{t('bog.squad.logLevel')}</span>
              <Select
                aria-label={t('bog.squad.logLevel')}
                value={getPath(template, 'log', 'loglevel') || undefined}
                options={LOG_LEVELS.map((level) => ({
                  value: level,
                  label: level,
                }))}
                onChange={(level: string) =>
                  edit((current) => setPath(current, 'log', 'loglevel', level))
                }
              />
            </label>
            <label className="squad-field">
              <span className="squad-field-label">{t('bog.squad.domainStrategy')}</span>
              <Select
                aria-label={t('bog.squad.domainStrategy')}
                value={getPath(template, 'routing', 'domainStrategy') || undefined}
                options={DOMAIN_STRATEGIES.map((strategy) => ({
                  value: strategy,
                  label: strategy,
                }))}
                onChange={(strategy: string) =>
                  edit((current) => setPath(current, 'routing', 'domainStrategy', strategy))
                }
              />
            </label>
          </div>

          <div className="squad-blocks">
            {ordered.map((section) => {
              const entries = sectionEntries(template, section);
              return (
                <SquadSection
                  key={section}
                  compact
                  title={<code>{section}</code>}
                  summary={
                    entries ? t('bog.squad.tplEntries', { count: entries.length }) : undefined
                  }
                  extra={
                    <Tooltip title={t('bog.squad.tplRemoveBlock')}>
                      <Button
                        type="text"
                        size="small"
                        danger
                        icon={<DeleteOutlined aria-hidden />}
                        aria-label={t('bog.squad.tplRemoveBlock')}
                        onClick={() =>
                          edit((current) => {
                            const next = { ...current };
                            delete next[section];
                            return next;
                          })
                        }
                      />
                    </Tooltip>
                  }
                >
                  {entries && entries.length > 0 && (
                    <ol className="squad-entries">
                      {entries.map((entry, index) => (
                        <li key={index} className="squad-entry">
                          <span className="squad-entry-pos bog-num">{index + 1}</span>
                          <span className="squad-entry-text">{describeEntry(section, entry)}</span>
                          <Button
                            type="text"
                            size="small"
                            icon={<ArrowUpOutlined aria-hidden />}
                            aria-label={t('bog.squad.tplMoveUp')}
                            disabled={index === 0}
                            onClick={() =>
                              edit((current) => moveEntry(current, section, index, index - 1))
                            }
                          />
                          <Button
                            type="text"
                            size="small"
                            icon={<ArrowDownOutlined aria-hidden />}
                            aria-label={t('bog.squad.tplMoveDown')}
                            disabled={index === entries.length - 1}
                            onClick={() =>
                              edit((current) => moveEntry(current, section, index, index + 1))
                            }
                          />
                          <Button
                            type="text"
                            size="small"
                            danger
                            icon={<DeleteOutlined aria-hidden />}
                            aria-label={t('delete')}
                            onClick={() => edit((current) => removeEntry(current, section, index))}
                          />
                        </li>
                      ))}
                    </ol>
                  )}
                  <SubtreeEditor
                    value={template[section]}
                    onChange={(next) => edit((current) => ({ ...current, [section]: next }))}
                  />
                </SquadSection>
              );
            })}
          </div>
        </>
      )}

      {shownMode === 'raw' && (
        <div className="squad-json-editor">
          <JsonEditor value={value} onChange={onChange} minHeight="320px" maxHeight="70vh" />
        </div>
      )}

      <Modal
        open={pasteOpen}
        title={t('bog.squad.tplPasteTitle')}
        width={640}
        onCancel={() => setPasteOpen(false)}
        okText={t('bog.squad.tplAdd')}
        cancelText={t('cancel')}
        okButtonProps={{ disabled: !pastePreview?.ok }}
        onOk={applyPaste}
      >
        <p className="squad-help">{t('bog.squad.tplPasteHelp')}</p>
        <Input.TextArea
          className="squad-paste-area"
          aria-label={t('bog.squad.tplPasteTitle')}
          autoSize={{ minRows: 8, maxRows: 18 }}
          value={pasteText}
          spellCheck={false}
          placeholder={
            '{ "type": "field", "domain": ["geosite:category-ads-all"], "outboundTag": "block" }'
          }
          onChange={(event) => setPasteText(event.target.value)}
        />
        {pastePreview && (
          <div className={`squad-paste-preview${pastePreview.ok ? '' : ' is-error'}`}>
            {pastePreview.text}
          </div>
        )}
      </Modal>
    </div>
  );
}
