import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Controller, FormProvider, useFieldArray, useForm, useWatch } from 'react-hook-form';
import type { FieldPath } from 'react-hook-form';
import {
  Alert,
  Button,
  Drawer,
  Form,
  Input,
  InputNumber,
  Segmented,
  Select,
  Typography,
  message,
} from 'antd';
import {
  ApartmentOutlined,
  CodeOutlined,
  DeleteOutlined,
  EditOutlined,
  HolderOutlined,
  KeyOutlined,
  PlusOutlined,
} from '@ant-design/icons';

import { ChoiceSelect } from '@/components/form/ChoiceSelect';
import { FormField } from '@/components/form/rhf';
import { selectTagRender } from '@/components/form';
import { usePointerRowReorder } from '@/hooks/usePointerRowReorder';
import { useInboundOptions } from '@/api/queries/useInboundOptions';
import { SHARE_LINK_PROTOCOLS, useHandoutOutbounds } from '@/api/queries/useOutboundTags';
import { useSquadMutations } from '@/api/queries/useSquads';
import {
  EMPTY_SQUAD_SETTINGS,
  SquadFormSchema,
  type Squad,
  type SquadFormValues,
  type SquadFormat,
  type SquadItem,
  type SquadStrategy,
} from '@/schemas/squad';
import type { InboundOption } from '@/schemas/client';
import RouteRuleFocus from './RouteRuleFocus';
import { keyConfigChoice, keyConfigChoices, squadKeyLabeler } from './squadKeyConfig';
import {
  dropSquadSlot,
  lineupGroup,
  orderLineup,
  newSquadRef,
  squadSlotRef,
  squadSlots,
  withSquadRefs,
} from '@/lib/xray/squadSlots';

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

interface SquadFormDrawerProps {
  open: boolean;
  squad: Squad | null;
  onClose: () => void;
}

