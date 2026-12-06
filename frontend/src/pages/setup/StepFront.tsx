import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AutoComplete, Button, Form, Input, Radio, Select, Spin } from 'antd';
import { CopyOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { FormProvider, useFieldArray, useForm, useWatch } from 'react-hook-form';

import { ClipboardManager } from '@/utils';
import { FormField, rhfZodValidate } from '@/components/form/rhf';
import {
  SetupFrontResultSchema,
  SetupFrontSchema,
  SetupJobSchema,
  SetupRouteRowSchema,
  SetupSubDomainSchema,
  type SetupFrontForm,
  type SetupFrontResult,
  type SetupState,
} from '@/schemas/setup';
import { formatRoute, randomRoute } from '@/schemas/route-variant';
import { setupGet, setupPost } from './setupApi';

interface StepFrontProps {
  token: string;
  state: SetupState;
  onDone: (result: SetupFrontResult | null) => void;
}

const DEFAULT_TARGET = 'www.microsoft.com:443';

const POLL_MS = 1500;
// nginx stops for a few seconds while certbot answers on :80, so a failed poll is retried a while.
const POLL_MISSES = 40;

// vpn.<parent of the panel domain>: dash.example.com -> vpn.example.com.
function suggestFrontDomain(panelDomain: string): string {
  if (!panelDomain) return '';
  const parts = panelDomain.split('.');
  return parts.length > 2 ? `vpn.${parts.slice(1).join('.')}` : `vpn.${panelDomain}`;
}

function hostOf(target: string): string {
  const at = target.lastIndexOf(':');
  return (at > 0 ? target.slice(0, at) : target).trim().toLowerCase();
}

export default function StepFront({ token, state, onDone }: StepFrontProps) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<SetupFrontResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const firstTarget = state.realityTargets[0] ?? DEFAULT_TARGET;
  const methods = useForm<SetupFrontForm>({
    defaultValues: {
      security: 'tls',
      domain: suggestFrontDomain(state.panelDomain),
      target: firstTarget,
      serverName: hostOf(firstTarget),
      address: '',
      clientEmail: 'me',
      routes: [],
    },
  });
  const routes = useFieldArray({ control: methods.control, name: 'routes' });
  const security = useWatch({ control: methods.control, name: 'security' });
  const domain = useWatch({ control: methods.control, name: 'domain' });

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const targetOptions = useMemo(
    () => state.realityTargets.map((value) => ({ value, label: value })),
    [state.realityTargets],
  );
  const defaultRouteTarget = state.outbounds.includes('direct')
    ? 'outbound:direct'
    : state.outbounds[0]
      ? `outbound:${state.outbounds[0]}`
      : '';
  const routeTargets = useMemo(
    () => [
      {
        label: t('bog.routeVariants.kindOutbound'),
        options: state.outbounds.map((tag) => ({ value: `outbound:${tag}`, label: tag })),
      },
      ...(state.balancers.length > 0
        ? [
            {
              label: t('bog.routeVariants.kindBalancer'),
              options: state.balancers.map((tag) => ({ value: `balancer:${tag}`, label: tag })),
            },
          ]
        : []),
    ],
    [state.outbounds, state.balancers, t],
  );

  if (state.frontInboundId > 0 && !created) {
    return (
      <div className="setup-step">
        <Alert type="success" showIcon title={t('bog.setup.frontExists')} />
        <Button type="primary" size="large" block onClick={() => onDone(null)}>
          {t('bog.setup.next')}
        </Button>
      </div>
    );
  }

  if (created) {
    return (
      <div className="setup-step">
        <Alert type="success" showIcon title={t('bog.setup.frontCreated', { tag: created.tag })} />
        {created.subscriptionUrl && (
          <div className="setup-sub">
            <span className="setup-sub-label">{t('bog.setup.subscriptionLink')}</span>
            <div className="setup-sub-row">
              <code>{created.subscriptionUrl}</code>
              <Button
                icon={<CopyOutlined aria-hidden />}
                aria-label={t('copy')}
                onClick={async () =>
                  setCopied(await ClipboardManager.copyText(created.subscriptionUrl))
                }
              >
                {copied ? t('copied') : t('copy')}
              </Button>
            </div>
          </div>
        )}
        <Button type="primary" size="large" block onClick={() => onDone(created)}>
          {t('bog.setup.next')}
        </Button>
      </div>
    );
  }

  // Resolves "" once the certificate is issued, or the reason it was not.
  const issueCertificate = async (name: string): Promise<string> => {
    const started = await setupPost(token, 'certificate', { domain: name }, SetupJobSchema);
    if (!started.ok || !started.data) return started.msg;
    const jobId = started.data.id;
    return new Promise((resolve) => {
      const poll = (misses: number) => {
        timer.current = window.setTimeout(async () => {
          const reply = await setupGet(token, `job/${encodeURIComponent(jobId)}`, SetupJobSchema);
          if (!reply.ok || !reply.data) {
            if (misses < POLL_MISSES) poll(misses + 1);
            else resolve(reply.msg || t('bog.setup.jobLost'));
            return;
          }
          if (reply.data.status === 'running') poll(0);
          else
            resolve(
              reply.data.status === 'done' ? '' : reply.data.error || t('bog.setup.jobFailed'),
            );
        }, POLL_MS);
      };
      poll(0);
    });
  };

  const submit = async (values: SetupFrontForm) => {
    setSaving(true);
    setError('');
    const tls = values.security === 'tls';
    if (tls) {
      setIssuing(true);
      const problem = await issueCertificate(values.domain.trim().toLowerCase());
      setIssuing(false);
      if (problem) {
        setSaving(false);
        setError(problem);
        return;
      }
    }
    const body = {
      security: values.security,
      domain: tls ? values.domain.trim().toLowerCase() : '',
      target: tls ? '' : values.target.trim(),
      serverName: tls ? '' : values.serverName.trim().toLowerCase(),
      address: values.address.trim(),
      clientEmail: values.clientEmail.trim(),
      routes: values.routes.map((row) => ({
        route: row.route,
        name: row.name.trim(),
        target: row.target,
      })),
    };
    const reply = await setupPost(token, 'front', body, SetupFrontResultSchema);
    setSaving(false);
    if (reply.ok && reply.data) setCreated(reply.data);
    else setError(reply.msg);
  };

  return (
    <FormProvider {...methods}>
      <Form
        layout="vertical"
        className="setup-step"
        requiredMark={false}
        onFinish={() => void methods.handleSubmit(submit)()}
      >
        <p className="setup-lead">{t('bog.setup.frontLead')}</p>
        <FormField name="security">
          <Radio.Group className="setup-choice" disabled={saving}>
            <Radio.Button value="tls">
              <span className="setup-choice-title">{t('bog.setup.frontTls')}</span>
              <span className="setup-choice-sub">{t('bog.setup.frontTlsSub')}</span>
            </Radio.Button>
            <Radio.Button value="reality">
              <span className="setup-choice-title">{t('bog.setup.frontReality')}</span>
              <span className="setup-choice-sub">{t('bog.setup.frontRealitySub')}</span>
            </Radio.Button>
          </Radio.Group>
        </FormField>
        {security === 'tls' && (
          <>
            <FormField
              name="domain"
              label={t('bog.setup.frontDomain')}
              tooltip={t('bog.setup.frontDomainHelp')}
              rules={{ validate: rhfZodValidate(SetupSubDomainSchema) }}
            >
              <Input
                size="large"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="vpn.example.com"
              />
            </FormField>
            <div className="setup-dns">
              <span className="setup-dns-title">{t('bog.setup.dnsTitle')}</span>
              {[state.publicIPv4, state.publicIPv6].filter(Boolean).length > 0 ? (
                [state.publicIPv4, state.publicIPv6].filter(Boolean).map((ip) => (
                  <code key={ip}>
                    {domain || 'vpn.example.com'} {ip.includes(':') ? 'AAAA' : 'A'} {ip}
                  </code>
                ))
              ) : (
                <span>{t('bog.setup.dnsUnknownIp')}</span>
              )}
            </div>
          </>
        )}
        <div className="setup-grid">
          {security === 'reality' && (
            <>
              <FormField
                name="target"
                label={t('bog.setup.realityTarget')}
                tooltip={t('bog.setup.realityTargetHelp')}
                rules={{ validate: rhfZodValidate(SetupFrontSchema.shape.target) }}
                onAfterChange={(value) =>
                  methods.setValue('serverName', hostOf(String(value ?? '')))
                }
              >
                <AutoComplete size="large" options={targetOptions} placeholder={DEFAULT_TARGET} />
              </FormField>
              <FormField
                name="serverName"
                label={t('bog.setup.serverName')}
                rules={{ validate: rhfZodValidate(SetupFrontSchema.shape.serverName) }}
              >
                <Input size="large" autoCapitalize="none" spellCheck={false} />
              </FormField>
            </>
          )}
          <FormField
            name="address"
            label={t('bog.setup.linkAddress')}
            tooltip={t('bog.setup.linkAddressHelp')}
            rules={{ validate: rhfZodValidate(SetupFrontSchema.shape.address) }}
          >
            <Input
              size="large"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={security === 'tls' ? domain : state.panelDomain || state.publicIPv4}
            />
          </FormField>
          <FormField
            name="clientEmail"
            label={t('bog.setup.firstClient')}
            tooltip={t('bog.setup.firstClientHelp')}
            rules={{ validate: rhfZodValidate(SetupFrontSchema.shape.clientEmail) }}
          >
            <Input size="large" autoCapitalize="none" spellCheck={false} />
          </FormField>
        </div>

        <div className="setup-routes">
          <div className="setup-routes-head">
            <span className="setup-routes-title">{t('bog.routeVariants.tab')}</span>
            <Button
              size="small"
              icon={<PlusOutlined aria-hidden />}
              onClick={() =>
                routes.append({
                  route: randomRoute(methods.getValues('routes').map((r) => r.route)),
                  name: '',
                  target: defaultRouteTarget,
                })
              }
            >
              {t('bog.routeVariants.add')}
            </Button>
          </div>
          <p className="setup-hint">{t('bog.setup.routesHelp')}</p>
          {routes.fields.map((field, index) => (
            <div className="setup-route-row" key={field.id}>
              <span className="setup-route-num bog-num">{formatRoute(field.route)}</span>
              <FormField
                name={`routes.${index}.name`}
                rules={{ validate: rhfZodValidate(SetupRouteRowSchema.shape.name) }}
              >
                <Input
                  placeholder={t('bog.routeVariants.name')}
                  aria-label={t('bog.routeVariants.name')}
                />
              </FormField>
              <FormField
                name={`routes.${index}.target`}
                rules={{ validate: rhfZodValidate(SetupRouteRowSchema.shape.target) }}
              >
                <Select
                  options={routeTargets}
                  popupMatchSelectWidth={false}
                  aria-label={t('bog.routeVariants.target')}
                />
              </FormField>
              <Button
                type="text"
                danger
                icon={<DeleteOutlined aria-hidden />}
                aria-label={t('delete')}
                onClick={() => routes.remove(index)}
              />
            </div>
          ))}
        </div>

        {issuing && (
          <div className="setup-progress" role="status">
            <Spin size="small" />
            <span>{t('bog.setup.issuing')}</span>
          </div>
        )}
        {error && (
          <Alert type="error" showIcon title={t('bog.setup.frontFailed')} description={error} />
        )}
        <div className="setup-actions">
          <Button size="large" onClick={() => onDone(null)} disabled={saving}>
            {t('bog.setup.skip')}
          </Button>
          <Button type="primary" htmlType="submit" size="large" loading={saving}>
            {t('bog.setup.createFront')}
          </Button>
        </div>
      </Form>
    </FormProvider>
  );
}
