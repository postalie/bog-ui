import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Form, Input } from 'antd';
import { LockOutlined, UserOutlined } from '@ant-design/icons';
import { FormProvider, useForm, useWatch } from 'react-hook-form';

import { FormField, rhfZodValidate } from '@/components/form/rhf';
import { SetupCredentialFields, passwordStrength, type SetupCredentials } from '@/schemas/setup';
import { setupPost } from './setupApi';

interface StepCredentialsProps {
  token: string;
  onDone: (username: string) => void;
}

const STRENGTH_KEYS = ['', 'weak', 'fair', 'good', 'strong'] as const;

export default function StepCredentials({ token, onDone }: StepCredentialsProps) {
  const { t } = useTranslation();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const methods = useForm<SetupCredentials>({
    defaultValues: { username: '', password: '', confirm: '' },
  });
  const password = useWatch({ control: methods.control, name: 'password' });
  const strength = passwordStrength(password);

  const submit = async (values: SetupCredentials) => {
    setSaving(true);
    setError('');
    const reply = await setupPost(token, 'credentials', {
      username: values.username.trim(),
      password: values.password,
    });
    setSaving(false);
    if (reply.ok) onDone(values.username.trim());
    else setError(reply.msg);
  };

  return (
    <FormProvider {...methods}>
      <Form
        layout="vertical"
        className="setup-step"
        requiredMark={false}
        onFinish={methods.handleSubmit(submit)}
      >
        <p className="setup-lead">{t('bog.setup.credentialsLead')}</p>
        <FormField
          name="username"
          label={t('username')}
          rules={{ validate: rhfZodValidate(SetupCredentialFields.shape.username) }}
        >
          <Input
            size="large"
            prefix={<UserOutlined aria-hidden />}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
          />
        </FormField>
        <FormField
          name="password"
          label={t('password')}
          rules={{ validate: rhfZodValidate(SetupCredentialFields.shape.password) }}
        >
          <Input.Password
            size="large"
            prefix={<LockOutlined aria-hidden />}
            autoComplete="new-password"
          />
        </FormField>
        <div
          className={`setup-strength is-${STRENGTH_KEYS[strength] || 'empty'}`}
          aria-live="polite"
        >
          <div className="setup-strength-bar">
            {[1, 2, 3, 4].map((n) => (
              <span key={n} className={n <= strength ? 'is-on' : ''} />
            ))}
          </div>
          <span className="setup-strength-label">
            {strength > 0
              ? t(`bog.setup.strength.${STRENGTH_KEYS[strength]}`)
              : t('bog.setup.passwordHint')}
          </span>
        </div>
        <FormField
          name="confirm"
          label={t('bog.setup.confirmPassword')}
          rules={{
            validate: (value) => value === methods.getValues('password') || 'bog.setup.errConfirm',
          }}
        >
          <Input.Password
            size="large"
            prefix={<LockOutlined aria-hidden />}
            autoComplete="new-password"
          />
        </FormField>
        {error && <Alert type="error" showIcon title={error} />}
        <Button type="primary" htmlType="submit" size="large" block loading={saving}>
          {t('bog.setup.saveAndContinue')}
        </Button>
      </Form>
    </FormProvider>
  );
}
