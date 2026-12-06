import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AutoComplete, Button, Form, Input, Select } from 'antd';
import { CopyOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { FormProvider, useFieldArray, useForm } from 'react-hook-form';

import { ClipboardManager } from '@/utils';
import { FormField, rhfZodValidate } from '@/components/form/rhf';
import {
  SetupFrontResultSchema,
  SetupFrontSchema,
  SetupRouteRowSchema,
  type SetupFrontForm,
  type SetupFrontResult,
  type SetupState,
} from '@/schemas/setup';
import { randomRoute } from '@/schemas/route-variant';
import { setupPost } from './setupApi';

interface StepFrontProps {
  token: string;
  state: SetupState;
  onDone: (result: SetupFrontResult | null) => void;
}

const DEFAULT_TARGET = 'www.microsoft.com:443';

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
  const firstTarget = state.realityTargets[0] ?? DEFAULT_TARGET;
  const methods = useForm<SetupFrontForm>({
    defaultValues: {
      target: firstTarget,
      serverName: hostOf(firstTarget),
      address: state.panelDomain || state.publicIPv4,
      clientEmail: 'me',
      routes: [],
    },
  });
  const routes = useFieldArray({ control: methods.control, name: 'routes' });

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

  const submit = async (values: SetupFrontForm) => {
    setSaving(true);
    setError('');
    const body = {
      target: values.target.trim(),
      serverName: values.serverName.trim().toLowerCase(),
      address: values.address.trim(),
      clientEmail: values.clientEmail.trim(),
      routes: values.routes.reduce<{ route: number; name: string; target: string }[]>(
        (list, row) => [
          ...list,
          {
            route: randomRoute(list.map((r) => r.route)),
            name: row.name.trim(),
            target: row.target,
          },
        ],
        [],
      ),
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
        onFinish={methods.handleSubmit(submit)}
      >
        <p className="setup-lead">{t('bog.setup.frontLead')}</p>
        <div className="setup-grid">
          <FormField
            name="target"
            label={t('bog.setup.realityTarget')}
            tooltip={t('bog.setup.realityTargetHelp')}
            rules={{ validate: rhfZodValidate(SetupFrontSchema.shape.target) }}
            onAfterChange={(value) => methods.setValue('serverName', hostOf(String(value ?? '')))}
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
          <FormField
            name="address"
            label={t('bog.setup.linkAddress')}
            tooltip={t('bog.setup.linkAddressHelp')}
            rules={{ validate: rhfZodValidate(SetupFrontSchema.shape.address) }}
          >
            <Input size="large" autoCapitalize="none" spellCheck={false} />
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
              onClick={() => routes.append({ name: '', target: defaultRouteTarget })}
            >
              {t('bog.routeVariants.add')}
            </Button>
          </div>
          <p className="setup-hint">{t('bog.setup.routesHelp')}</p>
          {routes.fields.map((field, index) => (
            <div className="setup-route-row" key={field.id}>
              <span className="setup-route-num bog-num">
                {(index + 1).toString(16).padStart(4, '0')}
              </span>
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
