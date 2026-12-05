import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Checkbox,
  Col,
  Collapse,
  Form,
  Input,
  Modal,
  Row,
  Segmented,
  Select,
  Switch,
  message,
} from 'antd';
import dayjs from 'dayjs';
import { CheckCircleFilled, SafetyCertificateOutlined } from '@ant-design/icons';
import { FormProvider, useForm, useWatch } from 'react-hook-form';
import { selectTagRender } from '@/components/form';
import type { NodeRecord } from '@/api/queries/useNodesQuery';
import type { RemoteInboundOption } from '@/api/queries/useNodeMutations';
import type { Msg } from '@/utils';
import {
  NodeEndpointInputSchema,
  NodeFormSchema,
  type NodeCertFingerprint,
  type NodeFormValues,
  type ProbeResult,
} from '@/schemas/node';
import { formatNodeEndpoint, isPrivateHost, parseNodeEndpoint } from '@/lib/nodes/endpoint';
import { FormField, rhfZodValidate } from '@/components/form/rhf';
import { useOutboundTagGroups } from '@/api/queries/useOutboundTags';
import './NodeFormModal.css';

type Mode = 'add' | 'edit';

const DAY_SECONDS = 86_400;
// A certificate this short-lived is renewed every few days, and each renewal breaks a pin.
const SHORT_LIVED_CERT_DAYS = 30;

interface NodeFormModalProps {
  open: boolean;
  mode: Mode;
  node: NodeRecord | null;
  testConnection: (payload: Partial<NodeRecord>) => Promise<Msg<ProbeResult>>;
  fetchFingerprint: (payload: Partial<NodeRecord>) => Promise<Msg<NodeCertFingerprint>>;
  fetchInbounds: (payload: Partial<NodeRecord>) => Promise<Msg<RemoteInboundOption[]>>;
  save: (payload: Partial<NodeRecord>) => Promise<Msg<unknown>>;
  onOpenChange: (open: boolean) => void;
}

type FormValues = NodeFormValues & { endpoint: string };

