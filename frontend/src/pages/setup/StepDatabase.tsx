import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Form, Input, Radio, Spin } from 'antd';
import { FormProvider, useForm } from 'react-hook-form';

import { FormField, rhfZodValidate } from '@/components/form/rhf';
import { SetupDsnSchema, SetupJobSchema, type SetupState } from '@/schemas/setup';
import { setupGet, setupPost } from './setupApi';

export type DatabaseChoice = 'sqlite' | 'local' | 'external';

interface StepDatabaseProps {
  token: string;
  state: SetupState;
  onDone: (choice: DatabaseChoice) => void;
}

const POLL_MS = 2000;

export default function StepDatabase({ token, state, onDone }: StepDatabaseProps) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<DatabaseChoice>('sqlite');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const methods = useForm<{ dsn: string }>({ defaultValues: { dsn: '' } });

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const poll = (jobId: string) => {
    timer.current = window.setTimeout(async () => {
      const reply = await setupGet(token, `job/${encodeURIComponent(jobId)}`, SetupJobSchema);
      if (!reply.ok || !reply.data) {
        setRunning(false);
        setError(reply.msg || t('bog.setup.jobLost'));
        return;
      }
      if (reply.data.status === 'running') {
        poll(jobId);
        return;
      }
      setRunning(false);
      if (reply.data.status === 'done') onDone('local');
      else setError(reply.data.error || t('bog.setup.jobFailed'));
    }, POLL_MS);
  };

  const submit = async (dsn: string) => {
    setError('');
    setRunning(true);
    if (choice === 'local') {
      const reply = await setupPost(token, 'database', { mode: 'local' }, SetupJobSchema);
      if (!reply.ok || !reply.data) {
        setRunning(false);
        setError(reply.msg);
        return;
      }
      poll(reply.data.id);
      return;
    }
    const reply = await setupPost(token, 'database', { mode: choice, dsn });
    setRunning(false);
    if (reply.ok) onDone(choice);
    else setError(reply.msg);
  };

  const options: { value: DatabaseChoice; title: string; sub: string }[] = [
    { value: 'sqlite', title: t('bog.setup.dbSqlite'), sub: t('bog.setup.dbSqliteSub') },
    { value: 'local', title: t('bog.setup.dbLocal'), sub: t('bog.setup.dbLocalSub') },
    { value: 'external', title: t('bog.setup.dbExternal'), sub: t('bog.setup.dbExternalSub') },
  ];

  return (
    <FormProvider {...methods}>
      <Form
        layout="vertical"
        className="setup-step"
        requiredMark={false}
        onFinish={() => {
          if (choice === 'external') void methods.handleSubmit(({ dsn }) => submit(dsn.trim()))();
          else void submit('');
        }}
      >
        <p className="setup-lead">{t('bog.setup.dbLead')}</p>
        <Radio.Group
          className="setup-choice setup-choice-column"
          value={choice}
          disabled={running}
          onChange={(e) => setChoice(e.target.value as DatabaseChoice)}
        >
          {options.map((option) => (
            <Radio.Button
              key={option.value}
              value={option.value}
              disabled={option.value !== 'sqlite' && !state.postgresAvailable}
            >
              <span className="setup-choice-title">{option.title}</span>
              <span className="setup-choice-sub">{option.sub}</span>
            </Radio.Button>
          ))}
        </Radio.Group>
        {!state.postgresAvailable && (
          <p className="setup-hint">{t('bog.setup.dbPostgresUnavailable')}</p>
        )}

        <div className={`setup-reveal${choice === 'external' ? ' is-open' : ''}`}>
          {choice === 'external' && (
            <FormField
              name="dsn"
              label={t('bog.setup.dbDsn')}
              rules={{ validate: rhfZodValidate(SetupDsnSchema) }}
            >
              <Input.Password
                size="large"
                autoComplete="off"
                placeholder="postgres://user:password@host:5432/xui?sslmode=disable"
                disabled={running}
              />
            </FormField>
          )}
        </div>

        {running && (
          <div className="setup-progress" role="status">
            <Spin size="small" />
            <span>
              {choice === 'local' ? t('bog.setup.dbInstalling') : t('bog.setup.dbChecking')}
            </span>
          </div>
        )}
        {error && (
          <Alert type="error" showIcon title={t('bog.setup.dbFailed')} description={error} />
        )}

        <Button type="primary" htmlType="submit" size="large" block loading={running}>
          {error ? t('bog.setup.retry') : t('bog.setup.next')}
        </Button>
      </Form>
    </FormProvider>
  );
}
