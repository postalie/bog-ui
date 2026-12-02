import { useState } from 'react';
import { Button, message } from 'antd';
import { useFormContext, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { runDeploymentJob } from '@/api/deployment';
import type { InboundFormValues } from '@/schemas/forms/inbound-form';
import { TlsStreamSettingsSchema } from '@/schemas/protocols/security/tls';
import { canEnableTls } from '@/lib/xray/protocol-capabilities';

export default function ManagedCertificateButton({
  nodeId,
  protocol,
}: {
  nodeId: number | null;
  protocol: string;
}) {
  const { t } = useTranslation();
  const { control, getValues, setValue } = useFormContext<InboundFormValues>();
  const domain = useWatch({ control, name: 'shareAddr' });
  const network = useWatch({ control, name: 'streamSettings.network' });
  const [busy, setBusy] = useState(false);
  const [messages, holder] = message.useMessage();
  async function issue() {
    setBusy(true);
    try {
      const job = await runDeploymentJob('/panel/api/server/certificates', { domain });
      if (!job.certFile || !job.keyFile) throw new Error('Certificate paths were not returned');
      const stream = getValues('streamSettings');
      const tlsSettings = TlsStreamSettingsSchema.parse({
        certificates: [
          { certificateFile: job.certFile, keyFile: job.keyFile, usage: 'encipherment' },
        ],
      });
      setValue(
        'streamSettings',
        { ...stream, security: 'tls', tlsSettings } as InboundFormValues['streamSettings'],
        { shouldDirty: true },
      );
      messages.success(t('bog.deployment.certificateReady'));
    } catch (error) {
      messages.error(error instanceof Error ? error.message : String(error), 12);
    } finally {
      setBusy(false);
    }
  }
  return !canEnableTls({ protocol, streamSettings: { network } }) ||
    ['hysteria', 'masque'].includes(protocol) ? null : (
    <>
      {holder}
      <Button disabled={nodeId !== null || !domain} loading={busy} onClick={issue}>
        {t('bog.deployment.issue')}
      </Button>
    </>
  );
}