export default function SquadFormDrawer({ open, squad, onClose }: SquadFormDrawerProps) {
  const { t } = useTranslation();
  const [messageApi, contextHolder] = message.useMessage();
  const { data: inboundOptions = [] } = useInboundOptions();
  const { data: handoutOutbounds = [] } = useHandoutOutbounds();
  const outboundByTag = new Map(handoutOutbounds.map((ob) => [ob.tag, ob]));
  const { create, update } = useSquadMutations();
  const [saving, setSaving] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [pendingFocus, setPendingFocus] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const methods = useForm<SquadFormValues>({
    defaultValues: {
      name: '',
      subFormat: 'links',
      items: [],
      settings: EMPTY_SQUAD_SETTINGS,
    },
  });
  const { control, reset, getValues, setValue, setError } = methods;
  const { fields, append, insert, remove, move } = useFieldArray({
    control,
    name: 'items',
  });
  const items = useWatch({ control, name: 'items' }) ?? [];
  const subFormat = useWatch({ control, name: 'subFormat' }) ?? 'links';
  const hasBalancers = items.some((item) => item.type === 'balancer');
  const hasRoutes = items.some((item) => item.type === 'route');
  const focusedIndex = focused === null ? -1 : fields.findIndex((field) => field.id === focused);
  const focusedItem = focusedIndex >= 0 ? items[focusedIndex] : undefined;
  if (pendingFocus !== null && items[pendingFocus]?.type === 'route') {
    setPendingFocus(null);
    setFocused(fields[pendingFocus].id);
  }
  // Where a new item of this group goes: after the last one of its group or of the groups above.
  const groupEnd = (group: number) => items.filter((item) => lineupGroup(item) <= group).length;

  function close() {
    setFocused(null);
    onClose();
  }

  useEffect(() => {
    if (open) {
      reset({
        name: squad?.name ?? '',
        subFormat: squad?.subFormat ?? 'links',
        items: orderLineup(withSquadRefs(squad?.items ?? [])),
        settings: squad?.settings ?? EMPTY_SQUAD_SETTINGS,
      });
    }
  }, [open, squad, reset]);

  const optionById = useMemo(
    () => new Map(inboundOptions.map((option) => [option.id, option])),
    [inboundOptions],
  );
  const slots = squadSlots(
    items,
    squadKeyLabeler(t, items, (id) => optionById.get(id)),
  );
  const keyIds = items.flatMap((item) =>
    item.type === 'inbound' || item.type === 'external' ? [item.inboundId] : [],
  );
  // A key route uses a key's own config, so only keys with it can be its target.
  const memberIds = items.flatMap((item) =>
    (item.type === 'inbound' && item.route === 0) || item.type === 'external'
      ? [item.inboundId]
      : [],
  );
  const taken = new Set(
    items.flatMap((item) => (item.type === 'inbound' ? [`${item.inboundId}:${item.route}`] : [])),
  );
  const addableKeys = inboundOptions
    .filter((option) => SQUAD_KEY_PROTOCOLS.has(option.protocol ?? ''))
    .flatMap((option) =>
      keyConfigChoices(t, option, option.id)
        .filter((choice) => !taken.has(`${option.id}:${choice.route}`))
        .map((choice) => ({
          value: `${option.id}:${choice.route}`,
          label: `${inboundTitle(option, option.id)} — ${choice.label} — ${inboundMeta(option)}`,
        })),
    );
  // A balancer takes the squad's keys and any other inbound config, which then lives only in it.
  const keySlotRefs = slots.filter((slot) => slot.kind !== 'balancer').map((slot) => slot.ref);
  const otherConfigs = inboundOptions
    .filter((option) => SQUAD_KEY_PROTOCOLS.has(option.protocol ?? ''))
    .flatMap((option) =>
      keyConfigChoices(t, option, option.id).map((choice) => ({
        value: choice.route ? `key:${option.id}:${choice.route}` : `key:${option.id}`,
        label: choice.route ? choice.defaultName : `${choice.defaultName} · ${choice.label}`,
      })),
    )
    .filter((option) => !keySlotRefs.includes(option.value));
  const balancerMemberOptions = [
    {
      label: t('pages.squads.balancerSquadKeys'),
      options: slots
        .filter((slot) => slot.kind !== 'balancer')
        .map((slot) => ({ value: slot.ref, label: slot.label })),
    },
    { label: t('pages.squads.balancerOtherConfigs'), options: otherConfigs },
  ];
  const slotLabel = (ref: string) =>
    slots.find((slot) => slot.ref === ref)?.label ??
    otherConfigs.find((option) => option.value === ref)?.label ??
    ref;
  const memberOptions = memberIds.map((id) => ({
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
    onDrop: ({ from, to }) => {
      const source = getValues(`items.${from}`);
      const target = getValues(`items.${to}`);
      if (source && target && lineupGroup(source) === lineupGroup(target)) move(from, to);
    },
  });

  // A removed inbound key stays in its balancers, now only there; an external key leaves them.
  // Routes scoped to a config that is gone drop it, and a key route to its own config goes.
  function removeItem(index: number) {
    const removed = getValues(`items.${index}`);
    remove(index);
    const removedRef = removed ? squadSlotRef(removed) : null;
    if (!removedRef) return;
    let next = getValues('items');
    const droppedRefs = [removedRef];
    if (removed.type === 'inbound' || removed.type === 'external') {
      const ownConfig = removed.type === 'external' || removed.route === 0;
      const pruned: SquadItem[] = [];
      for (const item of next) {
        if (
          ownConfig &&
          item.type === 'route' &&
          item.target === 'key' &&
          item.inboundId === removed.inboundId
        )
          continue;
        if (item.type !== 'balancer') {
          pruned.push(item);
          continue;
        }
        const members: string[] =
          removed.type === 'external'
            ? item.members.filter((ref) => ref !== removedRef)
            : item.members;
        if (members.length === 0) {
          droppedRefs.push(`bal:${item.ref}`);
          continue;
        }
        const costs = item.costs ? { ...item.costs } : undefined;
        if (costs && !members.includes(removedRef)) delete costs[removedRef];
        pruned.push({ ...item, members, costs });
      }
      next = pruned;
    }
    setValue('items', droppedRefs.reduce(dropSquadSlot, next));
  }

  function routeTargetLabel(target: string, inboundId: number): string {
    if (target !== 'key') return target === 'block' ? 'Block' : 'Direct';
    return memberOptions.find((option) => option.value === inboundId)?.label ?? `#${inboundId}`;
  }

  // A new rule opens straight in the editor: an empty one has nothing to show in the list.
  function addRoute() {
    const at = groupEnd(1);
    insert(at, { type: 'route', domains: [], ips: [], target: 'direct', inboundId: 0, scope: [] });
    setPendingFocus(at);
  }

  function addBalancer() {
    insert(groupEnd(0), {
      type: 'balancer',
      ref: newSquadRef('b'),
      template: '',
      remark: t('pages.squads.balancerDefaultName'),
      strategy: 'leastPing',
      members: keySlotRefs,
      costs: undefined,
    });
  }

  function addOutbound(outboundTag: string) {
    append({
      type: 'external',
      inboundId: Math.min(0, ...keyIds) - 1,
      outboundTag,
      remark: '',
      template: '',
    });
  }

  async function submit() {
    const parsed = SquadFormSchema.safeParse(getValues());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      if (issue && issue.path.length > 0) {
        setError(issue.path.join('.') as FieldPath<SquadFormValues>, {
          message: issue.message,
        });
      }
      messageApi.error(t(issue?.message ?? 'somethingWentWrong'));
      return;
    }
    setSaving(true);
    try {
      // A links squad carries no client JSON template, main or named; the server would refuse it.
      const isJsonSquad = parsed.data.subFormat === 'json';
      const payload = {
        ...parsed.data,
        items: isJsonSquad
          ? parsed.data.items
          : parsed.data.items.map((item) =>
              item.type === 'route' ? item : { ...item, template: '' },
            ),
        settings: {
          ...parsed.data.settings,
          jsonTemplate: isJsonSquad ? parsed.data.settings.jsonTemplate : '',
          templates: isJsonSquad ? parsed.data.settings.templates : [],
        },
      };
      const msg = squad ? await update(squad.id, payload) : await create(payload);
      if (msg?.success) close();
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {contextHolder}
      <Drawer
        open={open}
        title={squad ? t('pages.squads.edit') : t('pages.squads.add')}
        placement="right"
        size="min(720px, 100vw)"
        destroyOnHidden
        onClose={close}
        rootClassName="bog-glass-drawer squad-drawer squad-form-drawer"
        footer={
          <div className="squad-drawer-footer">
            <Button onClick={close}>{t('cancel')}</Button>
            <Button type="primary" loading={saving} onClick={submit}>
              {t('save')}
            </Button>
          </div>
        }
      >
        <FormProvider {...methods}>
          {focusedIndex >= 0 && focusedItem?.type === 'route' ? (
            <RouteRuleFocus
              key={fields[focusedIndex].id}
              position={focusedIndex + 1}
              domains={focusedItem.domains}
              ips={focusedItem.ips}
              target={focusedItem.target}
              inboundId={focusedItem.inboundId}
              keyOptions={memberOptions}
              slots={slots}
              scope={focusedItem.scope}
              onScope={(scope) =>
                setValue(`items.${focusedIndex}.scope`, scope, { shouldDirty: true })
              }
              onDomains={(domains) =>
                setValue(`items.${focusedIndex}.domains`, domains, { shouldDirty: true })
              }
              onIps={(ips) => setValue(`items.${focusedIndex}.ips`, ips, { shouldDirty: true })}
              onTarget={(target, inboundId) => {
                setValue(`items.${focusedIndex}.target`, target, { shouldDirty: true });
                setValue(`items.${focusedIndex}.inboundId`, inboundId, { shouldDirty: true });
              }}
              onBack={() => {
                setFocused(null);
                // A route whose target changed moves to its group: direct and block before key routes.
                setValue('items', orderLineup(getValues('items')));
              }}
              onDelete={() => {
                setFocused(null);
                removeItem(focusedIndex);
              }}
            />
          ) : (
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
                  title={t(
                    hasRoutes ? 'bog.routing.jsonRequired' : 'pages.squads.balancersNeedJson',
                  )}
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
                    const choice = keyConfigChoice(t, option, item.inboundId, item.route);
                    return (
                      <div
                        key={field.id}
                        data-row-key={index}
                        className={`squad-row is-key is-config${dragClass}`}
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
                          {option && (
                            <div className="squad-key-config">
                              <Select<number>
                                size="small"
                                aria-label={t('pages.squads.config')}
                                value={item.route}
                                status={choice.missing ? 'error' : undefined}
                                options={[
                                  ...keyConfigChoices(t, option, item.inboundId).map((c) => ({
                                    value: c.route,
                                    label: c.label,
                                    disabled:
                                      c.route !== item.route &&
                                      taken.has(`${item.inboundId}:${c.route}`),
                                  })),
                                  ...(choice.missing
                                    ? [{ value: item.route, label: choice.label, disabled: true }]
                                    : []),
                                ]}
                                onChange={(route) =>
                                  setValue(`items.${index}.route`, route, { shouldDirty: true })
                                }
                              />
                              <FormField name={`items.${index}.remark`} control={control}>
                                <Input
                                  aria-label={t('pages.squads.configName')}
                                  size="small"
                                  maxLength={64}
                                  placeholder={choice.defaultName}
                                />
                              </FormField>
                            </div>
                          )}
                          {choice.missing && option && (
                            <Text type="danger" className="squad-row-meta">
                              {t('pages.squads.configMissing')}
                            </Text>
                          )}
                        </div>
                        {removeButton}
                      </div>
                    );
                  }
                  if (item.type === 'route') {
                    const matchers = [...item.domains, ...item.ips];
                    const shown = matchers.slice(0, 3).join(', ');
                    const more = matchers.length - 3;
                    return (
                      <div
                        key={field.id}
                        data-row-key={index}
                        className={`squad-row is-key is-route${dragClass}`}
                      >
                        {handle}
                        <CodeOutlined className="squad-row-icon" aria-hidden />
                        <button
                          type="button"
                          className="squad-row-main squad-route-open"
                          onClick={() => setFocused(field.id)}
                        >
                          <span className="squad-row-title">
                            {matchers.length > 0 ? (
                              <code>
                                {shown}
                                {more > 0 ? ` +${more}` : ''}
                              </code>
                            ) : (
                              t('bog.routing.empty')
                            )}
                          </span>
                          <span className="squad-row-meta">
                            {t('bog.routing.matchers', { count: matchers.length })} →{' '}
                            {routeTargetLabel(item.target, item.inboundId)} ·{' '}
                            {item.scope.length === 0
                              ? t('bog.routing.scopeAll')
                              : slots
                                  .filter((slot) => item.scope.includes(slot.ref))
                                  .map((slot) => slot.label)
                                  .join(', ')}
                          </span>
                        </button>
                        <Button
                          type="text"
                          size="small"
                          icon={<EditOutlined aria-hidden />}
                          aria-label={t('edit')}
                          onClick={() => setFocused(field.id)}
                        />
                        {removeButton}
                      </div>
                    );
                  }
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
                          name={`items.${index}.members`}
                          control={control}
                          label={t('pages.squads.balancerKeys')}
                        >
                          <Select
                            mode="multiple"
                            tagRender={selectTagRender}
                            options={balancerMemberOptions}
                          />
                        </FormField>
                        {item.strategy === 'leastLoad' && item.members.length > 0 && (
                          <Controller
                            control={control}
                            name={`items.${index}.costs`}
                            render={({ field: costsField }) => (
                              <Form.Item
                                label={t('pages.squads.costs')}
                                extra={t('pages.squads.costsHelp')}
                              >
                                <div className="squad-costs">
                                  {item.members.map((ref) => (
                                    <label key={ref} className="squad-cost">
                                      <span>{slotLabel(ref)}</span>
                                      <InputNumber
                                        min={0.01}
                                        step={0.5}
                                        placeholder="1"
                                        value={costsField.value?.[ref] ?? null}
                                        onChange={(value) => {
                                          const next = {
                                            ...(costsField.value ?? {}),
                                          };
                                          if (typeof value === 'number' && value > 0) {
                                            next[ref] = value;
                                          } else {
                                            delete next[ref];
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
                <Select<string>
                  className="squad-add-key"
                  aria-label={t('pages.squads.addKey')}
                  value={null}
                  placeholder={
                    <span>
                      <PlusOutlined aria-hidden /> {t('pages.squads.addKey')}
                    </span>
                  }
                  popupMatchSelectWidth={false}
                  options={addableKeys}
                  showSearch={{
                    filterOption: (input, option) =>
                      String(option?.label ?? '')
                        .toLowerCase()
                        .includes(input.toLowerCase()),
                  }}
                  onChange={(value) => {
                    const [id, route] = value.split(':').map(Number);
                    append({ type: 'inbound', inboundId: id, route, remark: '', template: '' });
                  }}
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
                  className="squad-add-outbound"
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
                {subFormat === 'json' && <Button onClick={addRoute}>{t('bog.routing.add')}</Button>}
              </div>
            </Form>
          )}
        </FormProvider>
      </Drawer>
    </>
  );
}
