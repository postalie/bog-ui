import { useState } from 'react';
import { Alert, Button, Input, Switch, Typography, message } from 'antd';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { SettingListItem } from '@/components/ui';
import { runDeploymentJob } from '@/api/deployment';
import type { AllSetting } from '@/models/setting';

interface Props {
  allSetting: AllSetting;
  updateSetting: (patch: Partial<AllSetting>) => void;
  onApplied: () => Promise<void>;
  canApply: boolean;
}

export default function DomainsTab({ allSetting, updateSetting, onApplied, canApply }: Props) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [messages, holder] = message.useMessage();
  const frontPort = allSetting.nginxFrontPort;
  // canApply means the form matches the saved settings, so nginxEnabled is the applied state.
  const legacyNginx = canApply && allSetting.nginxEnabled && !frontPort;
  async function apply() {
    setBusy(true);
    try {
      await runDeploymentJob('/panel/api/server/deployment', {
        panelDomain: allSetting.webDomain,
        subscriptionDomain: allSetting.subDomain,
        inboundDomain: allSetting.inboundDomain,
        nginx: allSetting.nginxEnabled,
        email: allSetting.acmeEmail,
      });
      await onApplied();
      messages.success(t('bog.deployment.applied'), 12);
    } catch (error) {
      messages.error(error instanceof Error ? error.message : String(error), 12);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {holder}
      {legacyNginx && <Alert type="warning" showIcon title={t('bog.deployment.legacyNginx')} />}
      <SettingListItem paddings="small" title={t('bog.deployment.panel')}>
        <Input
          value={allSetting.webDomain}
          placeholder="panel.example.com"
          onChange={(e) => updateSetting({ webDomain: e.target.value })}
        />
      </SettingListItem>
      <SettingListItem paddings="small" title={t('bog.deployment.subscription')}>
        <Input
          value={allSetting.subDomain}
          placeholder="sub.example.com"
          onChange={(e) => updateSetting({ subDomain: e.target.value })}
        />
      </SettingListItem>
      <SettingListItem paddings="small" title={t('bog.deployment.inbound')}>
        <Input
          value={allSetting.inboundDomain}
          placeholder="vpn.example.com"
          onChange={(e) => updateSetting({ inboundDomain: e.target.value })}
        />
      </SettingListItem>
      <SettingListItem
        paddings="small"
        title={t('bog.deployment.nginx')}
        description={t('bog.deployment.nginxHelp')}
      >
        <Switch
          checked={allSetting.nginxEnabled}
          onChange={(nginxEnabled) => updateSetting({ nginxEnabled })}
        />
      </SettingListItem>
      {allSetting.nginxEnabled && (
        <SettingListItem
          paddings="small"
          title={t('bog.deployment.frontPort')}
          description={t('bog.deployment.frontPortHelp')}
        >
          {frontPort ? (
            <Typography.Text code copyable={{ text: `127.0.0.1:${frontPort}` }}>
              127.0.0.1:{frontPort}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary">
              {t('bog.deployment.frontPortPending')}
            </Typography.Text>
          )}
        </SettingListItem>
      )}
      <SettingListItem paddings="small" title={t('bog.deployment.email')}>
        <Input
          value={allSetting.acmeEmail}
          placeholder="admin@example.com"
          onChange={(e) => updateSetting({ acmeEmail: e.target.value })}
        />
      </SettingListItem>
      <SettingListItem
        paddings="small"
        title={t('bog.deployment.title')}
        description={t('bog.deployment.help')}
      >
        <Button
          type="primary"
          icon={<SafetyCertificateOutlined aria-hidden />}
          loading={busy}
          disabled={!canApply || !allSetting.webDomain}
          onClick={apply}
        >
          {t('bog.deployment.apply')}
        </Button>
      </SettingListItem>
      <SettingListItem
        paddings="small"
        title={t('bog.access.asnTitle')}
        description={t('bog.access.asnHelp')}
      >
        <Input.TextArea
          autoSize={{ minRows: 3, maxRows: 12 }}
          value={allSetting.asnNetworks}
          onChange={(e) => updateSetting({ asnNetworks: e.target.value })}
        />
      </SettingListItem>
    </>
  );
}
