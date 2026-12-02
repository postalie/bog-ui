import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Card, Form, Input, Modal, Space, Switch, Table, Tag, message } from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { FormProvider, useForm } from 'react-hook-form';
import { FormField, rhfZodValidate } from '@/components/form/rhf';
import {
  useExternalInboundMutations,
  useExternalInboundsQuery,
} from '@/api/queries/useExternalInbounds';
import {
  ExternalInboundFormSchema,
  type ExternalInbound,
  type ExternalInboundForm,
} from '@/schemas/external-inbound';

export default function ExternalInbounds() {
  const { t } = useTranslation();
  const query = useExternalInboundsQuery();
  const { save, saving, remove } = useExternalInboundMutations();
  const [editing, setEditing] = useState<ExternalInbound | null>(null);
  const [open, setOpen] = useState(false);
  const [modal, modalHolder] = Modal.useModal();
  const [messages, messageHolder] = message.useMessage();
  const methods = useForm<ExternalInboundForm>({
    defaultValues: { name: '', uri: '', enable: true },
  });
  function edit(inbound: ExternalInbound | null) {
    setEditing(inbound);
    methods.reset(inbound ?? { name: '', uri: '', enable: true });
    setOpen(true);
  }
  async function submit(values: ExternalInboundForm) {
    const parsed = ExternalInboundFormSchema.safeParse(values);
    if (!parsed.success) {
      messages.error(t(parsed.error.issues[0]?.message ?? 'somethingWentWrong'));
      return;
    }
    const msg = await save({ id: editing?.id, values: parsed.data });
    if (msg?.success) setOpen(false);
  }
  function confirmDelete(inbound: ExternalInbound) {
    modal.confirm({
      title: t('bog.externalCatalog.deleteConfirm', { name: inbound.name }),
      okText: t('delete'),
      cancelText: t('cancel'),
      okButtonProps: { danger: true },
      onOk: async () => {
        const msg = await remove(inbound.id);
        if (!msg?.success) throw new Error(msg?.msg || t('somethingWentWrong'));
      },
    });
  }
  return (
    <>
      {modalHolder}
      {messageHolder}
      <Card
        size="small"
        title={t('bog.externalCatalog.title')}
        extra={
          <Button icon={<PlusOutlined aria-hidden />} onClick={() => edit(null)}>
            {t('bog.externalCatalog.add')}
          </Button>
        }
      >
        <Alert type="info" showIcon title={t('bog.externalCatalog.help')} />
        {query.error ? (
          <Alert
            type="error"
            title={query.error.message}
            action={<Button onClick={() => void query.refetch()}>{t('refresh')}</Button>}
          />
        ) : (
          <Table<ExternalInbound>
            rowKey="id"
            size="small"
            loading={query.isPending}
            dataSource={query.data ?? []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: 480 }}
            columns={[
              { title: t('pages.inbounds.remark'), dataIndex: 'name' },
              {
                title: t('bog.externalCatalog.address'),
                key: 'address',
                render: (_, record) => {
                  try {
                    return new URL(record.uri).host;
                  } catch {
                    return '—';
                  }
                },
              },
              { title: t('protocol'), key: 'protocol', render: () => <Tag>VLESS</Tag> },
              {
                title: t('enable'),
                dataIndex: 'enable',
                render: (enabled: boolean) => (
                  <Tag>
                    {t(enabled ? 'bog.externalCatalog.enabled' : 'bog.externalCatalog.disabled')}
                  </Tag>
                ),
              },
              {
                key: 'actions',
                render: (_, record) => (
                  <Space>
                    <Button
                      type="text"
                      icon={<EditOutlined aria-hidden />}
                      aria-label={t('edit')}
                      onClick={() => edit(record)}
                    />
                    <Button
                      type="text"
                      danger
                      icon={<DeleteOutlined aria-hidden />}
                      aria-label={t('delete')}
                      onClick={() => confirmDelete(record)}
                    />
                  </Space>
                ),
              },
            ]}
          />
        )}
      </Card>
      <Modal
        open={open}
        title={t(editing ? 'bog.externalCatalog.edit' : 'bog.externalCatalog.add')}
        onCancel={() => setOpen(false)}
        onOk={() => void methods.handleSubmit(submit)()}
        confirmLoading={saving}
        okText={t('save')}
        cancelText={t('cancel')}
      >
        <FormProvider {...methods}>
          <Form layout="vertical" component="div">
            <FormField
              name="name"
              label={t('pages.inbounds.remark')}
              rules={{ validate: rhfZodValidate(ExternalInboundFormSchema.shape.name) }}
            >
              <Input maxLength={256} />
            </FormField>
            <FormField
              name="uri"
              label={t('bog.external.uri')}
              rules={{ validate: rhfZodValidate(ExternalInboundFormSchema.shape.uri) }}
            >
              <Input.Password autoComplete="off" />
            </FormField>
            <FormField name="enable" label={t('enable')} valueProp="checked">
              <Switch />
            </FormField>
          </Form>
        </FormProvider>
      </Modal>
    </>
  );
}
