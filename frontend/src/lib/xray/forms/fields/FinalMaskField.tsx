import { useEffect, useRef, useState } from 'react';
import { Form } from 'antd';

import { FinalMaskForm } from '@/lib/xray/forms/transport';
import type { FinalMaskStreamSettings } from '@/schemas/protocols/stream/finalmask';
import { dropEmptyFinalMask } from '@/lib/xray/stream-wire-normalize';

interface FinalMaskFieldProps {
  value?: FinalMaskStreamSettings;
  onChange?: (next: FinalMaskStreamSettings) => void;
  network: string;
  protocol: string;
  showAll?: boolean;
  side?: 'server' | 'client';
}

const EMPTY: FinalMaskStreamSettings = { tcp: [], udp: [] };

function serializedMask(value: FinalMaskStreamSettings): string {
  const stream: Record<string, unknown> = { finalmask: { ...value } };
  dropEmptyFinalMask(stream);
  return JSON.stringify(stream.finalmask ?? null);
}

export default function FinalMaskField({
  value,
  onChange,
  network,
  protocol,
  showAll,
  side,
}: FinalMaskFieldProps) {
  const [form] = Form.useForm();
  const [initial] = useState(() => value ?? EMPTY);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const lastEmitted = useRef(serializedMask(initial));

  const finalmask = Form.useWatch('finalmask', form) as FinalMaskStreamSettings | undefined;

  useEffect(() => {
    if (finalmask === undefined) return;
    const serialized = serializedMask(finalmask);
    if (serialized === lastEmitted.current) return;
    lastEmitted.current = serialized;
    onChangeRef.current?.(finalmask);
  }, [finalmask]);

  return (
    <Form
      form={form}
      component={false}
      colon={false}
      labelCol={{ sm: { span: 8 } }}
      wrapperCol={{ sm: { span: 14 } }}
      labelWrap
      initialValues={{ finalmask: initial }}
    >
      <FinalMaskForm
        name="finalmask"
        network={network}
        protocol={protocol}
        form={form}
        showAll={showAll}
        side={side}
      />
    </Form>
  );
}
