import { lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Button, ConfigProvider, Layout, Modal, Result, Spin, message } from 'antd';
import { CopyOutlined, CloudDownloadOutlined } from '@ant-design/icons';

import { HttpUtil, ClipboardManager, FileManager } from '@/utils';
import { useTheme } from '@/hooks/useTheme';
import { usePulse } from '@/hooks/usePulse';
import type { PulseAction } from '@/hooks/usePulse';
import { useNodeMutations } from '@/api/queries/useNodeMutations';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { LazyMount } from '@/components/utility';
import { setMessageInstance } from '@/utils/messageBus';
import PulseHero from './pulse/PulseHero';
import PulseGlobe from './pulse/PulseGlobe';
import type { GlobeNode } from './pulse/PulseGlobe';
import AttentionList from './pulse/AttentionList';
import DayTrafficChart from './pulse/DayTrafficChart';
import SystemDeck from './pulse/SystemDeck';
import { useDayTraffic } from './pulse/useDayTraffic';
import { bitrateText, formatBitrate, formatCount } from './pulse/format';
const JsonEditor = lazy(() => import('@/components/form/JsonEditor'));
const LogModal = lazy(() => import('./LogModal'));
const BackupModal = lazy(() => import('./BackupModal'));
const SystemHistoryModal = lazy(() => import('./SystemHistoryModal'));
const XrayMetricsModal = lazy(() => import('./XrayMetricsModal'));
const XrayLogModal = lazy(() => import('./XrayLogModal'));
const AmneziaWGLogModal = lazy(() => import('./AmneziaWGLogModal'));
const VersionModal = lazy(() => import('./VersionModal'));
import './IndexPage.css';

