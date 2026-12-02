import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Controller, FormProvider, useFieldArray, useForm, useWatch } from 'react-hook-form';
import type { FieldPath } from 'react-hook-form';
import {
  Alert,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Typography,
  message,
} from 'antd';
import {
  ApartmentOutlined,
  DeleteOutlined,
  HolderOutlined,
  KeyOutlined,
  PlusOutlined,
} from '@ant-design/icons';

import { ChoiceSelect } from '@/components/form/ChoiceSelect';
import { FormField } from '@/components/form/rhf';
import { JsonEditor, selectTagRender } from '@/components/form';
import { usePointerRowReorder } from '@/hooks/usePointerRowReorder';
import { useInboundOptions } from '@/api/queries/useInboundOptions';
import { SHARE_LINK_PROTOCOLS, useHandoutOutbounds } from '@/api/queries/useOutboundTags';
import { useSquadMutations } from '@/api/queries/useSquads';
import {
  SquadFormSchema,
  type Squad,
  type SquadFormValues,
  type SquadFormat,
  type SquadItem,
  type SquadStrategy,
} from '@/schemas/squad';
import type { InboundOption } from '@/schemas/client';

// The protocols a subscription can hand out; the server refuses any other key.
export const SQUAD_KEY_PROTOCOLS = new Set([
  'vmess',
  'vless',
  'trojan',
  'shadowsocks',
  'hysteria',
  'wireguard',
  'amneziawg',
  'mtproto',
  'tuic',
  'masque',
]);

const STRATEGIES: { value: SquadStrategy; labelKey: string }[] = [
  { value: 'leastPing', labelKey: 'pages.squads.strategyLeastPing' },
  { value: 'leastLoad', labelKey: 'pages.squads.strategyLeastLoad' },
  { value: 'random', labelKey: 'pages.squads.strategyRandom' },
  { value: 'roundRobin', labelKey: 'pages.squads.strategyRoundRobin' },
];

export function inboundTitle(option: InboundOption | undefined, id: number): string {
  if (!option) return `#${id}`;
  return option.remark || option.tag || `#${id}`;
}

export function inboundMeta(option: InboundOption | undefined): string {
  if (!option) return '';
  return [option.protocol, option.port].filter(Boolean).join(' · ');
}

const { Text } = Typography;

interface SquadFormModalProps {
  open: boolean;
  squad: Squad | null;
  onClose: () => void;
}

const JSON_PATCH_EXAMPLE = '{"dns": {"servers": ["1.1.1.1"]}, "routing": {"+rules": [...]}}';

