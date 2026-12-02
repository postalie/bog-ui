import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Input, InputNumber, Switch } from 'antd';

import type { AllSetting } from '@/models/setting';
import { onNumber } from '@/utils/onNumber';
import { SettingListItem } from '@/components/ui';
import { ChoiceSelect } from '@/components/form/ChoiceSelect';
import { PingConfigSchema, type PingConfigObject } from '@/schemas/observatory';
import { DEFAULT_BURST_OBSERVATORY } from '@/pages/xray/balancers/balancer-helpers';

// The Zod schema and DEFAULT_BURST_OBSERVATORY are kept in sync, so parsing yields the defaults.
const DEFAULT_PING_CONFIG = PingConfigSchema.parse({ ...DEFAULT_BURST_OBSERVATORY.pingConfig });

function parsePingConfig(raw: string): PingConfigObject {
  try {
    return PingConfigSchema.parse(raw ? JSON.parse(raw) : {});
  } catch {
    return DEFAULT_PING_CONFIG;
  }
}

interface SubJsonObservatorySettingsProps {
  allSetting: AllSetting;
  updateSetting: (patch: Partial<AllSetting>) => void;
}

// Probe settings of the burstObservatory that squads' leastPing/leastLoad balancers carry.
export default function SubJsonObservatorySettings({
  allSetting,
  updateSetting,
}: SubJsonObservatorySettingsProps) {
  const { t } = useTranslation();
  const enabled = allSetting.subJsonObservatory !== '';
  const config = useMemo(
    () => parsePingConfig(allSetting.subJsonObservatory),
    [allSetting.subJsonObservatory],
  );

  function setField<K extends keyof PingConfigObject>(key: K, value: PingConfigObject[K]) {
    updateSetting({ subJsonObservatory: JSON.stringify({ ...config, [key]: value }) });
  }

  return (
    <>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        title={t('pages.settings.subObservatory.note')}
      />
      <SettingListItem
        paddings="small"
        title={t('pages.settings.subObservatory.title')}
        description={t('pages.settings.subObservatory.desc')}
      >
        <Switch
          checked={enabled}
          onChange={(v) =>
            updateSetting({ subJsonObservatory: v ? JSON.stringify(DEFAULT_PING_CONFIG) : '' })
          }
        />
      </SettingListItem>
      {enabled && (
        <div className="format-settings">
          <SettingListItem
            paddings="small"
            title={t('pages.settings.subObservatory.destination')}
            description={t('pages.settings.subObservatory.destinationDesc')}
          >
            <Input
              value={config.destination}
              placeholder="https://www.google.com/generate_204"
              onChange={(e) => setField('destination', e.target.value)}
            />
          </SettingListItem>
          <SettingListItem
            paddings="small"
            title={t('pages.settings.subObservatory.connectivity')}
            description={t('pages.settings.subObservatory.connectivityDesc')}
          >
            <Input
              value={config.connectivity}
              placeholder="http://connectivitycheck.platform.hicloud.com/generate_204"
              onChange={(e) => setField('connectivity', e.target.value)}
            />
          </SettingListItem>
          <SettingListItem
            paddings="small"
            title={t('pages.settings.subObservatory.interval')}
            description={t('pages.settings.subObservatory.intervalDesc')}
          >
            <Input
              value={config.interval}
              placeholder="1m"
              onChange={(e) => setField('interval', e.target.value)}
            />
          </SettingListItem>
          <SettingListItem
            paddings="small"
            title={t('pages.settings.subObservatory.timeout')}
            description={t('pages.settings.subObservatory.timeoutDesc')}
          >
            <Input
              value={config.timeout}
              placeholder="5s"
              onChange={(e) => setField('timeout', e.target.value)}
            />
          </SettingListItem>
          <SettingListItem
            paddings="small"
            title={t('pages.settings.subObservatory.sampling')}
            description={t('pages.settings.subObservatory.samplingDesc')}
          >
            <InputNumber
              value={config.sampling}
              min={1}
              style={{ width: '100%' }}
              onChange={onNumber((v) => setField('sampling', v))}
            />
          </SettingListItem>
          <SettingListItem
            paddings="small"
            title={t('pages.settings.subObservatory.httpMethod')}
            description={t('pages.settings.subObservatory.httpMethodDesc')}
          >
            <ChoiceSelect
              value={config.httpMethod}
              style={{ width: '100%' }}
              onChange={(v) => setField('httpMethod', v)}
              options={(['HEAD', 'GET'] as const).map((m) => ({ value: m, label: m }))}
            />
          </SettingListItem>
        </div>
      )}
    </>
  );
}
