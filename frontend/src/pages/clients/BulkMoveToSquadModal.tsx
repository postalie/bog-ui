import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Form, Modal, message } from 'antd';

import { ChoiceSelect } from '@/components/form/ChoiceSelect';
import { useSquadMutations, useSquadsQuery } from '@/api/queries/useSquads';

interface BulkMoveToSquadModalProps {
  open: boolean;
  emails: string[];
  onOpenChange: (open: boolean) => void;
  onMoved?: () => void;
}

// Moves the selected clients into one squad; their keys become exactly the squad's.
export default function BulkMoveToSquadModal({
  open,
  emails,
  onOpenChange,
  onMoved,
}: BulkMoveToSquadModalProps) {
  const { t } = useTranslation();
  const [messageApi, contextHolder] = message.useMessage();
  const { squads } = useSquadsQuery();
  const { assign } = useSquadMutations();
  const [squadId, setSquadId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (squadId === null) return;
    setSaving(true);
    try {
      const msg = await assign(squadId, emails);
      if (msg?.success) {
        messageApi.success(t('pages.clients.moveToSquadDone', { count: emails.length }));
        onMoved?.();
        onOpenChange(false);
      } else {
        messageApi.error(msg?.msg || t('somethingWentWrong'));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {contextHolder}
      <Modal
        open={open}
        title={t('pages.clients.moveToSquadTitle', { count: emails.length })}
        okText={t('confirm')}
        cancelText={t('cancel')}
        confirmLoading={saving}
        okButtonProps={{ disabled: squadId === null }}
        onOk={submit}
        onCancel={() => onOpenChange(false)}
        afterOpenChange={(visible) => {
          if (!visible) setSquadId(null);
        }}
        destroyOnHidden
      >
        <Form layout="vertical" component="div">
          <Form.Item label={t('pages.clients.squad')}>
            <ChoiceSelect<number>
              aria-label={t('pages.clients.squad')}
              value={squadId}
              placeholder={t('pages.clients.moveToSquadPick')}
              onChange={setSquadId}
              options={squads.map((squad) => ({ value: squad.id, label: squad.name }))}
            />
          </Form.Item>
        </Form>
        <Alert type="info" showIcon title={t('pages.clients.moveToSquadHint')} />
      </Modal>
    </>
  );
}
