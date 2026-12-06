import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Form, Input, Spin } from 'antd';
import { GlobalOutlined } from '@ant-design/icons';
import { FormProvider, useForm, useWatch } from 'react-hook-form';

import { FormField, rhfZodValidate } from '@/components/form/rhf';
import { SetupJobSchema, SetupSubDomainSchema, type SetupState } from '@/schemas/setup';
import { setupGet, setupPost } from './setupApi';

interface StepPanelDomainProps {
  token: string;
  state: SetupState;
  basePath: string;
  onSkip: () => void;
}

const POLL_MS = 1500;
const PROBE_MS = 2000;
const PROBE_ATTEMPTS = 90;

type Phase = 'form' | 'running' | 'moving' | 'stuck';

// The panel has no domain yet (the installer could not set it up): set it here, then carry on at https.
export default function StepPanelDomain({ token, state, basePath, onSkip }: StepPanelDomainProps) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState<Phase>('form');
  const [error, setError] = useState('');
  const [target, setTarget] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const methods = useForm<{ domain: string }>({ defaultValues: { domain: '' } });
  const domain = useWatch({ control: methods.control, name: 'domain' });

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const setupUrl = (name: string) => `https://${name}${basePath}setup`;

  // The restarted panel answers only through nginx at the new origin; an opaque reply means it is up.
  const moveTo = (name: string, attempt = 0) => {
    setPhase('moving');
    timer.current = window.setTimeout(async () => {
      try {
        await fetch(setupUrl(name), { mode: 'no-cors', cache: 'no-store' });
        window.location.replace(`${setupUrl(name)}#${token}`);
      } catch {
        if (attempt >= PROBE_ATTEMPTS) setPhase('stuck');
        else moveTo(name, attempt + 1);
      }
    }, PROBE_MS);
  };

  // A failed poll after the job started usually means the panel already restarted onto the domain.
  const poll = (jobId: string, name: string) => {
    timer.current = window.setTimeout(async () => {
      const reply = await setupGet(token, `job/${encodeURIComponent(jobId)}`, SetupJobSchema);
      if (!reply.ok || !reply.data) {
        moveTo(name);
        return;
      }
      if (reply.data.status === 'running') {
        poll(jobId, name);
        return;
      }
      if (reply.data.status === 'done') {
        moveTo(name);
        return;
      }
      setPhase('form');
      setError(reply.data.error || t('bog.setup.jobFailed'));
    }, POLL_MS);
  };

  const apply = async (name: string) => {
    setError('');
    setTarget(name);
    setPhase('running');
    const reply = await setupPost(token, 'panelDomain', { domain: name }, SetupJobSchema);
    if (!reply.ok || !reply.data) {
      setPhase('form');
      setError(reply.msg);
      return;
    }
    poll(reply.data.id, name);
  };

  const ips = [state.publicIPv4, state.publicIPv6].filter(Boolean);
  const busy = phase !== 'form';

  return (
    <FormProvider {...methods}>
      <Form
        layout="vertical"
        className="setup-step"
        requiredMark={false}
        onFinish={() =>
          void methods.handleSubmit(({ domain: value }) => apply(value.trim().toLowerCase()))()
        }
      >
        <p className="setup-lead">{t('bog.setup.panelDomainLead')}</p>
        <FormField
          name="domain"
          label={t('bog.setup.panelDomain')}
          rules={{ validate: rhfZodValidate(SetupSubDomainSchema) }}
        >
          <Input
            size="large"
            prefix={<GlobalOutlined aria-hidden />}
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            placeholder="panel.example.com"
          />
        </FormField>
        <div className="setup-dns">
          <span className="setup-dns-title">{t('bog.setup.dnsTitle')}</span>
          {ips.length > 0 ? (
            ips.map((ip) => (
              <code key={ip}>
                {domain || 'panel.example.com'} {ip.includes(':') ? 'AAAA' : 'A'} {ip}
              </code>
            ))
          ) : (
            <span>{t('bog.setup.dnsUnknownIp')}</span>
          )}
        </div>

        {phase === 'running' && (
          <div className="setup-progress" role="status">
            <Spin size="small" />
            <span>{t('bog.setup.issuing')}</span>
          </div>
        )}
        {phase === 'moving' && (
          <div className="setup-progress" role="status">
            <Spin size="small" />
            <span>{t('bog.setup.panelDomainMoving', { url: setupUrl(target) })}</span>
          </div>
        )}
        {phase === 'stuck' && (
          <Alert
            type="warning"
            showIcon
            title={t('bog.setup.panelDomainStuck')}
            description={<a href={`${setupUrl(target)}#${token}`}>{setupUrl(target)}</a>}
          />
        )}
        {error && (
          <Alert
            type="error"
            showIcon
            title={t('bog.setup.panelDomainFailed')}
            description={error}
          />
        )}

        <Button type="primary" htmlType="submit" size="large" block loading={busy}>
          {error ? t('bog.setup.retry') : t('bog.setup.panelDomainApply')}
        </Button>
        <Button type="text" block disabled={busy} onClick={onSkip}>
          {t('bog.setup.skip')}
        </Button>
      </Form>
    </FormProvider>
  );
}