export default function IndexPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isDark, isUltra, antdThemeConfig } = useTheme();
  const pulse = usePulse();
  const { status, fetched, fetchError, refresh } = pulse;
  const nodeMutations = useNodeMutations();
  const dayTraffic = useDayTraffic();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const { isMobile } = useMediaQuery();
  const [messageApi, messageContextHolder] = message.useMessage();
  useEffect(() => {
    setMessageInstance(messageApi);
  }, [messageApi]);

  const [accessLogEnable, setAccessLogEnable] = useState(false);

  const basePath = window.X_UI_BASE_PATH || '';

  const [logsOpen, setLogsOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [sysHistoryOpen, setSysHistoryOpen] = useState(false);
  const [xrayMetricsOpen, setXrayMetricsOpen] = useState(false);
  const [xrayLogsOpen, setXrayLogsOpen] = useState(false);
  const [amneziawgLogsOpen, setAmneziawgLogsOpen] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [configTextOpen, setConfigTextOpen] = useState(false);
  const [configText, setConfigText] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingTip, setLoadingTip] = useState(t('loading'));

  useEffect(() => {
    HttpUtil.post<{ accessLogEnable?: boolean }>('/panel/api/setting/defaultSettings').then(
      (msg) => {
        if (msg?.success && msg.obj) setAccessLogEnable(!!msg.obj.accessLogEnable);
      },
    );
  }, []);

  const displayVersion = window.X_UI_CUR_VER || '?';

  const setBusy = useCallback(({ busy, tip }: { busy: boolean; tip?: string }) => {
    setLoading(busy);
    if (tip) setLoadingTip(tip);
  }, []);

  const stopXray = useCallback(async () => {
    await HttpUtil.post('/panel/api/server/stopXrayService');
    await refresh();
  }, [refresh]);

  const restartXray = useCallback(async () => {
    await HttpUtil.post('/panel/api/server/restartXrayService');
    await refresh();
  }, [refresh]);

  async function openConfig() {
    setLoading(true);
    try {
      const msg = await HttpUtil.get('/panel/api/server/getConfigJson');
      if (!msg?.success) return;
      setConfigText(JSON.stringify(msg.obj, null, 2));
      setConfigTextOpen(true);
    } finally {
      setLoading(false);
    }
  }

  async function copyConfig() {
    const ok = await ClipboardManager.copyText(configText || '');
    if (ok) messageApi.success(t('copied'));
  }

  function downloadConfig() {
    FileManager.downloadTextFile(configText, 'config.json');
  }

  const pageClass = `index-page ${isDark ? 'is-dark' : ''} ${isUltra ? 'is-ultra' : ''}`.trim();

  const runAction = useCallback(
    async (action: PulseAction, key: string) => {
      if (action.kind === 'navigate') {
        navigate(action.to);
        return;
      }
      setBusyKey(key);
      try {
        if (action.kind === 'restartXray') {
          await restartXray();
        } else if (action.kind === 'openFirewallPort') {
          const msg = await HttpUtil.post(
            '/panel/api/server/firewall/allow',
            { port: action.port, proto: action.proto },
            { headers: { 'Content-Type': 'application/json' } },
          );
          if (msg?.success) await refresh();
        } else {
          const msg = await nodeMutations.restart(action.nodeId, 'xray');
          if (msg?.success) messageApi.success(t('bog.pulse.restartSent'));
          else if (msg?.msg) messageApi.error(msg.msg);
        }
      } finally {
        setBusyKey(null);
      }
    },
    [navigate, restartXray, refresh, nodeMutations, messageApi, t],
  );

  const globeNodes = useMemo<GlobeNode[]>(
    () =>
      pulse.enabledNodes.map((node) => ({
        id: node.guid || String(node.id),
        label: node.name || node.address || `#${node.id}`,
        online: node.status !== 'offline',
        country: node.country,
      })),
    [pulse.enabledNodes],
  );

  const onlineNow = pulse.summary?.onlineCount ?? 0;
  // Client traffic, not the host NIC: SSH, nginx and the panel itself move bytes with nobody online.
  const down = formatBitrate(status.proxyIO.down);
  const up = formatBitrate(status.proxyIO.up);
  const trafficNow = status.proxyIO.down + status.proxyIO.up;

  return (
    <ConfigProvider theme={antdThemeConfig}>
      {messageContextHolder}
      <Layout className={pageClass}>
        <Layout className="content-shell">
          <Layout.Content className="content-area">
            <Spin
              aria-live="off"
              spinning={loading || !fetched}
              delay={200}
              description={loading ? loadingTip : t('loading')}
              size="large"
            >
              {!fetched ? (
                <div className="loading-spacer" />
              ) : fetchError ? (
                <Result
                  status="error"
                  title={t('somethingWentWrong')}
                  subTitle={fetchError}
                  extra={
                    <Button type="primary" onClick={refresh}>
                      {t('refresh')}
                    </Button>
                  }
                />
              ) : (
                <div className="pulse-page">
                  <div className="pulse-top">
                    <PulseHero
                      status={status}
                      issues={pulse.issues}
                      offlineNodes={pulse.offlineNodes}
                      enabledNodes={pulse.enabledNodes}
                      summary={pulse.summary}
                      busy={busyKey === 'hero'}
                      onAction={(action) => runAction(action, 'hero')}
                      onDetails={() => setSysHistoryOpen(true)}
                    />
                    <section className="pulse-live" aria-label={t('bog.live.title')}>
                      <PulseGlobe
                        nodes={globeNodes}
                        clients={onlineNow}
                        hubCountry={status.country}
                        isDark={isDark}
                      />
                      <div className="pulse-live-stats">
                        <div className="pulse-live-number bog-display">
                          {formatCount(onlineNow)}
                        </div>
                        <div className="pulse-live-label">{t('bog.live.onlineNow')}</div>
                        <div className="pulse-live-rates">
                          <span>
                            <i aria-hidden>↓</i>
                            <b>{down.value}</b> {down.unit}
                          </span>
                          <span>
                            <i aria-hidden>↑</i>
                            <b>{up.value}</b> {up.unit}
                          </span>
                        </div>
                      </div>
                      {pulse.enabledNodes.length > 0 && (
                        <div className="pulse-live-nodes">
                          {t('bog.live.nodes', {
                            up: pulse.enabledNodes.length - pulse.offlineNodes.length,
                            total: pulse.enabledNodes.length,
                          })}
                        </div>
                      )}
                    </section>
                  </div>

                  <div className="pulse-row">
                    <AttentionList issues={pulse.issues} busyKey={busyKey} onAction={runAction} />
                    <section className="pulse-card pulse-traffic">
                      <header className="pulse-card-head">
                        <h2>{t('bog.traffic.title')}</h2>
                        <span className="pulse-card-meta">
                          {t('bog.traffic.now')} <b>{bitrateText(trafficNow)}</b>
                        </span>
                      </header>
                      <DayTrafficChart data={dayTraffic.data ?? []} />
                      <div className="pulse-traffic-legend">
                        <span className="is-down">{t('bog.traffic.download')}</span>
                        <span className="is-up">{t('bog.traffic.upload')}</span>
                      </div>
                    </section>
                  </div>

                  <SystemDeck
                    status={status}
                    panelVersion={displayVersion}
                    accessLogEnable={accessLogEnable}
                    onRestartXray={() => runAction({ kind: 'restartXray' }, 'deck')}
                    onStopXray={stopXray}
                    onOpenLogs={() => setLogsOpen(true)}
                    onOpenXrayLogs={() => setXrayLogsOpen(true)}
                    onOpenAmneziaWGLogs={() => setAmneziawgLogsOpen(true)}
                    onOpenConfig={openConfig}
                    onOpenBackup={() => setBackupOpen(true)}
                    onOpenHistory={() => setSysHistoryOpen(true)}
                    onOpenXrayMetrics={() => setXrayMetricsOpen(true)}
                    onOpenVersion={() => setVersionOpen(true)}
                  />
                </div>
              )}
            </Spin>
          </Layout.Content>
        </Layout>

        <LazyMount when={logsOpen}>
          <LogModal open={logsOpen} onClose={() => setLogsOpen(false)} />
        </LazyMount>
        <LazyMount when={backupOpen}>
          <BackupModal
            open={backupOpen}
            basePath={basePath}
            onClose={() => setBackupOpen(false)}
            onBusy={setBusy}
          />
        </LazyMount>
        <LazyMount when={sysHistoryOpen}>
          <SystemHistoryModal
            open={sysHistoryOpen}
            status={status}
            onClose={() => setSysHistoryOpen(false)}
          />
        </LazyMount>
        <LazyMount when={xrayMetricsOpen}>
          <XrayMetricsModal open={xrayMetricsOpen} onClose={() => setXrayMetricsOpen(false)} />
        </LazyMount>
        <LazyMount when={xrayLogsOpen}>
          <XrayLogModal open={xrayLogsOpen} onClose={() => setXrayLogsOpen(false)} />
        </LazyMount>
        <LazyMount when={amneziawgLogsOpen}>
          <AmneziaWGLogModal open={amneziawgLogsOpen} onClose={() => setAmneziawgLogsOpen(false)} />
        </LazyMount>
        <LazyMount when={versionOpen}>
          <VersionModal
            open={versionOpen}
            status={status}
            onClose={() => setVersionOpen(false)}
            onBusy={setBusy}
          />
        </LazyMount>

        <LazyMount when={configTextOpen}>
          <Modal
            open={configTextOpen}
            title={t('pages.index.config')}
            width={isMobile ? '100%' : 900}
            style={isMobile ? { top: 20, maxWidth: 'calc(100vw - 16px)' } : { top: 20 }}
            onCancel={() => setConfigTextOpen(false)}
            footer={[
              <Button
                key="download"
                onClick={downloadConfig}
                size={isMobile ? 'small' : 'middle'}
                icon={<CloudDownloadOutlined aria-hidden />}
              >
                {isMobile ? 'Download' : 'config.json'}
              </Button>,
              <Button
                key="copy"
                type="primary"
                onClick={copyConfig}
                size={isMobile ? 'small' : 'middle'}
                icon={<CopyOutlined aria-hidden />}
              >
                Copy
              </Button>,
            ]}
          >
            <JsonEditor
              value={configText}
              onChange={setConfigText}
              minHeight={isMobile ? '300px' : 'calc(100vh - 220px)'}
              maxHeight={isMobile ? '70vh' : 'calc(100vh - 220px)'}
              readOnly
            />
          </Modal>
        </LazyMount>
      </Layout>
    </ConfigProvider>
  );
}
