import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Empty, Modal, Segmented, Spin, Tag } from 'antd';
import { CloudDownloadOutlined } from '@ant-design/icons';

import { HttpUtil } from '@/utils';
import { parseMsg } from '@/utils/zodValidate';
import type { NodeRecord } from '@/api/queries/useNodesQuery';
import {
  PanelUpdateStatusSchema,
  type PanelRelease,
  type PanelUpdateInfo,
} from '@/schemas/panel-update';
import {
  DEV_RELEASE_TAG,
  channelOf,
  releaseLabel,
  runsRelease,
  type UpdateChannel,
} from '@/lib/nodes/panel-version';

interface NodeUpdateModalProps {
  node: NodeRecord | null;
  info: PanelUpdateInfo | undefined;
  loading: boolean;
  onClose: () => void;
  onDone: (ok: boolean, text: string) => void;
}

const POLL_MS = 3000;
const POLL_LIMIT_MS = 15 * 60 * 1000;

type Phase = { kind: 'idle' } | { kind: 'running'; tag: string } | { kind: 'failed'; text: string };

// Polls the node through the master; requests fail while the node restarts, which is expected.
async function waitForNode(
  nodeId: number,
  runId: string,
): Promise<{ state: string; exitCode: number }> {
  const deadline = Date.now() + POLL_LIMIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, POLL_MS));
    const raw = await HttpUtil.get(
      `/panel/api/nodes/panelUpdateStatus/${nodeId}`,
      { runId },
      { silent: true },
    );
    const msg = parseMsg(raw, PanelUpdateStatusSchema, 'nodes/panelUpdateStatus');
    if (msg.success && msg.obj && (msg.obj.state === 'success' || msg.obj.state === 'failed')) {
      return { state: msg.obj.state, exitCode: msg.obj.exitCode };
    }
  }
  return { state: 'timeout', exitCode: 0 };
}

export default function NodeUpdateModal({
  node,
  info,
  loading,
  onClose,
  onDone,
}: NodeUpdateModalProps) {
  const { t } = useTranslation();
  const [channel, setChannel] = useState<UpdateChannel>('release');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [shownFor, setShownFor] = useState<number | null>(null);

  if ((node?.id ?? null) !== shownFor) {
    setShownFor(node?.id ?? null);
    setChannel(channelOf(node?.panelVersion));
    setPhase({ kind: 'idle' });
  }

  async function install(release: PanelRelease) {
    if (!node) return;
    setPhase({ kind: 'running', tag: releaseLabel(release) });
    const raw = await HttpUtil.post(
      `/panel/api/nodes/updatePanel/${node.id}`,
      { tag: release.tag },
      { silent: true },
    );
    const runId = raw?.success ? String((raw.obj as { runId?: unknown } | null)?.runId ?? '') : '';
    if (!runId) {
      setPhase({ kind: 'failed', text: raw?.msg || t('pages.nodes.updateFailed', { code: 1 }) });
      return;
    }
    const result = await waitForNode(node.id, runId);
    if (result.state === 'success') {
      onDone(
        true,
        t('pages.nodes.updateDone', { name: node.name, version: releaseLabel(release) }),
      );
      return;
    }
    setPhase({
      kind: 'failed',
      text:
        result.state === 'timeout'
          ? t('pages.index.panelUpdateTimeout')
          : t('pages.nodes.updateFailed', { code: result.exitCode }),
    });
  }

  const releases = (info?.releases ?? []).filter((r) =>
    channel === 'dev' ? r.tag === DEV_RELEASE_TAG : r.tag !== DEV_RELEASE_TAG && !r.prerelease,
  );
  const running = phase.kind === 'running';

  return (
    <Modal
      open={node !== null}
      title={t('pages.nodes.updatePanelTitle', { name: node?.name ?? '' })}
      footer={null}
      mask={{ closable: !running }}
      closable={!running}
      onCancel={() => !running && onClose()}
    >
      <Spin spinning={loading} aria-live="off">
        <div className="node-update">
          <p>
            {t('pages.index.panelRunning')} <Tag color="blue">{node?.panelVersion || '-'}</Tag>
          </p>
          {running ? (
            <Alert type="info" showIcon title={t('pages.nodes.updating', { version: phase.tag })} />
          ) : (
            <>
              {phase.kind === 'failed' && (
                <Alert type="error" showIcon className="mb-12" title={phase.text} />
              )}
              <Segmented
                block
                className="mb-12"
                value={channel}
                onChange={(value) => setChannel(value as UpdateChannel)}
                options={[
                  { value: 'release', label: t('pages.index.panelChannelRelease') },
                  { value: 'dev', label: t('pages.index.panelChannelDev') },
                ]}
              />
              {releases.length === 0 ? (
                <Empty description={t('pages.index.panelNoReleases')} />
              ) : (
                <div className="node-update-list">
                  {releases.map((release) => {
                    const current = runsRelease(node?.panelVersion, release);
                    return (
                      <div key={release.tag} className="node-update-item">
                        <span>
                          <Tag color={release.tag === DEV_RELEASE_TAG ? 'orange' : 'purple'}>
                            {releaseLabel(release)}
                          </Tag>
                          {release.publishedAt > 0 && (
                            <span className="hint">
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
                            onClick={() => void install(release)}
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
    </Modal>
  );
}
