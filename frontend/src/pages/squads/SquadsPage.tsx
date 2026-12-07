import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { Button, ConfigProvider, Empty, Layout, Modal, Result, Spin, Tooltip, message } from 'antd';
import {
  ApartmentOutlined,
  DeleteOutlined,
  EditOutlined,
  KeyOutlined,
  PlusOutlined,
  SettingOutlined,
  TeamOutlined,
} from '@ant-design/icons';

import { useTheme } from '@/hooks/useTheme';
import { useInboundOptions } from '@/api/queries/useInboundOptions';
import { useHandoutOutbounds } from '@/api/queries/useOutboundTags';
import { useSquadMutations, useSquadsQuery } from '@/api/queries/useSquads';
import type { Squad } from '@/schemas/squad';
import SquadFormDrawer, { inboundMeta } from './SquadFormDrawer';
import { keyConfigChoice, keyTitle } from './squadKeyConfig';
import SquadSettingsDrawer from './SquadSettingsDrawer';
import './SquadsPage.css';

export default function SquadsPage() {
  const { t } = useTranslation();
  const { antdThemeConfig } = useTheme();
  const [messageApi, messageHolder] = message.useMessage();
  const [modal, modalHolder] = Modal.useModal();
  const { squads, fetched, fetchError, loading, refetch } = useSquadsQuery();
  const { data: inboundOptions = [] } = useInboundOptions();
  const { data: handoutOutbounds = [] } = useHandoutOutbounds();
  const outboundByTag = new Map(handoutOutbounds.map((ob) => [ob.tag, ob]));
  const { remove } = useSquadMutations();
  const [editing, setEditing] = useState<Squad | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const detail = squads.find((squad) => String(squad.id) === searchParams.get('id')) ?? null;
  const showSquad = (squad: Squad | null) => setSearchParams(squad ? { id: String(squad.id) } : {});

  const optionById = useMemo(
    () => new Map(inboundOptions.map((option) => [option.id, option])),
    [inboundOptions],
  );

  function openForm(squad: Squad | null) {
    setEditing(squad);
    setFormOpen(true);
  }

  function confirmDelete(squad: Squad) {
    modal.confirm({
      title: t('pages.squads.deleteConfirm', { name: squad.name }),
      okButtonProps: { danger: true },
      okText: t('delete'),
      cancelText: t('cancel'),
      onOk: async () => {
        const msg = await remove(squad.id);
        if (!msg?.success) messageApi.error(msg?.msg || t('somethingWentWrong'));
      },
    });
  }

  return (
    <ConfigProvider theme={antdThemeConfig}>
      {messageHolder}
      {modalHolder}
      <Layout className="squads-page">
        <div className="squads-toolbar">
          <p className="squads-intro">{t('pages.squads.intro')}</p>
          <Button type="primary" icon={<PlusOutlined aria-hidden />} onClick={() => openForm(null)}>
            {t('pages.squads.add')}
          </Button>
        </div>
        <Spin aria-live="off" spinning={!fetched} delay={200} size="large">
          {fetchError ? (
            <Result
              status="error"
              title={t('somethingWentWrong')}
              subTitle={fetchError}
              extra={
                <Button loading={loading} onClick={() => refetch()}>
                  {t('refresh')}
                </Button>
              }
            />
          ) : fetched && squads.length === 0 ? (
            <div className="squads-empty">
              <Empty description={t('pages.squads.empty')} />
            </div>
          ) : (
            <div className="squads-grid">
              {squads.map((squad) => {
                const keyCount = squad.items.filter(
                  (item) => item.type === 'inbound' || item.type === 'external',
                ).length;
                return (
                  <article key={squad.id} className="squad-card">
                    <header className="squad-card-head">
                      <div>
                        <h3 className="squad-card-name bog-display">
                          <button
                            type="button"
                            className="squad-card-link"
                            onClick={() => showSquad(squad)}
                          >
                            {squad.name}
                          </button>
                        </h3>
                        <div className="squad-card-stats">
                          <span>
                            <TeamOutlined aria-hidden />{' '}
                            {t('pages.squads.members', {
                              count: squad.members,
                            })}
                          </span>
                          <span>
                            <KeyOutlined aria-hidden />{' '}
                            {t('pages.squads.keys', { count: keyCount })}
                          </span>
                          <span className={`squad-format is-${squad.subFormat}`}>
                            {squad.subFormat === 'json'
                              ? t('pages.squads.formatJson')
                              : t('pages.squads.formatLinks')}
                          </span>
                        </div>
                      </div>
                      <div className="squad-card-actions">
                        <Button
                          type="text"
                          icon={<SettingOutlined aria-hidden />}
                          aria-label={t('bog.squad.configure')}
                          onClick={() => showSquad(squad)}
                        />
                        <Button
                          type="text"
                          icon={<EditOutlined aria-hidden />}
                          aria-label={t('edit')}
                          onClick={() => openForm(squad)}
                        />
                        <Tooltip
                          title={squad.members > 0 ? t('pages.squads.deleteBlocked') : undefined}
                        >
                          <Button
                            type="text"
                            danger
                            disabled={squad.members > 0}
                            icon={<DeleteOutlined aria-hidden />}
                            aria-label={t('delete')}
                            onClick={() => confirmDelete(squad)}
                          />
                        </Tooltip>
                      </div>
                    </header>
                    <ol className="squad-card-lineup">
                      {squad.items.map((item, index) =>
                        item.type === 'inbound' ? (
                          <li
                            key={`k${item.inboundId}:${item.route}`}
                            className="squad-chip is-key"
                          >
                            <span className="squad-chip-pos bog-num">{index + 1}</span>
                            <span className="squad-chip-title">
                              {keyTitle(
                                t,
                                optionById.get(item.inboundId),
                                item.inboundId,
                                item.route,
                                item.remark,
                              )}
                            </span>
                            <span className="squad-chip-meta">
                              {item.route
                                ? keyConfigChoice(
                                    t,
                                    optionById.get(item.inboundId),
                                    item.inboundId,
                                    item.route,
                                  ).label
                                : inboundMeta(optionById.get(item.inboundId))}
                            </span>
                          </li>
                        ) : item.type === 'route' ? (
                          <li key={`r${index}`} className="squad-chip is-key">
                            <span className="squad-chip-title">
                              {[...item.domains, ...item.ips].join(', ')}
                            </span>
                            <span className="squad-chip-meta">
                              {item.target === 'key' ? `#${item.inboundId}` : item.target}
                            </span>
                          </li>
                        ) : item.type === 'external' ? (
                          <li key={`e${item.inboundId}`} className="squad-chip is-key">
                            <span className="squad-chip-pos bog-num">{index + 1}</span>
                            <span className="squad-chip-title">
                              {item.remark || item.outboundTag}
                            </span>
                            <span className="squad-chip-meta">
                              {outboundByTag.get(item.outboundTag)?.protocol ?? item.outboundTag}
                            </span>
                          </li>
                        ) : (
                          <li key={`b${index}`} className="squad-chip is-balancer">
                            <span className="squad-chip-pos bog-num">{index + 1}</span>
                            <ApartmentOutlined aria-hidden />
                            <span className="squad-chip-title">{item.remark}</span>
                            <span className="squad-chip-meta">
                              {t(
                                `pages.squads.strategy${item.strategy[0].toUpperCase()}${item.strategy.slice(1)}`,
                              )}
                              {' · '}
                              {t('pages.squads.keys', {
                                count: item.inboundIds.length,
                              })}
                            </span>
                          </li>
                        ),
                      )}
                    </ol>
                  </article>
                );
              })}
            </div>
          )}
        </Spin>
        <SquadSettingsDrawer
          squad={detail}
          open={detail !== null}
          onClose={() => showSquad(null)}
          onEditKeys={openForm}
        />
        <SquadFormDrawer open={formOpen} squad={editing} onClose={() => setFormOpen(false)} />
      </Layout>
    </ConfigProvider>
  );
}
