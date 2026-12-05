import { useTranslation } from 'react-i18next';
import { Button, Select } from 'antd';
import {
  ClusterOutlined,
  DatabaseOutlined,
  GlobalOutlined,
  LockOutlined,
  TranslationOutlined,
} from '@ant-design/icons';

import { LanguageManager } from '@/utils';
import type { SetupState } from '@/schemas/setup';

interface StepWelcomeProps {
  state: SetupState;
  onStart: () => void;
}

// The page the installer's link opens: a greeting, the language, and what the next steps set up.
export default function StepWelcome({ state, onStart }: StepWelcomeProps) {
  const { t } = useTranslation();
  const languages = LanguageManager.supportedLanguages as {
    value: string;
    name: string;
    icon: string;
  }[];
  const items = [
    {
      icon: <GlobalOutlined aria-hidden />,
      title: t('bog.setup.stepDomain'),
      text: t('bog.setup.welcomeDomain'),
    },
    {
      icon: <LockOutlined aria-hidden />,
      title: t('bog.setup.stepCredentials'),
      text: t('bog.setup.welcomeLogin'),
    },
    {
      icon: <DatabaseOutlined aria-hidden />,
      title: t('bog.setup.stepDatabase'),
      text: t('bog.setup.welcomeDatabase'),
    },
    {
      icon: <ClusterOutlined aria-hidden />,
      title: t('bog.setup.stepFront'),
      text: t('bog.setup.welcomeFront'),
    },
  ];

  return (
    <div className="setup-step setup-welcome">
      <p className="setup-lead">
        {state.panelDomain
          ? t('bog.setup.welcomeLeadDomain', { domain: state.panelDomain })
          : t('bog.setup.welcomeLead')}
      </p>
      <div className="setup-lang">
        <TranslationOutlined aria-hidden />
        <Select
          aria-label={t('pages.settings.language')}
          value={LanguageManager.getLanguage()}
          onChange={(value) => LanguageManager.setLanguage(value)}
          options={languages.map((l) => ({ value: l.value, label: `${l.icon} ${l.name}` }))}
          popupMatchSelectWidth={false}
        />
      </div>
      <ul className="setup-welcome-list">
        {items.map((item) => (
          <li key={item.title}>
            <span className="setup-welcome-icon">{item.icon}</span>
            <span>
              <b>{item.title}</b>
              <span className="setup-welcome-text">{item.text}</span>
            </span>
          </li>
        ))}
      </ul>
      <Button type="primary" size="large" block onClick={onStart}>
        {t('bog.setup.welcomeStart')}
      </Button>
    </div>
  );
}
