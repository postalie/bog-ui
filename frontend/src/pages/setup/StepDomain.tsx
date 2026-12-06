import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Form, Input, Radio, Spin } from 'antd';
import { GlobalOutlined } from '@ant-design/icons';
import { FormProvider, useForm, useWatch } from 'react-hook-form';

import { FormField, rhfZodValidate } from '@/components/form/rhf';
import { SetupJobSchema, SetupSubDomainSchema, type SetupState } from '@/schemas/setup';
import { setupGet, setupPost } from './setupApi';

interface StepDomainProps {
  token: string;
  state: SetupState;
  onDone: (subDomain: string) => void;
}

type Mode = 'panel' | 'separate';

const POLL_MS = 1500;
const POLL_MISSES = 40;
const RESTART_GRACE_TICKS = 10;
const RESTART_MAX_TICKS = 90;

// Suggests sub.<parent of the panel domain>: panel.example.com -> sub.example.com.
function suggestSubDomain(panelDomain: string): string {
  const parts = panelDomain.split('.');
  return parts.length > 2 ? `sub.${parts.slice(1).join('.')}` : `sub.${panelDomain}`;
}

export default function StepDomain({ token, state, onDone }: StepDomainProps) {
  const { t } = useTranslation();
  const separateNow = state.subDomain !== '' && state.subDomain !== state.panelDomain;
  const [mode, setMode] = useState<Mode>(separateNow ? 'separate' : 'panel');
  const [running, setRunning] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const methods = useForm<{ domain: string }>({
    defaultValues: { domain: separateNow ? state.subDomain : suggestSubDomain(state.panelDomain) },
  });

  const domain = useWatch({ control: methods.control, name: 'domain' });

  useEffect(() => () => window.clearTimeout(timer.current), []);

  // nginx stops for a few seconds while certbot answers on :80, so a failed poll is retried a while.
  const poll = (jobId: string, domain: string, misses = 0) => {
    timer.current = window.setTimeout(async () => {
      const reply = await setupGet(token, `job/${encodeURIComponent(jobId)}`, SetupJobSchema);
      if (!reply.ok || !reply.data) {
        if (misses < POLL_MISSES) {
          poll(jobId, domain, misses + 1);
          return;
        }
        setRunning(false);
        setError(reply.msg || t('bog.setup.jobLost'));
        return;
      }
      if (reply.data.status === 'running') {
        poll(jobId, domain);
        return;
      }
      if (reply.data.status === 'done') {
        setRestarting(true);
        awaitRestart(domain, false, 0);
        return;
      }
      setRunning(false);
      setError(reply.data.error || t('bog.setup.jobFailed'));
    }, POLL_MS);
  };

  // The panel restarts onto the new subscription domain a few seconds after the job; carry on
  // once it went down and came back (or never went down within the grace period).
  const awaitRestart = (domain: string, wentDown: boolean, ticks: number) => {
    timer.current = window.setTimeout(async () => {
      const reply = await setupPost(token, 'status', {});
      const up = reply.ok;
      if ((up && wentDown) || (up && ticks >= RESTART_GRACE_TICKS) || ticks >= RESTART_MAX_TICKS) {
        setRunning(false);
        setRestarting(false);
        onDone(domain);
        return;
      }
      awaitRestart(domain, wentDown || !up, ticks + 1);
    }, 1000);
  };

  const apply = async (domain: string) => {
    const target = mode === 'panel' ? state.panelDomain : domain;
    if (target === state.subDomain) {
      onDone(target);
      return;
    }
    setError('');
    setRunning(true);
    const reply = await setupPost(
      token,
      'subDomain',
      { domain: mode === 'panel' ? '' : domain },
      SetupJobSchema,
    );
    if (!reply.ok || !reply.data) {
      setRunning(false);
      setError(reply.msg);
      return;
    }
    poll(reply.data.id, target);
  };

  const ips = [state.publicIPv4, state.publicIPv6].filter(Boolean);

  return (
    <FormProvider {...methods}>
      <Form
        layout="vertical"
        className="setup-step"
        requiredMark={false}
        onFinish={() => {
          if (mode === 'panel') void apply('');
          else
            void methods.handleSubmit(({ domain: value }) => apply(value.trim().toLowerCase()))();
        }}
      >
        <p className="setup-lead">{t('bog.setup.domainLead')}</p>
        <Radio.Group
          className="setup-choice"
          value={mode}
          disabled={running}
          onChange={(e) => setMode(e.target.value as Mode)}
        >
          <Radio.Button value="panel">
            <span className="setup-choice-title">{t('bog.setup.usePanelDomain')}</span>
            <span className="setup-choice-sub">{state.panelDomain}</span>
          </Radio.Button>
          <Radio.Button value="separate">
            <span className="setup-choice-title">{t('bog.setup.separateDomain')}</span>
            <span className="setup-choice-sub">{t('bog.setup.separateDomainSub')}</span>
          </Radio.Button>
        </Radio.Group>

        <div className={`setup-reveal${mode === 'separate' ? ' is-open' : ''}`}>
          {mode === 'separate' && (
            <>
              <FormField
                name="domain"
                label={t('bog.setup.subDomain')}
                rules={{ validate: rhfZodValidate(SetupSubDomainSchema) }}
              >
                <Input
                  size="large"
                  prefix={<GlobalOutlined aria-hidden />}
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={running}
                  placeholder={suggestSubDomain(state.panelDomain)}
                />
              </FormField>
              <div className="setup-dns">
                <span className="setup-dns-title">{t('bog.setup.dnsTitle')}</span>
                {ips.length > 0 ? (
                  ips.map((ip) => (
                    <code key={ip}>
                      {domain || suggestSubDomain(state.panelDomain)}{' '}
                      {ip.includes(':') ? 'AAAA' : 'A'} {ip}
                    </code>
                  ))
                ) : (
                  <span>{t('bog.setup.dnsUnknownIp')}</span>
                )}
              </div>
            </>
          )}
        </div>

        {running && (
          <div className="setup-progress" role="status">
            <Spin size="small" />
            <span>{restarting ? t('bog.setup.restarting') : t('bog.setup.issuing')}</span>
          </div>
        )}
        {error && (
          <Alert type="error" showIcon title={t('bog.setup.domainFailed')} description={error} />
        )}

        <Button type="primary" htmlType="submit" size="large" block loading={running}>
          {error ? t('bog.setup.retry') : t('bog.setup.next')}
        </Button>
      </Form>
    </FormProvider>
  );
}
