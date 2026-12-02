import { useTranslation } from 'react-i18next';
import { Controller, useFormContext } from 'react-hook-form';
import { Alert, Form, Tabs } from 'antd';
import { DeploymentUnitOutlined, PartitionOutlined, RocketOutlined } from '@ant-design/icons';

import { HostFinalMaskForm, HostMuxForm, HostSockoptForm } from '@/pages/hosts/json-forms';

// Client-side extras rendered only into JSON subscriptions; the server's Xray never sees them.
export default function ClientSideTab() {
  const { t } = useTranslation();
  const { control } = useFormContext();

  return (
    <div className="inbound-client-tab">
      <Alert
        type="info"
        showIcon
        title={t('bog.clientSide.title')}
        description={t('bog.clientSide.desc')}
        style={{ marginBottom: 16 }}
      />
      <Tabs
        size="small"
        items={[
          {
            key: 'fragment',
            forceRender: true,
            label: (
              <span>
                <RocketOutlined aria-hidden /> {t('bog.clientSide.fragment')}
              </span>
            ),
            children: (
              <Form.Item noStyle>
                <p className="inbound-client-hint">{t('bog.clientSide.fragmentHint')}</p>
                <Controller
                  control={control}
                  name="subFinalMask"
                  render={({ field }) => (
                    <HostFinalMaskForm value={field.value} onChange={field.onChange} />
                  )}
                />
              </Form.Item>
            ),
          },
          {
            key: 'mux',
            forceRender: true,
            label: (
              <span>
                <PartitionOutlined aria-hidden /> Mux
              </span>
            ),
            children: (
              <Form.Item noStyle>
                <p className="inbound-client-hint">{t('bog.clientSide.muxHint')}</p>
                <Controller
                  control={control}
                  name="subMux"
                  render={({ field }) => (
                    <HostMuxForm value={field.value} onChange={field.onChange} />
                  )}
                />
              </Form.Item>
            ),
          },
          {
            key: 'sockopt',
            forceRender: true,
            label: (
              <span>
                <DeploymentUnitOutlined aria-hidden /> Sockopt
              </span>
            ),
            children: (
              <Form.Item noStyle>
                <p className="inbound-client-hint">{t('bog.clientSide.sockoptHint')}</p>
                <Controller
                  control={control}
                  name="subSockopt"
                  render={({ field }) => (
                    <HostSockoptForm value={field.value} onChange={field.onChange} />
                  )}
                />
              </Form.Item>
            ),
          },
        ]}
      />
    </div>
  );
}
