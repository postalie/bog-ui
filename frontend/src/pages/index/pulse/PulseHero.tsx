import { useTranslation } from 'react-i18next';
import { Button } from 'antd';
import { CheckOutlined, CloseOutlined, ExclamationOutlined } from '@ant-design/icons';

import { TimeFormatter } from '@/utils';
import type { Status } from '@/models/status';
import type { NodeRecord } from '@/api/queries/useNodesQuery';
import type { ClientsSummary } from '@/schemas/client';
import type { PulseAction, PulseIssue } from '@/hooks/usePulse';
import { formatCount } from './format';

interface PulseHeroProps {
  status: Status;
  issues: PulseIssue[];
  offlineNodes: NodeRecord[];
  enabledNodes: NodeRecord[];
  summary: ClientsSummary | null;
  busy: boolean;
  onAction: (action: PulseAction) => void;
  onDetails: () => void;
}

type Tone = 'incident' | 'warn' | 'ok';

interface HeroCopy {
  tone: Tone;
  headline: string;
  body: string;
  action?: PulseAction;
  actionLabel?: string;
}

function nodeNames(nodes: NodeRecord[]): string {
  const names = nodes.map((n) => n.name || n.address || `#${n.id}`);
  return names.length > 3 ? `${names.slice(0, 3).join(', ')}…` : names.join(', ');
}

export default function PulseHero({
  status,
  issues,
  offlineNodes,
  enabledNodes,
  summary,
  busy,
  onAction,
  onDetails,
}: PulseHeroProps) {
  const { t } = useTranslation();
  const critical = issues.filter((issue) => issue.severity === 'critical');
  const warnings = issues.filter((issue) => issue.severity === 'warning');
  const online = summary?.onlineCount ?? 0;

  let copy: HeroCopy;
  if (offlineNodes.length > 0) {
    copy = {
      tone: 'incident',
      headline: t('bog.hero.nodesDown', { count: offlineNodes.length }),
      body: t('bog.hero.nodesDownBody', {
        names: nodeNames(offlineNodes),
        up: enabledNodes.length - offlineNodes.length,
        total: enabledNodes.length,
      }),
      action: { kind: 'navigate', to: '/nodes' },
      actionLabel: t('bog.hero.openNodes'),
    };
  } else if (critical.length > 0) {
    const first = critical[0];
    copy = {
      tone: 'incident',
      headline: first.key === 'xray' ? t('bog.hero.xrayDown') : first.title,
      body: first.key === 'xray' ? t('bog.hero.xrayDownBody') : first.detail,
      action: first.action,
      actionLabel: first.key === 'xray' ? t('bog.hero.restartXray') : first.actionLabel,
    };
  } else if (warnings.length > 0) {
    copy = {
      tone: 'warn',
      headline: t('bog.hero.attention'),
      body: warnings.map((w) => w.title).join(' · '),
      action: warnings[0].action,
      actionLabel: warnings[0].actionLabel,
    };
  } else {
    copy = {
      tone: 'ok',
      headline: t('bog.hero.allGood'),
      body: t('bog.hero.allGoodBody', {
        online: formatCount(online),
        version: status.xray.version || '—',
        uptime: TimeFormatter.formatSecond(status.appStats.uptime),
      }),
      action: { kind: 'navigate', to: '/clients' },
      actionLabel: t('bog.hero.openClients'),
    };
  }

  const ChipIcon =
    copy.tone === 'incident'
      ? CloseOutlined
      : copy.tone === 'warn'
        ? ExclamationOutlined
        : CheckOutlined;
  const chip =
    copy.tone === 'incident'
      ? t('bog.hero.chipIncident')
      : copy.tone === 'warn'
        ? t('bog.hero.chipAttention')
        : t('bog.hero.chipOk');

  return (
    <section className={`pulse-hero tone-${copy.tone}`} aria-live="polite">
      <div className="pulse-chip">
        <span className="pulse-chip-icon">
          <ChipIcon aria-hidden />
        </span>
        {chip}
      </div>
      <h1 className="pulse-headline bog-display">{copy.headline}</h1>
      <p className="pulse-body">{copy.body}</p>
      <div className="pulse-actions">
        {copy.action && copy.actionLabel && (
          <Button
            type="primary"
            size="large"
            loading={busy}
            onClick={() => copy.action && onAction(copy.action)}
          >
            {copy.actionLabel}
          </Button>
        )}
        <Button type="text" size="large" className="pulse-more" onClick={onDetails}>
          {t('bog.hero.details')}
        </Button>
      </div>
      <div className="pulse-foot">
        <span>
          <b className="bog-num">{formatCount(summary?.active ?? 0)}</b>
          {t('bog.hero.activeClients')}
        </span>
        <span className="pulse-foot-sep" aria-hidden>
          ·
        </span>
        <span>
          <b className="bog-num">{formatCount(summary?.expiringCount ?? 0)}</b>
          {t('bog.hero.expiringSoon')}
        </span>
      </div>
    </section>
  );
}
