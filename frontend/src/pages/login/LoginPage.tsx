import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfigProvider, Form, Input, Menu, Popover, Space, Spin, message } from 'antd';
import { KeyOutlined, LockOutlined, TranslationOutlined, UserOutlined } from '@ant-design/icons';

import { FormProvider, useForm } from 'react-hook-form';
import { HttpUtil, LanguageManager } from '@/utils';
import { readSession, storageAvailable } from '@/api/sessionStore';
import { getMessage } from '@/utils/messageBus';
import { FormField, rhfZodValidate } from '@/components/form/rhf';
import { setMessageInstance } from '@/utils/messageBus';
import BogMark from '@/layouts/BogMark';
import { buildAntdThemeConfig } from '@/hooks/useTheme';
import PulseGlobe from '@/pages/index/pulse/PulseGlobe';
import { LoginFormSchema, TwoFactorCodeSchema, type LoginFormValues } from '@/schemas/login';
import './LoginPage.css';

type LoginForm = LoginFormValues;

const basePath = window.X_UI_BASE_PATH || '';
// The sign-in screen is dark-only, whatever the panel theme stored in this browser is.
const LOGIN_THEME = buildAntdThemeConfig(true, false);
const GLOBE_SPARKS = 24;

export default function LoginPage() {
  const { t } = useTranslation();
  const [messageApi, messageContextHolder] = message.useMessage();

  useEffect(() => {
    setMessageInstance(messageApi);
  }, [messageApi]);

  useLayoutEffect(() => {
    document.body.classList.remove('light');
    document.body.classList.add('dark');
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = 'dark';
    document.documentElement.classList.add('login-root');
    document.getElementById('message')?.classList.replace('light', 'dark');
    return () => document.documentElement.classList.remove('login-root');
  }, []);

  const [fetched, setFetched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [twoFactorEnable, setTwoFactorEnable] = useState(false);
  const methods = useForm<LoginForm>({
    defaultValues: { username: '', password: '', twoFactorCode: '' },
  });
  const [lang, setLang] = useState<string>(() => LanguageManager.getLanguage());

  useEffect(() => {
    // A stored session goes straight on; the panel bounces back here if it no longer works.
    if (readSession()) {
      window.location.replace(basePath + 'panel/');
      return;
    }
    let cancelled = false;
    (async () => {
      const msg = await HttpUtil.post('/getTwoFactorEnable');
      if (cancelled) return;
      if (msg.success) setTwoFactorEnable(!!msg.obj);
      setFetched(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const onSubmit = useCallback(
    async (values: LoginForm) => {
      setSubmitting(true);
      try {
        if (!storageAvailable()) {
          getMessage().error(t('pages.login.storageBlocked'));
          return;
        }
        const msg = await HttpUtil.post('/login', values);
        if (msg.success) window.location.href = basePath + 'panel/';
      } finally {
        setSubmitting(false);
      }
    },
    [t],
  );

  const onLangChange = useCallback((next: string) => {
    setLang(next);
    LanguageManager.setLanguage(next);
  }, []);

  const langMenuItems = useMemo(
    () =>
      (LanguageManager.supportedLanguages as { value: string; name: string; icon: string }[]).map(
        (l) => ({
          key: l.value,
          label: (
            <Space size={8}>
              <span aria-hidden="true">{l.icon}</span>
              <span>{l.name}</span>
            </Space>
          ),
        }),
      ),
    [],
  );

  return (
    <ConfigProvider theme={LOGIN_THEME}>
      {messageContextHolder}
      <div className="login-app">
        <aside className="login-hero" aria-hidden="true">
          <PulseGlobe nodes={[]} clients={GLOBE_SPARKS} isDark />
          <div className="login-hero-copy">
            <span className="login-hero-word">bog</span>
            <p>{t('bog.login.tagline')}</p>
          </div>
        </aside>

        <main className="login-side">
          <div className="login-toolbar">
            <Popover
              rootClassName="dark"
              placement="bottomRight"
              trigger="click"
              styles={{ content: { padding: 4 } }}
              content={
                <Menu
                  mode="vertical"
                  selectable
                  selectedKeys={[lang]}
                  items={langMenuItems}
                  onClick={({ key }) => onLangChange(key)}
                  style={{ border: 'none', minWidth: 160 }}
                />
              }
            >
              <Button
                shape="circle"
                size="large"
                className="toolbar-btn"
                aria-label={t('pages.settings.language')}
                icon={<TranslationOutlined aria-hidden />}
              />
            </Popover>
          </div>

          <div className="login-card">
            <div className="brand">
              <BogMark size={44} />
              <span className="brand-name">bog</span>
            </div>
            <h1 className="welcome bog-display">{t('pages.login.title')}</h1>
            <p className="login-subtitle">{t('bog.login.subtitle')}</p>

            {!fetched ? (
              <div className="login-loading">
                <Spin size="large" />
              </div>
            ) : (
              <FormProvider {...methods}>
                <Form
                  layout="vertical"
                  className="login-form"
                  requiredMark={false}
                  onFinish={methods.handleSubmit(onSubmit)}
                >
                  <FormField
                    name="username"
                    label={t('username')}
                    rules={{ validate: rhfZodValidate(LoginFormSchema.shape.username) }}
                  >
                    <Input
                      prefix={<UserOutlined aria-hidden />}
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      size="large"
                      placeholder={t('username')}
                      autoFocus
                    />
                  </FormField>

                  <FormField
                    name="password"
                    label={t('password')}
                    rules={{ validate: rhfZodValidate(LoginFormSchema.shape.password) }}
                  >
                    <Input.Password
                      prefix={<LockOutlined aria-hidden />}
                      autoComplete="current-password"
                      size="large"
                      placeholder={t('password')}
                    />
                  </FormField>

                  {twoFactorEnable && (
                    <FormField
                      name="twoFactorCode"
                      label={t('twoFactorCode')}
                      rules={{ validate: rhfZodValidate(TwoFactorCodeSchema) }}
                    >
                      <Input
                        prefix={<KeyOutlined aria-hidden />}
                        autoComplete="one-time-code"
                        inputMode="numeric"
                        size="large"
                        placeholder={t('twoFactorCode')}
                      />
                    </FormField>
                  )}

                  <Form.Item className="submit-row">
                    <Button
                      type="primary"
                      htmlType="submit"
                      loading={submitting}
                      size="large"
                      block
                    >
                      {t('login')}
                    </Button>
                  </Form.Item>
                </Form>
              </FormProvider>
            )}
          </div>
        </main>
      </div>
    </ConfigProvider>
  );
}
