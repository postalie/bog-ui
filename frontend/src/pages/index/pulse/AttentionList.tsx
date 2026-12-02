import { useTranslation } from 'react-i18next';
import { Button } from 'antd';
import { CheckOutlined, CloseOutlined, ExclamationOutlined, InfoOutlined } from '@ant-design/icons';

import type { PulseAction, PulseIssue } from '@/hooks/usePulse';

interface AttentionListProps {
  issues: PulseIssue[];
  busyKey: string | null;
  onAction: (action: PulseAction, key: string) => void;
}

const ICONS = {
  critical: CloseOutlined,
  warning: ExclamationOutlined,
  info: InfoOutlined,
} as const;

export default function AttentionList({ issues, busyKey, onAction }: AttentionListProps) {
  const { t } = useTranslation();
  return (
    <section className="pulse-card pulse-attention">
      <header className="pulse-card-head">
        <h2>
          {t('bog.attention.title')}
          {issues.length > 0 && <span className="pulse-count">{issues.length}</span>}
        </h2>
      </header>
      {issues.length === 0 ? (
        <div className="pulse-attention-empty">
          <span className="pulse-attention-ok">
            <CheckOutlined aria-hidden />
          </span>
          <div>
            <strong>{t('bog.attention.emptyTitle')}</strong>
            <p>{t('bog.attention.emptyBody')}</p>
          </div>
        </div>
      ) : (
        <ul className="pulse-issues">
          {issues.map((issue) => {
            const Icon = ICONS[issue.severity];
            return (
              <li key={issue.key} className={`pulse-issue sev-${issue.severity}`}>
                <span className="pulse-issue-icon">
                  <Icon aria-hidden />
                </span>
                <div className="pulse-issue-text">
                  <strong>{issue.title}</strong>
                  <p>{issue.detail}</p>
                </div>
                {issue.action && issue.actionLabel && (
                  <Button
                    className="pulse-issue-btn"
                    loading={busyKey === issue.key}
                    onClick={() => issue.action && onAction(issue.action, issue.key)}
                  >
                    {issue.actionLabel}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
