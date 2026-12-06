import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, ConfigProvider, Spin, Steps, message } from 'antd';
import { CheckCircleFilled } from '@ant-design/icons';

import { setMessageInstance } from '@/utils/messageBus';
import { storageAvailable } from '@/api/sessionStore';
import BogMark from '@/layouts/BogMark';
import { buildAntdThemeConfig } from '@/hooks/useTheme';
import PulseGlobe from '@/pages/index/pulse/PulseGlobe';
import {
  SetupFinishSchema,
  SetupStateSchema,
  type SetupFrontResult,
  type SetupState,
} from '@/schemas/setup';
import { forgetSetupToken, setupPost, takeSetupToken } from './setupApi';
import StepDomain from './StepDomain';
import StepCredentials from './StepCredentials';
import StepFront from './StepFront';
import StepWelcome from './StepWelcome';
import StepPanelDomain from './StepPanelDomain';
import StepDatabase, { type DatabaseChoice } from './StepDatabase';
import '../login/LoginPage.css';
import './SetupPage.css';

const basePath = window.X_UI_BASE_PATH || '/';
const SETUP_THEME = buildAntdThemeConfig(true, false);
const GLOBE_SPARKS = 24;
const RESTART_POLL_MS = 1500;

type Phase =
  | 'loading'
  | 'badToken'
  | 'error'
  | 'welcome'
  | 'wizard'
  | 'finishing'
  | 'restarting'
  | 'dbWarning';

// Waits for the panel to answer again after the restart a domain change needs.
async function waitForPanel(): Promise<void> {
  for (let i = 0; i < 80; i++) {
    await new Promise((resolve) => window.setTimeout(resolve, RESTART_POLL_MS));
    try {
      const res = await fetch(basePath, { cache: 'no-store' });
      if (res.ok) return;
    } catch {
      /* still restarting */
    }
  }
}

