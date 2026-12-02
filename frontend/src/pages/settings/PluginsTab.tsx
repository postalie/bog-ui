import { Alert, Input } from 'antd';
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
    <>
      <Alert
        type="warning"
        showIcon
        title={t('bog.plugins.help')}
        style={{ margin: '10px 20px' }}
      />
      <SettingListItem
        paddings="small"
        title={t('bog.plugins.manifests')}
        description={t('bog.plugins.protocol')}
      >
        <Input.TextArea
          value={allSetting.compilePlugins}
          autoSize={{ minRows: 4, maxRows: 16 }}
          onChange={(event) => updateSetting({ compilePlugins: event.target.value })}
          placeholder={
            '[{"id":"my-plugin","enabled":true,"executable":"/usr/bin/python3","args":["/opt/my-plugin.py"],"hooks":["server.compile","subscription.compile"]}]'
          }
        />
      </SettingListItem>
    </>
  );
}
