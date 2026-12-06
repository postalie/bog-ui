import { useState } from 'react';
import {
  Alert,
  Button,
  Collapse,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import { FormProvider, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { FormField, rhfZodValidate } from '@/components/form/rhf';
import { PinningRequestSchema, PinningStateSchema } from '@/generated/zod';
import type { PinningRequest, PinningState } from '@/generated/types';
import { runDeploymentJob } from '@/api/deployment';
import { HttpUtil } from '@/utils';
import type { WireInboundPayload } from '@/lib/xray/inbound-form-adapter';

interface DraftStream {
  tlsSettings?: { serverName?: string };
  sockopt?: { acceptProxyProtocol?: boolean };
  externalProxy?: { dest?: string; port?: number }[];
}

export default function TlsPinningWizard({
  inboundId,
  dirty,
  saving,
  onApplied,
  getDraft,
  defaultAddress,
}: {
  inboundId: number | null;
  dirty: boolean;
  saving: boolean;
  onApplied: (state: PinningState) => Promise<void>;
  getDraft?: () => WireInboundPayload;
  defaultAddress?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [state, setState] = useState<PinningState | null>(null);
  const [error, setError] = useState('');
  const [applied, setApplied] = useState(false);
  const [phase, setPhase] = useState('');
  const [expiring, setExpiring] = useState(false);
  const [draftPayload, setDraftPayload] = useState<WireInboundPayload | null>(null);
  const methods = useForm<PinningRequest>();
  const path = `/panel/api/inbounds/${inboundId}/tls-pinning`;
  const blocked = !!inboundId && dirty;

  async function inspect() {
    setOpen(true);
    setState(null);
    setError('');
    setApplied(false);
    setPhase('');
    setExpiring(false);
    setDraftPayload(null);
    if (blocked || (!inboundId && !getDraft)) return;
    setLoading(true);
    try {
      let value: PinningState;
      if (!inboundId && getDraft) {
        const draft = getDraft();
        const stream = JSON.parse(draft.streamSettings) as DraftStream;
        const external = stream.externalProxy?.[0];
        const nginx =
          draft.listen === '127.0.0.1' &&
          stream.sockopt?.acceptProxyProtocol &&
          external?.port === 443;
        value = {
          inboundId: 0,
          nodeId: draft.nodeId ?? 0,
          tag: draft.tag,
          revision: '',
          mode: nginx ? 'nginx' : 'direct',
          address:
            external?.dest ||
            (draft.shareAddrStrategy === 'custom' ? draft.shareAddr : '') ||
            defaultAddress ||
            window.location.hostname,
          port: external?.port ?? draft.port,
          sni: stream.tlsSettings?.serverName ?? '',
          name: 'vpn.internal',
          days: 365,
          conflicts: [],
          status: 'unconfigured',
        };
        setDraftPayload(draft);
      } else {
        const response = await HttpUtil.get(path, undefined, { silent: true });
        if (!response.success) throw new Error(response.msg || t('somethingWentWrong'));
        value = PinningStateSchema.parse(response.obj);
      }
      setState(value);
      setExpiring(!!value.certificate && value.certificate.notAfter <= Date.now() + 30 * 86400000);
      methods.reset({
        revision: value.revision,
        mode: value.mode,
        address: value.address,
        port: value.port,
        sni: value.sni,
        name: value.name,
        days: value.days,
        renew: false,
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }

  async function apply(renew: boolean) {
    if (busy || !state || blocked) return;
    const valid = await methods.trigger();
    if (!valid) return;
    setBusy(true);
    setError('');
    try {
      const request = { ...methods.getValues(), renew };
      const job = await runDeploymentJob(
        draftPayload ? '/panel/api/inbounds/tls-pinning' : path,
        draftPayload ? { inbound: draftPayload, request } : request,
        (job) => {
          if (job.phase) setPhase(job.phase);
        },
      );
      let value: PinningState;
      if (job.tlsPinning) {
        value = PinningStateSchema.parse(job.tlsPinning);
      } else {
        if (!inboundId) throw new Error(t('somethingWentWrong'));
        const response = await HttpUtil.get(path, undefined, { silent: true });
        if (!response.success) throw new Error(response.msg || t('somethingWentWrong'));
        value = PinningStateSchema.parse(response.obj);
      }
      setState(value);
      methods.setValue('revision', value.revision);
      setApplied(true);
      setExpiring(!!value.certificate && value.certificate.notAfter <= Date.now() + 30 * 86400000);
      await onApplied(value);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Form.Item label=" ">
        <Button
          icon={<SafetyCertificateOutlined aria-hidden />}
          onClick={() => void inspect()}
          disabled={saving}
        >
          {t('bog.tlsPinning.title')}
        </Button>
      </Form.Item>
      <Modal
        open={open}
        title={t('bog.tlsPinning.title')}
        onCancel={() => !busy && setOpen(false)}
        closable={!busy}
        maskClosable={!busy}
        keyboard={!busy}
        width={600}
        footer={
          <Space wrap>
            <Button onClick={() => setOpen(false)} disabled={busy}>
              {t('close')}
            </Button>
            {state && !applied && !blocked && (
              <>
                {state.certificate && (
                  <Button danger loading={busy} onClick={() => void apply(true)}>
                    {t('bog.tlsPinning.renew')}
                  </Button>
                )}
                <Button
                  type="primary"
                  loading={busy}
                  disabled={loading}
                  onClick={() => void apply(false)}
                >
                  {t(draftPayload ? 'bog.tlsPinning.createApply' : 'bog.tlsPinning.apply')}
                </Button>
              </>
            )}
          </Space>
        }
      >
        <Space orientation="vertical" style={{ width: '100%' }} size="middle">
          <Alert type="info" showIcon title={t('bog.tlsPinning.about')} />
          <Button
            href={`${window.X_UI_BASE_PATH || '/'}panel/hosts/`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('bog.tlsPinning.hosts')}
          </Button>
          {!inboundId && getDraft && (
            <Alert type="warning" showIcon title={t('bog.tlsPinning.createNotice')} />
          )}
          {((!inboundId && !getDraft) || blocked) && (
            <Alert
              type="warning"
              showIcon
              title={t(!inboundId ? 'bog.tlsPinning.saveFirst' : 'bog.tlsPinning.dirty')}
            />
          )}
          {loading && <Spin />}
          {phase && (
            <Tag
              color={
                phase === 'verified'
                  ? 'success'
                  : phase === 'intervention_required'
                    ? 'error'
                    : 'warning'
              }
            >
              {t(`bog.tlsPinning.phases.${phase}`, { defaultValue: phase })}
            </Tag>
          )}
          {error && <Alert type="error" showIcon title={error} />}
          {state && (
            <>
              <Typography.Text>
                {t('bog.tlsPinning.target', {
                  inbound: state.tag,
                  node: state.nodeId || t('bog.tlsPinning.local'),
                })}
              </Typography.Text>
              {state.conflicts.length > 0 && (
                <Alert type="warning" showIcon title={state.conflicts.join('; ')} />
              )}
              {expiring && <Alert type="warning" showIcon title={t('bog.tlsPinning.expiring')} />}
              {state.certificate && !applied && (
                <>
                  <Alert type="warning" showIcon title={t('bog.tlsPinning.refresh')} />
                  {['prepared', 'applied_on_node'].includes(state.status) && (
                    <Alert type="warning" showIcon title={t('bog.tlsPinning.requiresUser')} />
                  )}
                  <Descriptions
                    column={1}
                    size="small"
                    items={[
                      {
                        key: 'id',
                        label: t('bog.tlsPinning.certificateId'),
                        children: state.certificate.id,
                      },
                      {
                        key: 'expiry',
                        label: t('bog.tlsPinning.expiry'),
                        children: new Date(state.certificate.notAfter).toLocaleString(),
                      },
                      {
                        key: 'hash',
                        label: 'SHA-256 (leaf DER)',
                        children: (
                          <Typography.Text copyable style={{ overflowWrap: 'anywhere' }}>
                            {state.certificate.sha256}
                          </Typography.Text>
                        ),
                      },
                    ]}
                  />
                </>
              )}
              {applied ? (
                <>
                  <Tag color={state.status === 'verified' ? 'success' : 'warning'}>
                    {t('bog.tlsPinning.status')}: {state.status}
                  </Tag>
                  <Alert type="warning" showIcon title={t('bog.tlsPinning.refresh')} />
                  {['prepared', 'applied_on_node'].includes(state.status) && (
                    <Alert type="warning" showIcon title={t('bog.tlsPinning.requiresUser')} />
                  )}
                  <Descriptions
                    column={1}
                    size="small"
                    items={[
                      {
                        key: 'id',
                        label: t('bog.tlsPinning.certificateId'),
                        children: state.certificate?.id,
                      },
                      {
                        key: 'address',
                        label: t('bog.tlsPinning.address'),
                        children: `${state.address}:${state.port}`,
                      },
                      { key: 'sni', label: t('bog.tlsPinning.sni'), children: state.sni },
                      {
                        key: 'hash',
                        label: 'SHA-256 (leaf DER)',
                        children: (
                          <Typography.Text copyable style={{ overflowWrap: 'anywhere' }}>
                            {state.certificate?.sha256}
                          </Typography.Text>
                        ),
                      },
                      {
                        key: 'expiry',
                        label: t('bog.tlsPinning.expiry'),
                        children:
                          state.certificate &&
                          new Date(state.certificate.notAfter).toLocaleString(),
                      },
                    ]}
                  />
                </>
              ) : (
                <FormProvider {...methods}>
                  <Form layout="vertical" component="div" disabled={busy}>
                    <FormField
                      name="mode"
                      control={methods.control}
                      label={t('bog.tlsPinning.mode')}
                    >
                      <Select
                        options={['direct', 'nginx', 'external'].map((value) => ({
                          value,
                          label: t(`bog.tlsPinning.${value}`),
                        }))}
                      />
                    </FormField>
                    <FormField
                      name="address"
                      control={methods.control}
                      label={t('bog.tlsPinning.address')}
                      rules={{
                        validate: rhfZodValidate(PinningRequestSchema.shape.address.min(1)),
                      }}
                    >
                      <Input placeholder="vpn.example.com" />
                    </FormField>
                    <FormField
                      name="port"
                      control={methods.control}
                      label={t('bog.tlsPinning.port')}
                      rules={{
                        validate: rhfZodValidate(PinningRequestSchema.shape.port.min(1).max(65535)),
                      }}
                    >
                      <InputNumber min={1} max={65535} style={{ width: '100%' }} />
                    </FormField>
                    <FormField
                      name="sni"
                      control={methods.control}
                      label={t('bog.tlsPinning.sni')}
                      rules={{ validate: rhfZodValidate(PinningRequestSchema.shape.sni.min(1)) }}
                    >
                      <Input placeholder="solutions.magnit.ru" />
                    </FormField>
                    <Collapse
                      items={[
                        {
                          key: 'advanced',
                          label: t('bog.tlsPinning.advanced'),
                          children: (
                            <>
                              <FormField
                                name="name"
                                control={methods.control}
                                label={t('bog.tlsPinning.name')}
                                rules={{
                                  validate: rhfZodValidate(PinningRequestSchema.shape.name.min(1)),
                                }}
                              >
                                <Input />
                              </FormField>
                              <FormField
                                name="days"
                                control={methods.control}
                                label={t('bog.tlsPinning.days')}
                                rules={{
                                  validate: rhfZodValidate(
                                    PinningRequestSchema.shape.days.min(1).max(3650),
                                  ),
                                }}
                              >
                                <InputNumber min={1} max={3650} />
                              </FormField>
                            </>
                          ),
                        },
                      ]}
                    />
                    <Typography.Paragraph type="secondary" style={{ marginTop: 16 }}>
                      {t('bog.tlsPinning.compatibility')}
                    </Typography.Paragraph>
                  </Form>
                </FormProvider>
              )}
            </>
          )}
        </Space>
      </Modal>
    </>
  );
}
