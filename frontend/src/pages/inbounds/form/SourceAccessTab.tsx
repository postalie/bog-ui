import { Alert, Form, Select, Space } from 'antd';
import { useController, useFormContext } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useId } from 'react';
import { selectTagRender } from '@/components/form';
import type { InboundFormValues } from '@/schemas/forms/inbound-form';

const PolicySchema = z.object({
  mode: z.enum(['allow', 'deny']),
  networks: z.array(z.string()).default([]),
  asns: z.array(z.string()).default([]),
});

export default function SourceAccessTab() {
  const id = useId();
  const { t } = useTranslation();
  const { control } = useFormContext<InboundFormValues>();
  const { field } = useController({ control, name: 'sourceAccessPolicy' });
  let policy = PolicySchema.parse({ mode: 'deny' });
  try {
    if (field.value) policy = PolicySchema.parse(JSON.parse(field.value));
  } catch {
    /* The raw value remains available in the advanced editor. */
  }
  const update = (patch: Partial<z.infer<typeof PolicySchema>>) =>
    field.onChange(JSON.stringify({ ...policy, ...patch }));
  return (
    <Space orientation="vertical" style={{ width: '100%' }}>
      <Alert
        type="info"
        showIcon
        title={t('bog.access.title')}
        description={t('bog.access.help')}
      />
      <Form.Item label={t('bog.access.mode')} htmlFor={`${id}-mode`}>
        <Select<'off' | 'allow' | 'deny'>
          id={`${id}-mode`}
          value={field.value ? policy.mode : 'off'}
          onChange={(mode) => (mode === 'off' ? field.onChange('') : update({ mode }))}
          options={[
            { value: 'off', label: t('bog.access.off') },
            { value: 'allow', label: t('bog.access.allow') },
            { value: 'deny', label: t('bog.access.deny') },
          ]}
        />
      </Form.Item>
      {!!field.value && (
        <>
          <Form.Item label={t('bog.access.networks')} htmlFor={`${id}-networks`}>
            <Select
              id={`${id}-networks`}
              tagRender={selectTagRender}
              mode="tags"
              open={false}
              tokenSeparators={[',', ' ']}
              value={policy.networks}
              onChange={(networks) => update({ networks })}
            />
          </Form.Item>
          <Form.Item label="ASN" htmlFor={`${id}-asn`}>
            <Select
              id={`${id}-asn`}
              tagRender={selectTagRender}
              mode="tags"
              open={false}
              tokenSeparators={[',', ' ']}
              value={policy.asns}
              onChange={(asns) => update({ asns: asns.map((value) => value.toUpperCase()) })}
              placeholder="AS12345"
            />
          </Form.Item>
        </>
      )}
    </Space>
  );
}