export default function SetupPage() {
  const { t } = useTranslation();
  const [messageApi, messageHolder] = message.useMessage();
  const [token] = useState(takeSetupToken);
  const [phase, setPhase] = useState<Phase>(() => (token ? 'loading' : 'badToken'));
  const [error, setError] = useState('');
  const [state, setState] = useState<SetupState | null>(null);
  const [step, setStep] = useState(0);
  const [database, setDatabase] = useState<DatabaseChoice>('sqlite');
  const [restartPending, setRestartPending] = useState(false);
  const [username, setUsername] = useState('');
  const [front, setFront] = useState<SetupFrontResult | null>(null);

  useEffect(() => setMessageInstance(messageApi), [messageApi]);

  useLayoutEffect(() => {
    document.body.classList.remove('light');
    document.body.classList.add('dark');
    document.documentElement.style.colorScheme = 'dark';
    document.documentElement.classList.add('login-root');
    return () => document.documentElement.classList.remove('login-root');
  }, []);

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    (async () => {
      const reply = await setupPost(token, 'status', {}, SetupStateSchema);
      if (cancelled) return;
      if (reply.completed) {
        forgetSetupToken();
        window.location.replace(basePath);
        return;
      }
      if (reply.badToken) {
        forgetSetupToken();
        setPhase('badToken');
        return;
      }
      if (!reply.ok || !reply.data) {
        setError(reply.msg);
        setPhase('error');
        return;
      }
      setState(reply.data);
      setPhase('welcome');
    })();
    return () => {
      cancelled = true;
    };
  }, [token, attempt]);

  const reload = () => {
    setPhase('loading');
    setAttempt((n) => n + 1);
  };

  const finish = async () => {
    if (!storageAvailable()) {
      setError(t('pages.login.storageBlocked'));
      return;
    }
    setPhase('finishing');
    const reply = await setupPost(token, 'finish', {}, SetupFinishSchema);
    if (!reply.ok || !reply.data) {
      setError(reply.msg);
      setPhase('wizard');
      return;
    }
    forgetSetupToken();
    if (reply.data.databaseError) {
      setError(reply.data.databaseError);
      setRestartPending(reply.data.restarting);
      setPhase('dbWarning');
      return;
    }
    await enterPanel(reply.data.restarting);
  };

  const enterPanel = async (restarting: boolean) => {
    if (restarting) {
      setPhase('restarting');
      await waitForPanel();
    }
    window.location.replace(basePath + 'panel/');
  };

  const steps = [
    {
      key: 'domain',
      title: state?.panelDomain ? t('bog.setup.stepDomain') : t('bog.setup.stepPanelDomain'),
    },
    { key: 'credentials', title: t('bog.setup.stepCredentials') },
    { key: 'database', title: t('bog.setup.stepDatabase') },
    { key: 'front', title: t('bog.setup.stepFront') },
    { key: 'done', title: t('bog.setup.stepDone') },
  ];
  const databaseLabel = {
    sqlite: t('bog.setup.dbSqlite'),
    local: t('bog.setup.dbLocal'),
    external: t('bog.setup.dbExternal'),
  }[database];

  let body: ReactNode;
  if (phase === 'loading') {
    body = (
      <div className="login-loading">
        <Spin size="large" />
      </div>
    );
  } else if (phase === 'badToken') {
    body = (
      <Alert
        type="warning"
        showIcon
        title={t('bog.setup.linkInvalid')}
        description={
          <>
            {t('bog.setup.linkInvalidHelp')} <code>x-ui setup</code>
          </>
        }
      />
    );
  } else if (phase === 'error' || !state) {
    body = (
      <div className="setup-step">
        <Alert type="error" showIcon title={t('bog.setup.loadFailed')} description={error} />
        <Button size="large" block onClick={reload}>
          {t('bog.setup.retry')}
        </Button>
      </div>
    );
  } else if (phase === 'welcome' && state) {
    body = (
      <div className="setup-panel">
        <StepWelcome state={state} onStart={() => setPhase('wizard')} />
      </div>
    );
  } else if (phase === 'dbWarning') {
    body = (
      <div className="setup-step">
        <Alert type="warning" showIcon title={t('bog.setup.dbSwitchFailed')} description={error} />
        <Button type="primary" size="large" block onClick={() => void enterPanel(restartPending)}>
          {t('bog.setup.openPanel')}
        </Button>
      </div>
    );
  } else if (phase === 'restarting') {
    body = (
      <div className="setup-progress is-block" role="status">
        <Spin />
        <span>{t('bog.setup.restarting')}</span>
      </div>
    );
  } else {
    body = (
      <>
        <Steps
          className="setup-steps"
          size="small"
          current={step}
          items={steps.map((s) => ({ key: s.key, title: s.title }))}
        />
        <div className="setup-panel" key={step}>
          {step === 0 && state.panelDomain !== '' && (
            <StepDomain
              token={token}
              state={state}
              onDone={(subDomain) => {
                setState({ ...state, subDomain });
                setStep(1);
              }}
            />
          )}
          {step === 0 && state.panelDomain === '' && (
            <StepPanelDomain
              token={token}
              state={state}
              basePath={basePath}
              onSkip={() => setStep(1)}
            />
          )}
          {step === 1 && (
            <StepCredentials
              token={token}
              onDone={(name) => {
                setUsername(name);
                setStep(2);
              }}
            />
          )}
          {step === 2 && (
            <StepDatabase
              token={token}
              state={state}
              onDone={(choice) => {
                setDatabase(choice);
                setStep(3);
              }}
            />
          )}
          {step === 3 && (
            <StepFront
              token={token}
              state={state}
              onDone={(result) => {
                setFront(result);
                setStep(4);
              }}
            />
          )}
          {step === 4 && (
            <div className="setup-step">
              <div className="setup-done">
                <CheckCircleFilled className="setup-done-icon" aria-hidden />
                <h2>{t('bog.setup.doneTitle')}</h2>
                <ul>
                  <li>
                    {t('bog.setup.doneSub')}: <b>{state.subDomain || state.panelDomain || '—'}</b>
                  </li>
                  <li>
                    {t('username')}: <b>{username || state.username}</b>
                  </li>
                  <li>
                    {t('bog.setup.stepDatabase')}: <b>{databaseLabel}</b>
                  </li>
                  <li>
                    {t('bog.setup.doneFront')}:{' '}
                    <b>{front ? front.tag : t('bog.setup.doneFrontSkipped')}</b>
                  </li>
                </ul>
              </div>
              {error && <Alert type="error" showIcon title={error} />}
              <Button
                type="primary"
                size="large"
                block
                loading={phase === 'finishing'}
                onClick={() => void finish()}
              >
                {t('bog.setup.openPanel')}
              </Button>
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <ConfigProvider theme={SETUP_THEME}>
      {messageHolder}
      <div className="login-app setup-app">
        <aside className="login-hero" aria-hidden="true">
          <PulseGlobe nodes={[]} clients={GLOBE_SPARKS} isDark />
          <div className="login-hero-copy">
            <span className="login-hero-word">bog</span>
            <p>{t('bog.setup.tagline')}</p>
          </div>
        </aside>
        <main className="login-side">
          <div className="login-card setup-card">
            <div className="brand">
              <BogMark size={44} />
              <span className="brand-name">bog</span>
            </div>
            <h1 className="welcome bog-display">{t('bog.setup.title')}</h1>
            <p className="login-subtitle">{t('bog.setup.subtitle')}</p>
            {body}
          </div>
        </main>
      </div>
    </ConfigProvider>
  );
}
