import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input, Switch, Typography } from 'antd';
import { DownOutlined, RightOutlined } from '@ant-design/icons';

import type { InboundOption } from '@/schemas/client';
import type { SquadKeyConfig } from '@/schemas/squad';

const OWN_CONFIG = 0;

interface KeyConfigRow {
  route: number;
  label: string;
  defaultName: string;
}

interface SquadKeyConfigsProps {
  option: InboundOption | undefined;
  title: string;
  value: SquadKeyConfig[];
  onChange: (next: SquadKeyConfig[]) => void;
}

// The configs one squad key hands out: its own and one per UUID route, each switchable and renamable.
export default function SquadKeyConfigs({ option, title, value, onChange }: SquadKeyConfigsProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(value.length > 0);
  const rows: KeyConfigRow[] = [
    { route: OWN_CONFIG, label: t('pages.squads.configOwn'), defaultName: title },
    ...(option?.routeVariants ?? []).map((variant) => ({
      route: variant.route,
      label: `${t('bog.routeVariants.route')} ${variant.route.toString(16).padStart(4, '0')} · ${variant.name}`,
      defaultName: `${title} · ${variant.name}`,
    })),
  ];
  const byRoute = new Map(value.map((config) => [config.route, config]));
  const shown = rows.filter((row) => !byRoute.get(row.route)?.off).length;
  const renamed = rows.filter((row) => byRoute.get(row.route)?.name).length;

  // An entry that neither hides nor renames its config is dropped, so the stored list stays minimal.
  const patch = (route: number, change: Partial<SquadKeyConfig>) => {
    const current = byRoute.get(route) ?? { route, off: false, name: '' };
    const next = { ...current, ...change };
    const others = value.filter((config) => config.route !== route);
    onChange(next.off || next.name.trim() ? [...others, next] : others);
  };

  return (
    <div className="squad-key-configs">
      <Button
        type="link"
        size="small"
        className="squad-key-configs-toggle"
        icon={open ? <DownOutlined aria-hidden /> : <RightOutlined aria-hidden />}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {t('pages.squads.configs', { shown, total: rows.length })}
        {renamed > 0 && ` · ${t('pages.squads.configsRenamed', { count: renamed })}`}
      </Button>
      {open && (
        <>
          {rows.map((row) => {
            const config = byRoute.get(row.route);
            const on = !config?.off;
            return (
              <div key={row.route} className={`squad-key-config${on ? '' : ' is-off'}`}>
                <Switch
                  size="small"
                  checked={on}
                  aria-label={t('pages.squads.configShow', { name: row.label })}
                  onChange={(checked) => patch(row.route, { off: !checked })}
                />
                <span className="squad-key-config-label">{row.label}</span>
                <Input
                  size="small"
                  maxLength={64}
                  disabled={!on}
                  aria-label={t('pages.squads.configName', { name: row.label })}
                  placeholder={row.defaultName}
                  value={config?.name ?? ''}
                  onChange={(event) => patch(row.route, { name: event.target.value })}
                />
              </div>
            );
          })}
          <Typography.Text
            type={shown === 0 ? 'warning' : 'secondary'}
            className="squad-key-configs-help"
          >
            {t(shown === 0 ? 'pages.squads.configsAllOff' : 'pages.squads.configsHelp')}
          </Typography.Text>
        </>
      )}
    </div>
  );
}