function defaultValues(): FormValues {
  return {
    endpoint: '',
    id: 0,
    name: '',
    remark: '',
    scheme: 'https',
    address: '',
    port: 2053,
    basePath: '/',
    apiToken: '',
    hasStoredToken: false,
    enable: true,
    allowPrivateAddress: false,
    tlsVerifyMode: 'verify',
    pinnedCertSha256: '',
    inboundSyncMode: 'all',
    inboundTags: [],
    outboundTag: '',
    autoUpdate: false,
    autoUpdateChannel: 'release',
    autoUpdateTime: '04:00',
    autoUpdateDays: [],
  };
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;

function parseDays(raw: string | undefined): number[] {
  return (raw ?? '')
    .split(',')
    .map((d) => d.trim())
    .filter((d) => /^[0-6]$/.test(d))
    .map(Number);
}

export default function NodeFormModal({
  open,
  mode,
  node,
  testConnection,
  fetchFingerprint,
  fetchInbounds,
  save,
  onOpenChange,
}: NodeFormModalProps) {
  const { t } = useTranslation();
  const methods = useForm<FormValues>({ defaultValues: defaultValues() });
  const [messageApi, messageContextHolder] = message.useMessage();

  const [submitting, setSubmitting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [fetchingPin, setFetchingPin] = useState(false);
  const [fetchingInbounds, setFetchingInbounds] = useState(false);
  const [inboundOptions, setInboundOptions] = useState<RemoteInboundOption[]>([]);
  const [testResult, setTestResult] = useState<ProbeResult | null>(null);
  const [fetchedCert, setFetchedCert] = useState<NodeCertFingerprint | null>(null);
  // The check that last passed, keyed by what it connected with; any change re-arms "Check".
  const [checkedKey, setCheckedKey] = useState('');
  const scheme = useWatch({ control: methods.control, name: 'scheme' }) ?? 'https';
  const endpoint = useWatch({ control: methods.control, name: 'endpoint' }) ?? '';
  const apiToken = useWatch({ control: methods.control, name: 'apiToken' }) ?? '';
  const tlsVerifyMode = useWatch({ control: methods.control, name: 'tlsVerifyMode' }) ?? 'verify';
  const inboundSyncMode = useWatch({ control: methods.control, name: 'inboundSyncMode' }) ?? 'all';
  const pinnedCertSha256 = useWatch({ control: methods.control, name: 'pinnedCertSha256' }) ?? '';
  const autoUpdate = useWatch({ control: methods.control, name: 'autoUpdate' }) ?? false;
  const { data: outboundGroups } = useOutboundTagGroups({ excludeBlackhole: true });

  // Outbounds and balancers share one picker (like the panel-outbound selector);
  // when balancers exist they get a labeled group so it's clear the selection
  // routes through a balancer. Empty falls back to the placeholder ("Direct
  // connection") rather than a synthetic option, so it can't read as a second
  // "direct" next to a real freedom outbound.
  const outboundOptions = useMemo<
    (
      | { label: string; value: string }
      | { label: string; options: { label: string; value: string }[] }
    )[]
  >(() => {
    const outOpts = (outboundGroups?.outbounds ?? []).map((tag) => ({ label: tag, value: tag }));
    if (!outboundGroups?.balancers.length) return outOpts;
    return [
      { label: t('pages.xray.Outbounds'), options: outOpts },
      {
        label: t('pages.xray.Balancers'),
        options: outboundGroups.balancers.map((tag) => ({ label: tag, value: tag })),
      },
    ];
  }, [outboundGroups, t]);

  // Reset during render, not in an effect, so the first frame is already clean.
  const [synced, setSynced] = useState<{ mode: string; node: NodeRecord | null } | null>(null);
  if (!open) {
    if (synced) setSynced(null);
  } else if (!synced || synced.mode !== mode || synced.node !== (node ?? null)) {
    setSynced({ mode, node: node ?? null });
    const base = defaultValues();
    const next: FormValues =
      mode === 'edit' && node
        ? {
            ...base,
            ...(node as unknown as Partial<NodeFormValues>),
            id: node.id,
            scheme: (node.scheme as 'http' | 'https') || base.scheme,
            inboundSyncMode: (node.inboundSyncMode as 'all' | 'selected') || base.inboundSyncMode,
            inboundTags: node.inboundTags ?? [],
            apiToken: '',
            hasStoredToken: node.hasApiToken ?? false,
            autoUpdate: node.autoUpdate ?? false,
            autoUpdateChannel: node.autoUpdateChannel ?? 'release',
            autoUpdateTime: node.autoUpdateTime || '04:00',
            autoUpdateDays: parseDays(node.autoUpdateDays),
            endpoint: formatNodeEndpoint({
              scheme: (node.scheme as 'http' | 'https') || 'https',
              address: node.address,
              port: node.port,
              basePath: node.basePath,
            }),
          }
        : base;
    if (next.scheme === 'http') next.tlsVerifyMode = 'skip';
    methods.reset(next);
    setInboundOptions((next.inboundTags || []).map((tag) => ({ tag })));
    setTestResult(null);
    setFetchedCert(null);
    setCheckedKey('');
  }

  // Only the certificate just fetched is described: a hand-typed pin may be another one.
  const pinnedCert =
    fetchedCert && fetchedCert.sha256 === pinnedCertSha256.trim() ? fetchedCert : null;
  // Before any fetch, the heartbeat's record of the stored pin's certificate gives its lifetime only.
  const heartbeatPinnedCert =
    !fetchedCert &&
    mode === 'edit' &&
    node?.tlsVerifyMode === 'pin' &&
    pinnedCertSha256.trim() === (node.pinnedCertSha256 ?? '').trim() &&
    (node.certNotBefore ?? 0) > 0 &&
    (node.certNotAfter ?? 0) > (node.certNotBefore ?? 0)
      ? { notBefore: node.certNotBefore ?? 0, notAfter: node.certNotAfter ?? 0 }
      : null;
  const pinLifetime = pinnedCert ?? heartbeatPinnedCert;
  const pinnedCertDays = pinLifetime
    ? Math.max(1, Math.floor((pinLifetime.notAfter - pinLifetime.notBefore) / DAY_SECONDS))
    : 0;
  const pinShortLived = pinLifetime !== null && pinnedCertDays <= SHORT_LIVED_CERT_DAYS;
  const pinBreaksOnRenewal = pinShortLived || Boolean(pinnedCert?.caIssued);

  function pinWarningDescription(): string {
    if (!pinnedCert) return t('pages.nodes.pinTrustUnknown');
    if (pinnedCert.validForAddress) return t('pages.nodes.pinUseVerify');
    if (pinnedCert.caIssued) {
      return t('pages.nodes.pinSetAddress', { names: pinnedCert.names.join(', ') || '-' });
    }
    return t('pages.nodes.pinNoVerify');
  }

  const title = useMemo(
    () => (mode === 'edit' ? t('pages.nodes.editNode') : t('pages.nodes.addNode')),
    [mode, t],
  );

  const editingWithToken = mode === 'edit' && Boolean(node?.hasApiToken);

  function buildPayload(values: NodeFormValues): Partial<NodeRecord> {
    const token = values.apiToken.trim();
    const payload: Partial<NodeRecord> = {
      id: values.id || 0,
      name: values.name.trim(),
      remark: values.remark?.trim() || '',
      scheme: values.scheme,
      address: values.address.trim(),
      port: values.port,
      basePath: values.basePath.trim() || '/',
      enable: values.enable,
      allowPrivateAddress: values.allowPrivateAddress,
      tlsVerifyMode: values.tlsVerifyMode,
      pinnedCertSha256: values.tlsVerifyMode === 'pin' ? values.pinnedCertSha256.trim() : '',
      inboundSyncMode: values.inboundSyncMode,
      inboundTags: values.inboundSyncMode === 'selected' ? values.inboundTags : [],
      outboundTag: values.outboundTag || '',
      autoUpdate: values.autoUpdate,
      autoUpdateChannel: values.autoUpdateChannel,
      autoUpdateTime: values.autoUpdateTime,
      autoUpdateDays: [...values.autoUpdateDays].sort((a, b) => a - b).join(','),
    };
    if (token) payload.apiToken = token;
    return payload;
  }

  function checkKey(values: FormValues): string {
    return JSON.stringify([
      values.endpoint.trim(),
      values.apiToken.trim(),
      values.tlsVerifyMode,
      values.pinnedCertSha256.trim(),
      values.allowPrivateAddress,
      values.outboundTag || '',
    ]);
  }

  // Spreads the address field over scheme/host/port/path; false when it does not parse.
  async function applyEndpoint(): Promise<boolean> {
    if (!(await methods.trigger('endpoint'))) return false;
    const parsed = parseNodeEndpoint(methods.getValues('endpoint'));
    if (!parsed) return false;
    methods.setValue('scheme', parsed.scheme);
    methods.setValue('address', parsed.address);
    methods.setValue('port', parsed.port);
    methods.setValue('basePath', parsed.basePath);
    if (!methods.getValues('name').trim()) methods.setValue('name', parsed.address);
    if (mode === 'add' && isPrivateHost(parsed.address))
      methods.setValue('allowPrivateAddress', true);
    if (parsed.scheme === 'http') methods.setValue('tlsVerifyMode', 'skip');
    return true;
  }

  // Check: pick the TLS mode from the node's certificate (verify when it is valid for the
  // address, otherwise pin it), then connect with the token.
  async function onCheck() {
    if (!(await applyEndpoint())) return;
    if (!(await methods.trigger('apiToken'))) return;
    setTesting(true);
    setTestResult(null);
    setCheckedKey('');
    try {
      const values = methods.getValues();
      const autoTls =
        values.scheme === 'https' &&
        (values.tlsVerifyMode === 'verify' || values.tlsVerifyMode === 'pin');
      if (autoTls) {
        const cert = await fetchFingerprint(buildPayload(values));
        if (!cert?.success || !cert.obj) {
          setTestResult({ status: 'offline', error: cert?.msg || t('pages.nodes.pinFetchFailed') });
          return;
        }
        setFetchedCert(cert.obj);
        if (cert.obj.validForAddress) {
          methods.setValue('tlsVerifyMode', 'verify');
          methods.setValue('pinnedCertSha256', '');
        } else {
          methods.setValue('tlsVerifyMode', 'pin');
          methods.setValue('pinnedCertSha256', cert.obj.sha256);
        }
      }
      const checked = methods.getValues();
      const msg = await testConnection(buildPayload(checked));
      if (msg?.success && msg.obj) {
        setTestResult(msg.obj);
        if (msg.obj.status === 'online') setCheckedKey(checkKey(checked));
      } else {
        setTestResult({ status: 'offline', error: msg?.msg || 'unknown error' });
      }
    } finally {
      setTesting(false);
    }
  }

  async function onFetchPin() {
    if (!(await applyEndpoint())) return;
    setFetchingPin(true);
    try {
      const payload = buildPayload(methods.getValues());
      const msg = await fetchFingerprint(payload);
      if (msg?.success && msg.obj) {
        setFetchedCert(msg.obj);
        methods.setValue('pinnedCertSha256', msg.obj.sha256);
        messageApi.success(t('pages.nodes.pinFetched'));
      } else {
        messageApi.error(msg?.msg || t('pages.nodes.pinFetchFailed'));
      }
    } finally {
      setFetchingPin(false);
    }
  }

  async function onFetchInbounds() {
    if (!(await applyEndpoint())) return;
    if (!(await methods.trigger('apiToken'))) return;
    setFetchingInbounds(true);
    try {
      const msg = await fetchInbounds(buildPayload(methods.getValues()));
      if (msg?.success && Array.isArray(msg.obj)) {
        setInboundOptions(msg.obj);
        messageApi.success(t('pages.nodes.inboundsLoaded', { count: msg.obj.length }));
      } else {
        messageApi.error(msg?.msg || t('pages.nodes.inboundsLoadFailed'));
      }
    } finally {
      setFetchingInbounds(false);
    }
  }

  async function onFinish(formValues: FormValues) {
    if (!(await applyEndpoint())) return;
    const values = { ...formValues, ...methods.getValues() };
    const result = NodeFormSchema.safeParse(values);
    if (!result.success) {
      messageApi.error(t(result.error.issues[0]?.message ?? 'pages.nodes.toasts.fillRequired'));
      return;
    }
    setSubmitting(true);
    try {
      const payload = buildPayload(result.data);
      const test = await testConnection(payload);
      const probe = test?.success ? test.obj : null;
      if (!probe || probe.status !== 'online') {
        setTestResult(
          probe ?? { status: 'offline', error: test?.msg || t('pages.nodes.connectionFailed') },
        );
        return;
      }
      setTestResult(probe);
      const msg = await save(payload);
      if (msg?.success) {
        onOpenChange(false);
      }
    } finally {
      setSubmitting(false);
    }
  }

  function close() {
    if (!submitting) onOpenChange(false);
  }

  const currentKey = checkKey({
    ...methods.getValues(),
    endpoint,
    apiToken,
    tlsVerifyMode,
    pinnedCertSha256,
  });
  const checked = checkedKey !== '' && checkedKey === currentKey;
  const canCheck =
    endpoint.trim() !== '' &&
    (apiToken.trim() !== '' || editingWithToken || tlsVerifyMode === 'mtls');

  const advanced = (
    <>
      <Row gutter={16}>
        <Col xs={24} md={12}>
          <FormField
            label={t('pages.nodes.name')}
            name="name"
            rules={{ validate: rhfZodValidate(NodeFormSchema.shape.name) }}
          >
            <Input placeholder={t('pages.nodes.namePlaceholder')} />
          </FormField>
        </Col>
        <Col xs={24} md={12}>
          <FormField label={t('pages.nodes.remark')} name="remark">
            <Input />
          </FormField>
        </Col>
      </Row>

      <Row gutter={16}>
        <Col xs={12}>
          <FormField label={t('pages.nodes.enable')} name="enable" valueProp="checked">
            <Switch />
          </FormField>
        </Col>
        <Col xs={12}>
          <FormField
            label={t('pages.nodes.allowPrivateAddress')}
            name="allowPrivateAddress"
            valueProp="checked"
            tooltip={t('pages.nodes.allowPrivateAddressHint')}
          >
            <Switch />
          </FormField>
        </Col>
      </Row>

      <FormField
        label={t('pages.nodes.tlsVerifyMode')}
        name="tlsVerifyMode"
        tooltip={t('pages.nodes.tlsVerifyModeHint')}
      >
        <Select
          disabled={scheme === 'http'}
          options={[
            { value: 'verify', label: t('pages.nodes.tlsVerify') },
            { value: 'pin', label: t('pages.nodes.tlsPin') },
            { value: 'skip', label: t('pages.nodes.tlsSkip') },
            { value: 'mtls', label: t('pages.nodes.tlsMtls') },
          ]}
        />
      </FormField>

      {tlsVerifyMode === 'skip' && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('pages.nodes.tlsSkipWarning')}
        />
      )}

      {tlsVerifyMode === 'mtls' && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          title={t('pages.nodes.mtlsFormHint')}
        />
      )}

      {tlsVerifyMode === 'pin' && (
        <FormField
          label={t('pages.nodes.pinnedCert')}
          name="pinnedCertSha256"
          tooltip={t('pages.nodes.pinnedCertHint')}
        >
          <Input.Search
            placeholder={t('pages.nodes.pinnedCertPlaceholder')}
            enterButton={t('pages.nodes.fetchPin')}
            loading={fetchingPin}
            onSearch={onFetchPin}
          />
        </FormField>
      )}

      <FormField
        label={t('pages.nodes.outboundTag')}
        name="outboundTag"
        tooltip={t('pages.nodes.outboundTagHint')}
        transform={{ input: (v) => (v as string) || undefined }}
      >
        <Select
          allowClear
          showSearch
          placeholder={t('pages.nodes.outboundTagPlaceholder')}
          options={outboundOptions}
        />
      </FormField>

      <FormField
        label={t('pages.nodes.inboundSyncMode')}
        name="inboundSyncMode"
        tooltip={t('pages.nodes.inboundSyncModeHint')}
      >
        <Select
          options={[
            { value: 'all', label: t('pages.nodes.allInbounds') },
            { value: 'selected', label: t('pages.nodes.selectedInbounds') },
          ]}
        />
      </FormField>

      {inboundSyncMode === 'selected' && (
        <FormField
          label={t('pages.nodes.inboundTags')}
          name="inboundTags"
          tooltip={t('pages.nodes.inboundTagsHint')}
        >
          <Select
            mode="multiple"
            tagRender={selectTagRender}
            allowClear
            loading={fetchingInbounds}
            placeholder={t('pages.nodes.inboundTagsPlaceholder')}
            popupRender={(menu) => (
              <>
                <Button type="text" block loading={fetchingInbounds} onClick={onFetchInbounds}>
                  {t('pages.nodes.loadInbounds')}
                </Button>
                {menu}
              </>
            )}
            options={inboundOptions.map((inbound) => ({
              value: inbound.tag,
              label: `${inbound.remark || inbound.tag}${inbound.protocol ? ` (${inbound.protocol}:${inbound.port || 0})` : ''}`,
            }))}
          />
        </FormField>
      )}

      <div className="node-auto-update">
        <FormField
          label={t('pages.nodes.autoUpdate')}
          name="autoUpdate"
          valueProp="checked"
          tooltip={t('pages.nodes.autoUpdateHint')}
        >
          <Switch />
        </FormField>
        {autoUpdate && (
          <>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <FormField label={t('pages.nodes.autoUpdateChannel')} name="autoUpdateChannel">
                  <Segmented
                    block
                    options={[
                      { value: 'release', label: t('pages.index.panelChannelRelease') },
                      { value: 'dev', label: t('pages.index.panelChannelDev') },
                    ]}
                  />
                </FormField>
              </Col>
              <Col xs={24} md={12}>
                <FormField
                  label={t('pages.nodes.autoUpdateTime')}
                  name="autoUpdateTime"
                  rules={{ validate: rhfZodValidate(NodeFormSchema.shape.autoUpdateTime) }}
                >
                  <Input type="time" />
                </FormField>
              </Col>
            </Row>
            <FormField
              label={t('pages.nodes.autoUpdateDays')}
              name="autoUpdateDays"
              extra={t('pages.nodes.autoUpdateDaysHint')}
            >
              <Checkbox.Group
                options={WEEKDAYS.map((day) => ({
                  value: day,
                  label: dayjs().day(day).format('dd'),
                }))}
              />
            </FormField>
            {mode === 'edit' && node?.autoUpdateLastAt ? (
              <p className="hint">
                {t('pages.nodes.autoUpdateLast', {
                  when: dayjs.unix(node.autoUpdateLastAt).format('YYYY-MM-DD HH:mm'),
                  result: node.autoUpdateLastResult || '-',
                })}
              </p>
            ) : null}
          </>
        )}
      </div>
    </>
  );

  return (
    <>
      {messageContextHolder}
      <Modal
        open={open}
        title={title}
        confirmLoading={submitting}
        okText={mode === 'add' ? t('pages.nodes.addNode') : t('save')}
        okButtonProps={{ disabled: mode === 'add' && !checked }}
        cancelText={t('cancel')}
        mask={{ closable: false }}
        width="600px"
        onOk={methods.handleSubmit(onFinish)}
        onCancel={close}
      >
        <FormProvider {...methods}>
          <Form layout="vertical" className="node-form">
            <FormField
              label={t('pages.nodes.endpoint')}
              name="endpoint"
              extra={t('pages.nodes.endpointHint')}
              rules={{ validate: rhfZodValidate(NodeEndpointInputSchema) }}
            >
              <Input
                size="large"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://203.0.113.10:23456/secret-path/"
              />
            </FormField>

            <FormField
              label={t('pages.nodes.apiToken')}
              name="apiToken"
              rules={{ validate: rhfZodValidate(NodeFormSchema.shape.apiToken) }}
              tooltip={t('pages.nodes.apiTokenHint')}
              extra={editingWithToken ? t('pages.nodes.apiTokenKeepHint') : undefined}
            >
              <Input.Password
                size="large"
                placeholder={
                  editingWithToken
                    ? t('pages.nodes.apiTokenKeepHint')
                    : t('pages.nodes.apiTokenPlaceholder')
                }
              />
            </FormField>

            <div className="test-row">
              <Button
                type={checked ? 'default' : 'primary'}
                size="large"
                block
                disabled={!canCheck}
                loading={testing}
                onClick={onCheck}
              >
                {t('pages.nodes.check')}
              </Button>
              {testResult && (
                <div className="test-result">
                  {testResult.status === 'online' ? (
                    <Alert
                      type="success"
                      showIcon
                      icon={<CheckCircleFilled aria-hidden />}
                      title={t('pages.nodes.connectionOk', { ms: testResult.latencyMs })}
                      description={
                        <div className="node-check-facts">
                          {testResult.xrayVersion && <span>Xray {testResult.xrayVersion}</span>}
                          {tlsVerifyMode === 'verify' && scheme === 'https' && (
                            <span>
                              <SafetyCertificateOutlined aria-hidden />{' '}
                              {t('pages.nodes.certTrusted')}
                            </span>
                          )}
                          {tlsVerifyMode === 'pin' && pinnedCertSha256 && (
                            <span>
                              <SafetyCertificateOutlined aria-hidden />{' '}
                              {t('pages.nodes.certPinnedSelf')} <code>{pinnedCertSha256}</code>
                            </span>
                          )}
                        </div>
                      }
                    />
                  ) : (
                    <Alert
                      type="error"
                      showIcon
                      title={t('pages.nodes.connectionFailed')}
                      description={testResult.error}
                    />
                  )}
                </div>
              )}
              {mode === 'add' && !checked && checkedKey === '' && !testResult && (
                <span className="hint">{t('pages.nodes.checkFirst')}</span>
              )}
              {tlsVerifyMode === 'pin' && pinBreaksOnRenewal && (
                <Alert
                  type="warning"
                  showIcon
                  title={
                    pinShortLived
                      ? t('pages.nodes.pinShortLived', { days: pinnedCertDays })
                      : t('pages.nodes.pinTrustedCA')
                  }
                  description={pinWarningDescription()}
                  action={
                    pinnedCert?.validForAddress ? (
                      <Button
                        size="small"
                        onClick={() => methods.setValue('tlsVerifyMode', 'verify')}
                      >
                        {t('pages.nodes.tlsVerify')}
                      </Button>
                    ) : undefined
                  }
                />
              )}
            </div>

            <Collapse
              ghost
              className="node-advanced"
              items={[
                {
                  key: 'advanced',
                  label: t('pages.nodes.advanced'),
                  children: advanced,
                  forceRender: true,
                },
              ]}
            />
          </Form>
        </FormProvider>
      </Modal>
    </>
  );
}
