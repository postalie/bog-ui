import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input, Select, Switch } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';

import { selectTagRender } from '@/components/form';
import type { SquadItem, SquadSettings, SquadTemplate } from '@/schemas/squad';
import { newSquadRef, squadSlotRef, type SquadSlot } from '@/lib/xray/squadSlots';
import SquadTemplateEditor from './SquadTemplateEditor';

interface SquadTemplatesPanelProps {
  settings: SquadSettings;
  patch: (next: Partial<SquadSettings>) => void;
  items: SquadItem[];
  setItems: (next: SquadItem[]) => void;
  slots: SquadSlot[];
  panelTemplate: string | undefined;
  loadingPanelTemplate: boolean;
}

const MAIN = 'main';

// The squad's main client template plus named ones; each key or balancer config picks one.
export default function SquadTemplatesPanel({
  settings,
  patch,
  items,
  setItems,
  slots,
  panelTemplate,
  loadingPanelTemplate,
}: SquadTemplatesPanelProps) {
  const { t } = useTranslation();
  const [active, setActive] = useState(MAIN);
  const templates = settings.templates;
  const current = templates.find((template) => template.id === active);

  const usedBy = (id: string) =>
    slots.filter((slot) => {
      const item = items[slot.index];
      return item && item.type !== 'route' && item.template === id;
    });

  function setTemplates(next: SquadTemplate[]) {
    patch({ templates: next });
  }

  function createTemplate() {
    const id = newSquadRef('t');
    const json = settings.jsonTemplate || panelTemplate || '{}';
    setTemplates([
      ...templates,
      { id, name: t('bog.squad.tplNewName', { n: templates.length + 1 }), json },
    ]);
    setActive(id);
  }

  function deleteTemplate(id: string) {
    setTemplates(templates.filter((template) => template.id !== id));
    setItems(
      items.map((item) =>
        item.type !== 'route' && item.template === id ? { ...item, template: '' } : item,
      ),
    );
    setActive(MAIN);
  }

  function assign(id: string, refs: string[]) {
    setItems(
      items.map((item) => {
        if (item.type === 'route') return item;
        const ref = squadSlotRef(item);
        if (ref && refs.includes(ref)) return { ...item, template: id };
        return item.template === id ? { ...item, template: '' } : item;
      }),
    );
  }

  const mainUsers = slots.filter((slot) => {
    const item = items[slot.index];
    return item && item.type !== 'route' && !item.template;
  });

  return (
    <div className="squad-templates">
      <div className="squad-tpl-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={active === MAIN}
          className={`squad-tpl-tab${active === MAIN ? ' is-active' : ''}`}
          onClick={() => setActive(MAIN)}
        >
          {t('bog.squad.tplMain')}
        </button>
        {templates.map((template) => (
          <button
            key={template.id}
            type="button"
            role="tab"
            aria-selected={active === template.id}
            className={`squad-tpl-tab${active === template.id ? ' is-active' : ''}`}
            onClick={() => setActive(template.id)}
          >
            {template.name || template.id}
            <span className="squad-tpl-count">{usedBy(template.id).length}</span>
          </button>
        ))}
        <button type="button" className="squad-tpl-tab is-add" onClick={createTemplate}>
          <PlusOutlined aria-hidden /> {t('bog.squad.tplNew')}
        </button>
      </div>

      {current ? (
        <div className="squad-tpl-body" key={current.id}>
          <div className="squad-fields">
            <label className="squad-field">
              <span className="squad-field-label">{t('bog.squad.tplName')}</span>
              <Input
                aria-label={t('bog.squad.tplName')}
                value={current.name}
                maxLength={64}
                onChange={(event) =>
                  setTemplates(
                    templates.map((template) =>
                      template.id === current.id
                        ? { ...template, name: event.target.value }
                        : template,
                    ),
                  )
                }
              />
            </label>
            <label className="squad-field squad-field-wide">
              <span className="squad-field-label">{t('bog.squad.tplConfigs')}</span>
              <Select
                mode="multiple"
                aria-label={t('bog.squad.tplConfigs')}
                tagRender={selectTagRender}
                placeholder={t('bog.squad.tplConfigsNone')}
                value={usedBy(current.id).map((slot) => slot.ref)}
                options={slots.map((slot) => ({
                  value: slot.ref,
                  label: `${slot.index + 1}. ${slot.label}`,
                }))}
                onChange={(refs: string[]) => assign(current.id, refs)}
              />
            </label>
          </div>
          <p className="squad-help">{t('bog.squad.tplConfigsHelp')}</p>
          <SquadTemplateEditor
            value={current.json}
            onChange={(json) =>
              setTemplates(
                templates.map((template) =>
                  template.id === current.id ? { ...template, json } : template,
                ),
              )
            }
            resetting={loadingPanelTemplate}
            onReset={() =>
              setTemplates(
                templates.map((template) =>
                  template.id === current.id
                    ? { ...template, json: panelTemplate ?? '{}' }
                    : template,
                ),
              )
            }
          />
          <Button
            danger
            className="squad-inline-button"
            icon={<DeleteOutlined aria-hidden />}
            onClick={() => deleteTemplate(current.id)}
          >
            {t('bog.squad.tplDelete')}
          </Button>
        </div>
      ) : (
        <div className="squad-tpl-body">
          <div className="squad-json-toggle">
            <Switch
              checked={settings.jsonTemplate !== ''}
              aria-label={t('bog.squad.jsonOwn')}
              loading={loadingPanelTemplate}
              onChange={(on) => patch({ jsonTemplate: on ? (panelTemplate ?? '{}') : '' })}
            />
            <span>{t('bog.squad.jsonOwn')}</span>
          </div>
          <p className="squad-help">
            {settings.jsonTemplate ? t('bog.squad.jsonHelp') : t('bog.squad.jsonOff')}{' '}
            {templates.length > 0 &&
              t('bog.squad.tplMainUsers', {
                list: mainUsers.map((slot) => slot.label).join(', ') || '—',
              })}
          </p>
          {settings.jsonTemplate !== '' && (
            <SquadTemplateEditor
              value={settings.jsonTemplate}
              onChange={(jsonTemplate) => patch({ jsonTemplate })}
              resetting={loadingPanelTemplate}
              onReset={() => patch({ jsonTemplate: panelTemplate ?? '{}' })}
            />
          )}
        </div>
      )}
    </div>
  );
}
