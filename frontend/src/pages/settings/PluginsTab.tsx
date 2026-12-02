import { Alert, Input, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { SettingListItem } from '@/components/ui';
import type { AllSetting } from '@/models/setting';

export default function PluginsTab({
  allSetting,
  updateSetting,
}: {
  allSetting: AllSetting;
  updateSetting: (patch: Partial<AllSetting>) => void;
}) {
  const { t } = useTranslation();
  return (
    <Space orientation="vertical" style={{ width: '100%' }} size="large">
      <Alert
        type="warning"
        showIcon
        title={t('bog.plugins.title')}
        description={t('bog.plugins.help')}
      />
      <SettingListItem title={t('bog.plugins.manifests')} description={t('bog.plugins.protocol')}>
        <Input.TextArea
          value={allSetting.compilePlugins}
          rows={18}
          onChange={(event) => updateSetting({ compilePlugins: event.target.value })}
          placeholder={
            '[{"id":"my-plugin","enabled":true,"executable":"/usr/bin/python3","args":["/opt/my-plugin.py"],"hooks":["server.compile","subscription.compile"]}]'
          }
        />
      </SettingListItem>
    </Space>
  );
}
