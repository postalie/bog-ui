import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Popconfirm, Tooltip } from 'antd';
import {
  CodeOutlined,
  DatabaseOutlined,
  FileTextOutlined,
  LineChartOutlined,
  PoweroffOutlined,
  ReloadOutlined,
  SwapOutlined,
} from '@ant-design/icons';

import { CPUFormatter, SizeFormatter, TimeFormatter } from '@/utils';
import { USAGE_CRIT_PERCENT, USAGE_WARN_PERCENT } from '@/models/status';
import type { Status } from '@/models/status';
import { formatPanelVersion } from '@/lib/panel-version';

interface SystemDeckProps {
  status: Status;
  panelVersion: string;
  accessLogEnable: boolean;
  onRestartXray: () => void;
  onStopXray: () => void;
  onOpenLogs: () => void;
  onOpenXrayLogs: () => void;
  onOpenAmneziaWGLogs: () => void;
  onOpenConfig: () => void;
  onOpenBackup: () => void;
  onOpenHistory: () => void;
  onOpenXrayMetrics: () => void;
  onOpenVersion: () => void;
}

function meterTone(percent: number): string {
  if (percent >= USAGE_CRIT_PERCENT) return 'is-crit';
  if (percent >= USAGE_WARN_PERCENT) return 'is-warn';
  return '';
}

function Meter({
  label,
  percent,
  detail,
  available = true,
}: {
  label: string;
  percent: number;
  detail: string;
  available?: boolean;
}) {
  const value = available ? Math.max(0, Math.min(100, percent)) : 0;
  return (
    <div className={`deck-meter ${available ? meterTone(value) : 'is-off'}`}>
      <div className="deck-meter-top">
        <span className="deck-meter-label">{label}</span>
        <span className="deck-meter-value bog-num">{available ? `${value.toFixed(0)}%` : '—'}</span>
      </div>
      <div className="deck-meter-track" role="presentation">
        <span style={{ width: `${value}%` }} />
      </div>
      <span className="deck-meter-detail">{detail}</span>
    </div>
  );
}

function Tool({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) {
  return (
    <button type="button" className="deck-tool" onClick={onClick}>
      {icon}
      <span>{label}</span>
    </button>
  );
}

export default function SystemDeck(props: SystemDeckProps) {
  const { t } = useTranslation();
  const { status } = props;
  const running = status.xray.state === 'running';
  const cpuDetail =
    status.resourceScope === 'container'
      ? `${status.logicalPro} vCPU`
      : `${CPUFormatter.cpuCoreFormat(status.cpuCores)} · ${CPUFormatter.cpuSpeedFormat(status.cpuSpeedMhz)}`;

  return (
    <section className="pulse-card pulse-deck">
      <header className="pulse-card-head">
        <h2>{t('bog.system.title')}</h2>
        <span className="pulse-card-meta">
          {t('pages.index.uptime')} {TimeFormatter.formatSecond(status.uptime)}
        </span>
      </header>

      <div className="deck-grid">
        <div className="deck-meters">
          <Meter
            label={t('pages.index.cpu')}
            percent={status.cpu.percent}
            detail={cpuDetail}
            available={status.metricAvailable('cpu')}
          />
          <Meter
            label={t('pages.index.memory')}
            percent={status.mem.percent}
            detail={`${SizeFormatter.sizeFormat(status.mem.current)} / ${SizeFormatter.sizeFormat(status.mem.total)}`}
          />
          <Meter
            label={t('pages.index.swap')}
            percent={status.swap.percent}
            detail={`${SizeFormatter.sizeFormat(status.swap.current)} / ${SizeFormatter.sizeFormat(status.swap.total)}`}
            available={status.metricAvailable('swap')}
          />
          <Meter
            label={t('pages.index.storage')}
            percent={status.disk.percent}
            detail={`${SizeFormatter.sizeFormat(status.disk.current)} / ${SizeFormatter.sizeFormat(status.disk.total)}`}
          />
        </div>

        <div className="deck-core">
          <div className="deck-core-head">
            <span className={`deck-dot ${running ? 'is-on' : 'is-off'}`} aria-hidden />
            <div>
              <strong>
                Xray{' '}
                {status.xray.version && status.xray.version !== 'Unknown'
                  ? status.xray.version
                  : ''}
              </strong>
              <span>{running ? t('bog.system.coreRunning') : t('bog.system.coreStopped')}</span>
            </div>
          </div>
          <div className="deck-core-actions">
            <Button icon={<ReloadOutlined aria-hidden />} onClick={props.onRestartXray}>
              {t('bog.pulse.restart')}
            </Button>
            <Popconfirm
              title={t('pages.index.stopXrayConfirmTitle')}
              description={t('pages.index.stopXrayConfirmContent')}
              okText={t('pages.index.stopXrayConfirmOk')}
              cancelText={t('cancel')}
              okButtonProps={{ danger: true }}
              onConfirm={props.onStopXray}
              disabled={!running}
            >
              <Tooltip title={running ? '' : t('pages.index.stopXrayDisabledHint')}>
                <Button icon={<PoweroffOutlined aria-hidden />} disabled={!running} danger>
                  {t('pages.index.stopXray')}
                </Button>
              </Tooltip>
            </Popconfirm>
          </div>
          <div className="deck-core-meta">
            <span>
              {t('pages.index.panel')} {formatPanelVersion(props.panelVersion)}
            </span>
            <span>
              {t('pages.index.threads')} {status.appStats.threads}
            </span>
            <span>
              TCP {status.tcpCount} · UDP {status.udpCount}
            </span>
          </div>
        </div>
      </div>

      <div className="deck-tools">
        <Tool
          icon={<FileTextOutlined aria-hidden />}
          label={t('pages.index.logs')}
          onClick={props.onOpenLogs}
        />
        {props.accessLogEnable && (
          <Tool
            icon={<FileTextOutlined aria-hidden />}
            label={t('pages.index.accessLogs')}
            onClick={props.onOpenXrayLogs}
          />
        )}
        {status.amneziawg.configured && (
          <Tool
            icon={<FileTextOutlined aria-hidden />}
            label={t('pages.index.amneziawgLogs')}
            onClick={props.onOpenAmneziaWGLogs}
          />
        )}
        <Tool
          icon={<CodeOutlined aria-hidden />}
          label={t('pages.index.config')}
          onClick={props.onOpenConfig}
        />
        <Tool
          icon={<LineChartOutlined aria-hidden />}
          label={t('pages.index.systemHistoryTitle')}
          onClick={props.onOpenHistory}
        />
        <Tool
          icon={<LineChartOutlined aria-hidden />}
          label={t('pages.index.xrayMetricsTitle')}
          onClick={props.onOpenXrayMetrics}
        />
        <Tool
          icon={<DatabaseOutlined aria-hidden />}
          label={t('pages.index.backupTitle')}
          onClick={props.onOpenBackup}
        />
        <Tool
          icon={<SwapOutlined aria-hidden />}
          label={t('pages.index.updatesTitle')}
          onClick={props.onOpenVersion}
        />
      </div>
    </section>
  );
}
