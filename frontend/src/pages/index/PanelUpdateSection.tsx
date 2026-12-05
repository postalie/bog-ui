import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Empty, Modal, Segmented, Spin, Tag, message } from 'antd';
import { CloudDownloadOutlined, GithubOutlined } from '@ant-design/icons';

import { HttpUtil } from '@/utils';
import { parseMsg } from '@/utils/zodValidate';
import {
  PanelUpdateInfoSchema,
  PanelUpdateStatusSchema,
  type PanelRelease,
  type PanelUpdateInfo,
} from '@/schemas/panel-update';

interface BusyEvent {
  busy: boolean;
  tip?: string;
}

interface PanelUpdateSectionProps {
  active: boolean;
  onBusy: (e: BusyEvent) => void;
  onClose: () => void;
}

type Channel = 'release' | 'dev';

const POLL_MS = 3000;
const POLL_LIMIT_MS = 15 * 60 * 1000;
const DEV_TAG = 'dev-latest';

function sameVersion(release: PanelRelease, info: PanelUpdateInfo): boolean {
  if (release.tag === DEV_TAG) {
    return (
      info.currentCommit !== '' &&
      release.commit !== '' &&
      info.currentCommit.startsWith(release.commit)
    );
  }
  return info.currentCommit === '' && release.tag.replace(/^v/, '') === info.current;
}

// Waits out the update: the panel goes away while update.sh replaces it, then reports the run.
async function waitForUpdate(runId: string): Promise<{ state: string; exitCode: number }> {
  const deadline = Date.now() + POLL_LIMIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
    const raw = await HttpUtil.get(
      '/panel/api/server/panelUpdateStatus',
      { runId },
      { silent: true },
    );
    const msg = parseMsg(raw, PanelUpdateStatusSchema, 'server/panelUpdateStatus');
    if (msg.success && msg.obj && (msg.obj.state === 'success' || msg.obj.state === 'failed')) {
      return { state: msg.obj.state, exitCode: msg.obj.exitCode };
    }
  }
  return { state: 'timeout', exitCode: 0 };
}

export default function PanelUpdateSection({ active, onBusy, onClose }: PanelUpdateSectionProps) {
  const { t } = useTranslation();
  const [modal, modalHolder] = Modal.useModal();
  const [messageApi, messageHolder] = message.useMessage();
  const [info, setInfo] = useState<PanelUpdateInfo | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [channel, setChannel] = useState<Channel>('release');
  const [wasActive, setWasActive] = useState(false);

  if (active !== wasActive) {
    setWasActive(active);
    if (active) setLoading(true);
  }

  useEffect(() => {
    if (!active) return;
    let closed = false;
    void (async () => {
      const raw = await HttpUtil.get('/panel/api/server/panelReleases', undefined, {
        silent: true,
      });
      if (closed) return;
      const msg = parseMsg(raw, PanelUpdateInfoSchema, 'server/panelReleases');
      if (msg.success && msg.obj) {
        setInfo(msg.obj);
        setError('');
        if (msg.obj.currentCommit !== '') setChannel('dev');
      } else {
        setError(msg.msg || t('pages.index.panelReleasesFailed'));
      }
      setLoading(false);
    })();
    return () => {
      closed = true;
    };
  }, [active, t]);

  function install(release: PanelRelease) {
    modal.confirm({
      title: t('pages.index.panelUpdateConfirm', {
        tag: release.tag === DEV_TAG ? release.name : release.tag,
      }),
      content: t('pages.index.panelUpdateConfirmDesc'),
      okText: t('confirm'),
      cancelText: t('cancel'),
      onOk: async () => {
        const raw = await HttpUtil.post('/panel/api/server/updatePanel', { tag: release.tag });
        const runId = raw?.success
          ? String((raw.obj as { runId?: unknown } | null)?.runId ?? '')
          : '';
        if (!runId) return;
        onClose();
        onBusy({ busy: true, tip: t('pages.index.panelUpdating') });
        const result = await waitForUpdate(runId);
        if (result.state === 'success') {
          window.location.reload();
          return;
        }
        onBusy({ busy: false });
        messageApi.error(
          result.state === 'timeout'
            ? t('pages.index.panelUpdateTimeout')
            : t('pages.index.panelUpdateFailed', { code: result.exitCode }),
        );
      },
    });
  }

  const releases = (info?.releases ?? []).filter((r) =>
    channel === 'dev' ? r.tag === DEV_TAG : r.tag !== DEV_TAG && !r.prerelease,
  );
  const runningLabel = info
    ? info.currentCommit
      ? `dev · ${info.currentCommit}`
      : `v${info.current}`
    : '';

  return (
    <Spin aria-live="off" spinning={loading}>
      {modalHolder}
      {messageHolder}
      <div className="panel-update">
        {error && <Alert type="error" showIcon className="mb-12" title={error} />}
        {info && (
          <>
            <div className="panel-update-head">
              <span>
                {t('pages.index.panelRunning')} <Tag color="blue">{runningLabel}</Tag>
              </span>
              <a href={`https://github.com/${info.repo}/releases`} target="_blank" rel="noreferrer">
                <GithubOutlined aria-hidden /> {info.repo}
              </a>
            </div>
            {!info.canUpdate && (
              <Alert
                type="info"
                showIcon
                className="mb-12"
                title={t('pages.index.panelCannotUpdate', { reason: info.reason ?? '' })}
              />
            )}
            <Segmented
              block
              className="mb-12"
              value={channel}
              onChange={(value) => setChannel(value as Channel)}
              options={[
                { value: 'release', label: t('pages.index.panelChannelRelease') },
                { value: 'dev', label: t('pages.index.panelChannelDev') },
              ]}
            />
            {channel === 'dev' && (
              <p className="panel-update-hint">{t('pages.index.panelDevHint')}</p>
            )}
            {releases.length === 0 ? (
              <Empty description={t('pages.index.panelNoReleases')} />
            ) : (
              <div className="version-list">
                {releases.map((release) => {
                  const current = sameVersion(release, info);
                  return (
                    <div key={release.tag} className="version-list-item panel-release">
                      <span className="panel-release-name">
                        <Tag color={release.tag === DEV_TAG ? 'orange' : 'purple'}>
                          {release.tag === DEV_TAG ? release.commit || DEV_TAG : release.tag}
                        </Tag>
                        {release.publishedAt > 0 && (
                          <span className="panel-release-date">
                            {new Date(release.publishedAt * 1000).toLocaleDateString()}
                          </span>
                        )}
                      </span>
                      {current ? (
                        <Tag color="green">{t('pages.index.panelCurrent')}</Tag>
                      ) : (
                        <Button
                          size="small"
                          icon={<CloudDownloadOutlined aria-hidden />}
                          disabled={!info.canUpdate}
                          onClick={() => install(release)}
                        >
                          {t('pages.index.panelInstall')}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </Spin>
  );
}
