import { useState } from 'react';
import { Alert, Button, Input, Space, Switch, message } from 'antd';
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
    <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      {holder}
      <Alert
        type="info"
        showIcon
        title={t('bog.deployment.title')}
        description={t('bog.deployment.help')}
      />
      <SettingListItem title={t('bog.deployment.panel')}>
        <Input
          value={allSetting.webDomain}
          onChange={(e) => updateSetting({ webDomain: e.target.value })}
        />
      </SettingListItem>
      <SettingListItem title={t('bog.deployment.subscription')}>
        <Input
          value={allSetting.subDomain}
          onChange={(e) => updateSetting({ subDomain: e.target.value })}
        />
      </SettingListItem>
      <SettingListItem title={t('bog.deployment.inbound')}>
        <Input
          value={allSetting.inboundDomain}
          onChange={(e) => updateSetting({ inboundDomain: e.target.value })}
        />
      </SettingListItem>
      <SettingListItem title={t('bog.deployment.nginx')}>
        <Switch
          checked={allSetting.nginxEnabled}
          onChange={(nginxEnabled) => updateSetting({ nginxEnabled })}
        />
      </SettingListItem>
      <SettingListItem title={t('bog.deployment.email')}>
        <Input
          value={allSetting.acmeEmail}
          onChange={(e) => updateSetting({ acmeEmail: e.target.value })}
        />
      </SettingListItem>
      <Button
        type="primary"
        loading={busy}
        disabled={!canApply || !allSetting.webDomain}
        onClick={apply}
      >
        {t('bog.deployment.apply')}
      </Button>
      <SettingListItem title={t('bog.access.asnTitle')} description={t('bog.access.asnHelp')}>
        <Input.TextArea
          rows={8}
          value={allSetting.asnNetworks}
          onChange={(e) => updateSetting({ asnNetworks: e.target.value })}
        />
      </SettingListItem>
    </Space>
  );
}
