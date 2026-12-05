import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  InputNumber,
  Row,
  Select,
  Space,
  Typography,
} from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useController, useFormContext, useWatch } from 'react-hook-form';

import { useOutboundTagGroups } from '@/api/queries/useOutboundTags';
import type { DBInbound } from '@/models/dbinbound';
import type { InboundFormValues } from '@/schemas/forms/inbound-form';
import {
  ROUTE_TARGET_KINDS,
  ROUTE_VARIANT_MAX,
  ROUTE_VARIANT_NAME_MAX,
  parseRouteVariants,
  serializeRouteVariants,
  splitRouteTarget,
  type RouteTargetKind,
  type RouteVariant,
} from '@/schemas/route-variant';

// Same rule as the server's checkRouteVariantTarget: these have no Xray routing of their own.
const NON_XRAY_PROTOCOLS = new Set(['mtproto', 'tuic', 'amneziawg']);
const KIND_LABEL_KEYS: Record<RouteTargetKind, string> = {
  inbound: 'bog.routeVariants.kindInbound',
  outbound: 'bog.routeVariants.kindOutbound',
  balancer: 'bog.routeVariants.kindBalancer',
};

interface RouteVariantsTabProps {
  dbInbounds: DBInbound[];
  selfId: number | null;
}

function nextFreeRoute(list: RouteVariant[]): number {
  const used = new Set(list.map((v) => v.route));
  for (let route = 1; route <= ROUTE_VARIANT_MAX; route++) if (!used.has(route)) return route;
  return 0;
}

export default function RouteVariantsTab({ dbInbounds, selfId }: RouteVariantsTabProps) {
  const { t } = useTranslation();
  const { control } = useFormContext<InboundFormValues>();
  const { field } = useController({ control, name: 'routeVariants' });
  const nodeId = (useWatch({ control, name: 'nodeId' }) ?? null) as number | null;
  const selfTag = (useWatch({ control, name: 'tag' }) ?? '') as string;
  const { data: groups } = useOutboundTagGroups();
  const variants = parseRouteVariants(field.value);
  const onNode = nodeId != null;

  const commit = (next: RouteVariant[]) => field.onChange(serializeRouteVariants(next));
  const patch = (idx: number, change: Partial<RouteVariant>) =>
    commit(variants.map((v, i) => (i === idx ? { ...v, ...change } : v)));

  const inboundOptions = dbInbounds
    .filter(
      (ib) =>
        ib.id !== selfId &&
        ib.tag !== selfTag &&
        (ib.nodeId ?? null) === nodeId &&
        ib.enable &&
        !NON_XRAY_PROTOCOLS.has(ib.protocol),
    )
    .map((ib) => ({ value: ib.tag, label: ib.remark ? `${ib.remark} (${ib.tag})` : ib.tag }));

  const tagOptions = (kind: RouteTargetKind, current: string) => {
    const tags =
      kind === 'inbound'
        ? inboundOptions
        : ((kind === 'outbound' ? groups?.outbounds : groups?.balancers)?.map((tag) => ({
            value: tag,
            label: tag,
          })) ?? []);
    return current && !tags.some((o) => o.value === current)
      ? [...tags, { value: current, label: current }]
      : tags;
  };

  return (
    <Space orientation="vertical" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        title={t('bog.routeVariants.tab')}
        description={t('bog.routeVariants.help')}
      />
      <Card
        size="small"
        extra={
          <Button
            type="primary"
            ghost
            size="small"
            icon={<PlusOutlined aria-hidden />}
            disabled={nextFreeRoute(variants) === 0}
            onClick={() =>
              commit([
                ...variants,
                { route: nextFreeRoute(variants), name: '', target: 'inbound:' },
              ])
            }
          >
            {t('bog.routeVariants.add')}
          </Button>
        }
      >
        {variants.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            styles={{ image: { height: 36 } }}
            description={t('bog.routeVariants.empty')}
            style={{ margin: '4px 0 12px' }}
          />
        ) : (
          variants.map((variant, idx) => {
            const { kind, tag } = splitRouteTarget(variant.target);
            const freeText = kind !== 'inbound' && onNode;
            const group = variant.route.toString(16).padStart(4, '0');
            return (
              <Card
                key={idx}
                type="inner"
                size="small"
                style={{ marginBottom: 8 }}
                styles={{ body: { padding: 12 } }}
              >
                <Row gutter={[8, 8]}>
                  <Col xs={24} sm={8}>
                    <InputNumber
                      aria-label={t('bog.routeVariants.route')}
                      prefix={t('bog.routeVariants.route')}
                      min={1}
                      max={ROUTE_VARIANT_MAX}
                      precision={0}
                      value={variant.route}
                      onChange={(v) => patch(idx, { route: typeof v === 'number' ? v : 0 })}
                      style={{ width: '100%' }}
                    />
                  </Col>
                  <Col xs={24} sm={16}>
                    <Space.Compact block>
                      <Input
                        aria-label={t('bog.routeVariants.name')}
                        prefix={t('bog.routeVariants.name')}
                        maxLength={ROUTE_VARIANT_NAME_MAX}
                        value={variant.name}
                        onChange={(e) => patch(idx, { name: e.target.value })}
                      />
                      <Button
                        aria-label={t('delete')}
                        danger
                        icon={<DeleteOutlined aria-hidden />}
                        onClick={() => commit(variants.filter((_, i) => i !== idx))}
                      />
                    </Space.Compact>
                  </Col>
                  <Col xs={24} sm={8}>
                    <Select<RouteTargetKind>
                      aria-label={t('bog.routeVariants.target')}
                      value={kind}
                      style={{ width: '100%' }}
                      onChange={(next) => patch(idx, { target: `${next}:` })}
                      options={ROUTE_TARGET_KINDS.map((k) => ({
                        value: k,
                        label: t(KIND_LABEL_KEYS[k]),
                      }))}
                    />
                  </Col>
                  <Col xs={24} sm={16}>
                    {freeText ? (
                      <Input
                        aria-label={t('bog.routeVariants.target')}
                        placeholder={t('bog.routeVariants.nodeTag')}
                        value={tag}
                        onChange={(e) => patch(idx, { target: `${kind}:${e.target.value.trim()}` })}
                      />
                    ) : (
                      <Select
                        aria-label={t('bog.routeVariants.target')}
                        showSearch
                        value={tag || undefined}
                        placeholder={t('bog.routeVariants.target')}
                        options={tagOptions(kind, tag)}
                        style={{ width: '100%' }}
                        onChange={(next: string) => patch(idx, { target: `${kind}:${next}` })}
                      />
                    )}
                  </Col>
                </Row>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('bog.routeVariants.group', { group })}
                </Typography.Text>
              </Card>
            );
          })
        )}
      </Card>
    </Space>
  );
}
