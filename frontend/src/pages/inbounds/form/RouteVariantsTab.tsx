import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Col, Empty, Input, Row, Select, Space, Typography } from 'antd';
import { DeleteOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useController, useFormContext, useWatch } from 'react-hook-form';

import { useNodesQuery } from '@/api/queries/useNodesQuery';
import { useOutboundTagGroups } from '@/api/queries/useOutboundTags';
import type { DBInbound } from '@/models/dbinbound';
import type { InboundFormValues } from '@/schemas/forms/inbound-form';
import {
  ROUTE_TARGET_KINDS,
  ROUTE_VARIANT_NAME_MAX,
  formatRoute,
  parseRouteVariants,
  randomRoute,
  serializeRouteVariants,
  splitRouteTarget,
  type RouteTargetKind,
  type RouteVariant,
} from '@/schemas/route-variant';

// Same rule as the server's checkRouteVariantTarget: these have no Xray routing of their own.
const NON_XRAY_PROTOCOLS = new Set(['mtproto', 'tuic', 'amneziawg']);
// Same rule as the server's bridgeProtocols: the protocols another box can dial as a client.
const BRIDGE_PROTOCOLS = new Set(['vless', 'vmess', 'trojan', 'shadowsocks']);
const KIND_LABEL_KEYS: Record<RouteTargetKind, string> = {
  inbound: 'bog.routeVariants.kindInbound',
  bridge: 'bog.routeVariants.kindBridge',
  outbound: 'bog.routeVariants.kindOutbound',
  balancer: 'bog.routeVariants.kindBalancer',
};

interface RouteVariantsTabProps {
  dbInbounds: DBInbound[];
  selfId: number | null;
}

const HEX_ROUTE = /^[0-9a-f]{0,4}$/i;

export default function RouteVariantsTab({ dbInbounds, selfId }: RouteVariantsTabProps) {
  const { t } = useTranslation();
  const { control } = useFormContext<InboundFormValues>();
  const { field } = useController({ control, name: 'routeVariants' });
  const nodeId = (useWatch({ control, name: 'nodeId' }) ?? null) as number | null;
  const selfTag = (useWatch({ control, name: 'tag' }) ?? '') as string;
  const { data: groups } = useOutboundTagGroups();
  const { nodes } = useNodesQuery();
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

  // The server's name and address tell the admin where a bridged variant will exit.
  const serverLabel = (id: number | null) => {
    if (id == null) return t('bog.routeVariants.bridgePanel');
    const node = nodes.find((n) => n.id === id);
    const name = node?.name || t('bog.routeVariants.bridgeNode', { id });
    return node?.address ? `${name} · ${node.address}` : name;
  };

  const bridgeOptions = dbInbounds
    .filter(
      (ib) =>
        ib.id !== selfId &&
        (ib.nodeId ?? null) !== nodeId &&
        ib.enable &&
        BRIDGE_PROTOCOLS.has(ib.protocol),
    )
    .map((ib) => ({
      value: String(ib.id),
      label: `${ib.remark || ib.tag} (${ib.tag}) · ${serverLabel(ib.nodeId ?? null)}`,
    }));

  const tagOptions = (kind: RouteTargetKind, current: string) => {
    const tags =
      kind === 'inbound'
        ? inboundOptions
        : kind === 'bridge'
          ? bridgeOptions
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
            onClick={() =>
              commit([
                ...variants,
                { route: randomRoute(variants.map((v) => v.route)), name: '', target: 'inbound:' },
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
            const freeText = (kind === 'outbound' || kind === 'balancer') && onNode;
            const group = formatRoute(variant.route);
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
                    <Space.Compact block>
                      <Input
                        aria-label={t('bog.routeVariants.route')}
                        prefix={t('bog.routeVariants.route')}
                        maxLength={4}
                        spellCheck={false}
                        value={variant.route ? variant.route.toString(16) : ''}
                        onChange={(e) => {
                          const text = e.target.value.trim();
                          if (HEX_ROUTE.test(text))
                            patch(idx, { route: parseInt(text || '0', 16) });
                        }}
                      />
                      <Button
                        aria-label={t('bog.routeVariants.reroll')}
                        icon={<ReloadOutlined aria-hidden />}
                        onClick={() =>
                          patch(idx, { route: randomRoute(variants.map((v) => v.route)) })
                        }
                      />
                    </Space.Compact>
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
                {kind === 'inbound' && (
                  <Typography.Paragraph
                    type="secondary"
                    style={{ fontSize: 12, margin: '6px 0 0' }}
                  >
                    {t('bog.routeVariants.inboundNote')}
                  </Typography.Paragraph>
                )}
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
