import { useState } from 'react';
import type { ReactNode } from 'react';
import { DownOutlined } from '@ant-design/icons';

interface SquadSectionProps {
  title: ReactNode;
  summary?: ReactNode;
  custom?: boolean;
  defaultOpen?: boolean;
  compact?: boolean;
  extra?: ReactNode;
  children: ReactNode;
}

// The body stays mounted while closed so editors keep their state; `inert` keeps it out of tab order.
export default function SquadSection({
  title,
  summary,
  custom = false,
  defaultOpen = custom,
  compact = false,
  extra,
  children,
}: SquadSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`squad-section${open ? ' is-open' : ''}${compact ? ' is-compact' : ''}`}>
      <div className="squad-section-bar">
        <button
          type="button"
          className="squad-section-head"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <span className="squad-section-title">{title}</span>
          {summary !== undefined && (
            <span className={`squad-section-summary${custom ? ' is-custom' : ''}`}>{summary}</span>
          )}
          <DownOutlined aria-hidden className="squad-section-chevron" />
        </button>
        {extra && <div className="squad-section-extra">{extra}</div>}
      </div>
      <div className="squad-section-collapse" inert={!open}>
        <div className="squad-section-clip">
          <div className="squad-section-body">{children}</div>
        </div>
      </div>
    </section>
  );
}
