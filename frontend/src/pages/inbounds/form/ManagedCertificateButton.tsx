import { useState } from 'react';
import { Button, Tooltip, message } from 'antd';
import { useFormContext, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { runDeploymentJob } from '@/api/deployment';
import type { InboundFormValues } from '@/schemas/forms/inbound-form';
import { TlsStreamSettingsSchema } from '@/schemas/protocols/security/tls';
import { canEnableTls } from '@/lib/xray/protocol-capabilities';
import { SafetyCertificateOutlined } from '@ant-design/icons';
import './ManagedCertificateButton.css';

// Issues a Let's Encrypt certificate for domain where the inbound runs (the panel, or its node)
// and puts the paths into the TLS settings.
export default function ManagedCertificateButton({
  nodeId,
  protocol,
  domain,
  certIndex,
  disabled = false,
}: {
  nodeId: number | null;
  protocol: string;
  domain: string;
  // From the TLS tab: fill that certificate row instead of replacing the TLS settings.
  certIndex?: number;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { control, getValues, setValue } = useFormContext<InboundFormValues>();
  const network = useWatch({ control, name: 'streamSettings.network' });
  const [busy, setBusy] = useState(false);
  const [messages, holder] = message.useMessage();
  async function issue() {
    setBusy(true);
    try {
      const job = await runDeploymentJob('/panel/api/server/certificates', {
        domain,
        nodeId: nodeId ?? 0,
      });
      if (!job.certFile || !job.keyFile) throw new Error('Certificate paths were not returned');
      if (certIndex !== undefined) {
        setValue(
          `streamSettings.tlsSettings.certificates.${certIndex}.certificateFile`,
          job.certFile,
          {
            shouldDirty: true,
          },
        );
        setValue(`streamSettings.tlsSettings.certificates.${certIndex}.keyFile`, job.keyFile, {
          shouldDirty: true,
        });
        messages.success(t('bog.deployment.certificateReady'));
        return;
      }
      const stream = getValues('streamSettings');
      const tlsSettings = TlsStreamSettingsSchema.parse({
        ...(stream?.security === 'tls' ? stream.tlsSettings : {}),
        serverName: domain,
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
      <Tooltip title={domain ? domain : t('bog.deployment.needSni')}>
        <Button
          className="inbound-managed-certificate-button"
          disabled={disabled || !domain}
          loading={busy}
          icon={<SafetyCertificateOutlined aria-hidden />}
          onClick={issue}
        >
          {t('bog.deployment.issue')}
        </Button>
      </Tooltip>
    </>
  );
}