export default function SquadFormModal({ open, squad, onClose }: SquadFormModalProps) {
  const { t } = useTranslation();
  const [messageApi, contextHolder] = message.useMessage();
  const { data: inboundOptions = [] } = useInboundOptions();
  const { data: handoutOutbounds = [] } = useHandoutOutbounds();
  const outboundByTag = new Map(handoutOutbounds.map((ob) => [ob.tag, ob]));
  const { create, update } = useSquadMutations();
  const [saving, setSaving] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const methods = useForm<SquadFormValues>({
    defaultValues: { name: '', subFormat: 'links', items: [], jsonPatch: '' },
  });
  const { control, reset, getValues, setValue, setError } = methods;
  const { fields, append, remove, move } = useFieldArray({ control, name: 'items' });
  const items = useWatch({ control, name: 'items' }) ?? [];
  const subFormat = useWatch({ control, name: 'subFormat' }) ?? 'links';
  const hasBalancers = items.some((item) => item.type === 'balancer');
  const hasRoutes = items.some((item) => item.type === 'route');

  useEffect(() => {
    if (open) {
      reset({
        name: squad?.name ?? '',
        subFormat: squad?.subFormat ?? 'links',
        items: squad?.items ?? [],
        jsonPatch: squad?.jsonPatch ?? '',
      });
    }
  }, [open, squad, reset]);

  const optionById = useMemo(
    () => new Map(inboundOptions.map((option) => [option.id, option])),
    [inboundOptions],
  );
  const keyIds = items.flatMap((item) =>
    item.type === 'inbound' || item.type === 'external' ? [item.inboundId] : [],
  );
  const addableKeys = inboundOptions
    .filter((option) => SQUAD_KEY_PROTOCOLS.has(option.protocol ?? ''))
    .filter((option) => !keyIds.includes(option.id))
    .map((option) => ({
      value: option.id,
      label: `${inboundTitle(option, option.id)} — ${inboundMeta(option)}`,
    }));
  const memberOptions = keyIds.map((id) => ({
    value: id,
    label:
      id < 0
        ? items.flatMap((item) =>
            item.type === 'external' && item.inboundId === id
              ? [item.remark || item.outboundTag]
              : [],
          )[0] || String(id)
        : inboundTitle(optionById.get(id), id),
  }));

  const { drag, onPointerDown } = usePointerRowReorder({
    containerRef: listRef,
    getRowKey: (row) => {
      const index = Number(row.dataset.rowKey);
      return Number.isInteger(index) && index >= 0 && index < fields.length ? index : null;
    },
    onDrop: ({ from, to }) => move(from, to),
  });

  // A removed key leaves every balancer too; a balancer left with no key goes with it.
  function removeItem(index: number) {
    const removed = getValues(`items.${index}`);
    remove(index);
    if (removed?.type !== 'inbound' && removed?.type !== 'external') return;
    const next = getValues('items');
    const pruned: SquadItem[] = [];
    for (const item of next) {
      if (item.type === 'route' && item.target === 'key' && item.inboundId === removed.inboundId)
        continue;
      if (item.type !== 'balancer') {
        pruned.push(item);
        continue;
      }
      const inboundIds = item.inboundIds.filter((id) => id !== removed.inboundId);
      if (inboundIds.length === 0) continue;
      const costs = item.costs ? { ...item.costs } : undefined;
      if (costs) delete costs[String(removed.inboundId)];
      pruned.push({ ...item, inboundIds, costs });
    }
    setValue('items', pruned);
  }

  function addBalancer() {
    append({
      type: 'balancer',
      remark: t('pages.squads.balancerDefaultName'),
      strategy: 'leastPing',
      inboundIds: keyIds,
      costs: undefined,
    });
  }

  function addOutbound(outboundTag: string) {
    append({
      type: 'external',
      inboundId: Math.min(0, ...keyIds) - 1,
      outboundTag,
      remark: '',
    });
  }

  async function submit() {
    const parsed = SquadFormSchema.safeParse(getValues());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue && issue.path.length > 0) {
        setError(issue.path.join('.') as FieldPath<SquadFormValues>, { message: issue.message });
      }
      messageApi.error(t(issue?.message ?? 'somethingWentWrong'));
      return;
    }
    setSaving(true);
    try {
      const payload = {
        ...parsed.data,
        jsonPatch: parsed.data.subFormat === 'json' ? parsed.data.jsonPatch.trim() : '',
      };
      const msg = squad ? await update(squad.id, payload) : await create(payload);
      if (msg?.success) onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {contextHolder}
      <Modal
        open={open}
        title={squad ? t('pages.squads.edit') : t('pages.squads.add')}
        width={760}
        destroyOnHidden
        onCancel={onClose}
        className="squad-form-modal"
        footer={[
          <Button key="cancel" onClick={onClose}>
            {t('cancel')}
          </Button>,
          <Button key="save" type="primary" loading={saving} onClick={submit}>
            {t('save')}
          </Button>,
        ]}
      >
        <FormProvider {...methods}>
          <Form layout="vertical" component="div">
            <FormField name="name" control={control} label={t('pages.squads.name')} required>
              <Input placeholder={t('pages.squads.namePlaceholder')} maxLength={64} />
            </FormField>

            <Form.Item
              label={t('pages.squads.format')}
              extra={t(`pages.squads.formatHelp.${subFormat}`)}
            >
              <Segmented<SquadFormat>
                block
                value={subFormat}
                onChange={(next) => setValue('subFormat', next)}
                options={[
                  { value: 'links', label: t('pages.squads.formatLinks') },
                  { value: 'json', label: t('pages.squads.formatJson') },
                ]}
              />
            </Form.Item>
            {subFormat === 'links' && (hasBalancers || hasRoutes) && (
              <Alert
                type="warning"
                showIcon
                className="squad-format-alert"
                title={t(hasRoutes ? 'bog.routing.jsonRequired' : 'pages.squads.balancersNeedJson')}
                action={
                  <Button
                    size="small"
                    danger
                    onClick={() =>
                      setValue(
                        'items',
                        getValues('items').filter(
                          (item) => item.type !== 'balancer' && item.type !== 'route',
                        ),
                      )
                    }
                  >
                    {t(hasRoutes ? 'delete' : 'pages.squads.dropBalancers')}
                  </Button>
                }
              />
            )}

            <div className="squad-lineup-head">
              <span className="squad-lineup-title">{t('pages.squads.lineup')}</span>
              <span className="squad-lineup-help">{t('pages.squads.lineupHelp')}</span>
            </div>

            <div ref={listRef} className="squad-lineup">
              {fields.length === 0 && (
                <div className="squad-lineup-empty">{t('pages.squads.lineupEmpty')}</div>
              )}
              {fields.map((field, index) => {
                const item = items[index];
                if (!item) return null;
                const dragClass =
                  drag?.from === index
                    ? ' is-dragging'
                    : drag?.to === index && drag.from !== index
                      ? index > drag.from
                        ? ' drop-after'
                        : ' drop-before'
                      : '';
                const handle = (
                  <HolderOutlined
                    className="squad-row-handle"
                    aria-label={t('pages.squads.dragHandle')}
                    onPointerDown={(event) => onPointerDown(index, event)}
                  />
                );
                const removeButton = (
                  <Button
                    type="text"
                    size="small"
                    danger
                    icon={<DeleteOutlined aria-hidden />}
                    aria-label={t('delete')}
                    onClick={() => removeItem(index)}
                  />
                );
                if (item.type === 'inbound') {
                  const option = optionById.get(item.inboundId);
                  return (
                    <div
                      key={field.id}
                      data-row-key={index}
                      className={`squad-row is-key${dragClass}`}
                    >
                      {handle}
                      <span className="squad-row-pos bog-num">{index + 1}</span>
                      <KeyOutlined className="squad-row-icon" aria-hidden />
                      <div className="squad-row-main">
                        <span className="squad-row-title">
                          {inboundTitle(option, item.inboundId)}
                        </span>
                        <span className="squad-row-meta">
                          {option ? inboundMeta(option) : t('pages.squads.missingInbound')}
                        </span>
                      </div>
                      {removeButton}
                    </div>
                  );
                }
                if (item.type === 'route')
                  return (
                    <div
                      key={field.id}
                      data-row-key={index}
                      className={`squad-row is-key${dragClass}`}
                    >
                      {handle}
                      <div className="squad-row-main">
                        <FormField
                          name={`items.${index}.domains`}
                          control={control}
                          label={t('bog.routing.domains')}
                        >
                          <Select
                            mode="tags"
                            tagRender={selectTagRender}
                            tokenSeparators={[',', '\n']}
                          />
                        </FormField>
                        <Form.Item label={t('bog.routing.target')}>
                          <Select
                            aria-label={t('bog.routing.target')}
                            value={item.target === 'key' ? `key:${item.inboundId}` : item.target}
                            options={[
                              { value: 'direct', label: 'Direct' },
                              { value: 'block', label: 'Block' },
                              ...memberOptions.map((option) => ({
                                value: `key:${option.value}`,
                                label: option.label,
                              })),
                            ]}
                            onChange={(value) => {
                              setValue(
                                `items.${index}.target`,
                                value.startsWith('key:') ? 'key' : (value as 'direct' | 'block'),
                              );
                              setValue(
                                `items.${index}.inboundId`,
                                value.startsWith('key:') ? Number(value.slice(4)) : 0,
                              );
                            }}
                          />
                        </Form.Item>
                      </div>
                      {removeButton}
                    </div>
                  );
                if (item.type === 'external')
                  return (
                    <div
                      key={field.id}
                      data-row-key={index}
                      className={`squad-row is-key${dragClass}`}
                    >
                      {handle}
                      <span className="squad-row-pos bog-num">{index + 1}</span>
                      <div className="squad-row-main">
                        <FormField
                          name={`items.${index}.remark`}
                          control={control}
                          label={t('pages.inbounds.remark')}
                        >
                          <Input />
                        </FormField>
                        <div className="squad-row-outbound">
                          {t('pages.squads.outbound')}: <code>{item.outboundTag}</code>{' '}
                          {outboundByTag.get(item.outboundTag)?.protocol ?? (
                            <Text type="danger">{t('pages.squads.outboundMissing')}</Text>
                          )}
                        </div>
                        {subFormat === 'links' &&
                          outboundByTag.has(item.outboundTag) &&
                          !SHARE_LINK_PROTOCOLS.has(
                            outboundByTag.get(item.outboundTag)?.protocol ?? '',
                          ) && <Text type="warning">{t('pages.squads.outboundNeedsJson')}</Text>}
                      </div>
                      {removeButton}
                    </div>
                  );
                return (
                  <div
                    key={field.id}
                    data-row-key={index}
                    className={`squad-row is-balancer${dragClass}`}
                  >
                    {handle}
                    <span className="squad-row-pos bog-num">{index + 1}</span>
                    <ApartmentOutlined className="squad-row-icon" aria-hidden />
                    <div className="squad-row-main">
                      <div className="squad-balancer-grid">
                        <FormField
                          name={`items.${index}.remark`}
                          control={control}
                          label={t('pages.squads.balancerName')}
                        >
                          <Input maxLength={256} />
                        </FormField>
                        <FormField
                          name={`items.${index}.strategy`}
                          control={control}
                          label={t('pages.squads.strategy')}
                        >
                          <ChoiceSelect
                            options={STRATEGIES.map((s) => ({
                              value: s.value,
                              label: t(s.labelKey),
                            }))}
                          />
                        </FormField>
                      </div>
                      <FormField
                        name={`items.${index}.inboundIds`}
                        control={control}
                        label={t('pages.squads.balancerKeys')}
                      >
                        <Select
                          mode="multiple"
                          tagRender={selectTagRender}
                          options={memberOptions}
                        />
                      </FormField>
                      {item.strategy === 'leastLoad' && item.inboundIds.length > 0 && (
                        <Controller
                          control={control}
                          name={`items.${index}.costs`}
                          render={({ field: costsField }) => (
                            <Form.Item
                              label={t('pages.squads.costs')}
                              extra={t('pages.squads.costsHelp')}
                            >
                              <div className="squad-costs">
                                {item.inboundIds.map((id) => (
                                  <label key={id} className="squad-cost">
                                    <span>{inboundTitle(optionById.get(id), id)}</span>
                                    <InputNumber
                                      min={0.01}
                                      step={0.5}
                                      placeholder="1"
                                      value={costsField.value?.[String(id)] ?? null}
                                      onChange={(value) => {
                                        const next = { ...(costsField.value ?? {}) };
                                        if (typeof value === 'number' && value > 0) {
                                          next[String(id)] = value;
                                        } else {
                                          delete next[String(id)];
                                        }
                                        costsField.onChange(
                                          Object.keys(next).length > 0 ? next : undefined,
                                        );
                                      }}
                                    />
                                  </label>
                                ))}
                              </div>
                            </Form.Item>
                          )}
                        />
                      )}
                    </div>
                    {removeButton}
                  </div>
                );
              })}
            </div>

            <div className="squad-add-bar">
              <Select<number>
                className="squad-add-key"
                aria-label={t('pages.squads.addKey')}
                value={null}
                placeholder={
                  <span>
                    <PlusOutlined aria-hidden /> {t('pages.squads.addKey')}
                  </span>
                }
                options={addableKeys}
                showSearch={{
                  filterOption: (input, option) =>
                    String(option?.label ?? '')
                      .toLowerCase()
                      .includes(input.toLowerCase()),
                }}
                onChange={(id) => append({ type: 'inbound', inboundId: id })}
                notFoundContent={t('pages.squads.noMoreKeys')}
              />
              {subFormat === 'json' && (
                <Button
                  icon={<ApartmentOutlined aria-hidden />}
                  disabled={keyIds.length === 0}
                  onClick={addBalancer}
                >
                  {t('pages.squads.addBalancer')}
                </Button>
              )}
              <Select<string>
                aria-label={t('pages.squads.addOutbound')}
                placeholder={t('pages.squads.addOutbound')}
                value={null}
                style={{ minWidth: 220 }}
                options={handoutOutbounds
                  .filter(
                    (ob) =>
                      !items.some(
                        (item) => item.type === 'external' && item.outboundTag === ob.tag,
                      ),
                  )
                  .map((ob) => ({
                    value: ob.tag,
                    label: `${ob.tag} — ${ob.protocol}`,
                    disabled: subFormat === 'links' && !SHARE_LINK_PROTOCOLS.has(ob.protocol),
                  }))}
                onChange={addOutbound}
                notFoundContent={t('pages.squads.noOutbounds')}
              />
              {subFormat === 'json' && (
                <Button
                  onClick={() =>
                    append({ type: 'route', domains: [], target: 'direct', inboundId: 0 })
                  }
                >
                  {t('bog.routing.add')}
                </Button>
              )}
            </div>
            {subFormat === 'json' && (
              <Form.Item
                label={t('pages.squads.jsonPatch')}
                extra={t('pages.squads.jsonPatchHelp', { ex: JSON_PATCH_EXAMPLE })}
                className="squad-json-patch"
              >
                <Controller
                  control={control}
                  name="jsonPatch"
                  render={({ field }) => (
                    <JsonEditor
                      value={field.value ?? ''}
                      onChange={field.onChange}
                      minHeight="140px"
                      maxHeight="360px"
                    />
                  )}
                />
              </Form.Item>
            )}
          </Form>
        </FormProvider>
      </Modal>
    </>
  );
}
