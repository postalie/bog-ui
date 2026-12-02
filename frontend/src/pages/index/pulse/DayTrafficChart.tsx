import { useId, useMemo, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { useTranslation } from 'react-i18next';

import type { TrafficPoint } from './useDayTraffic';
import { bitrateText } from './format';

const W = 640;
const H = 220;
const PAD_TOP = 14;
const PAD_BOTTOM = 30;

function timeLabel(seconds: number): string {
  return new Date(seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Catmull-Rom → cubic Bézier, so the area reads as a calm curve instead of a zigzag. */
function smoothPath(points: { x: number; y: number }[]): string {
  if (points.length < 2) return '';
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${c1x},${c1y} ${c2x},${c2y} ${p2.x},${p2.y}`;
  }
  return d;
}

export default function DayTrafficChart({ data }: { data: TrafficPoint[] }) {
  const { t } = useTranslation();
  const gradientId = useId();
  const [hover, setHover] = useState<number | null>(null);

  const geometry = useMemo(() => {
    if (data.length < 2) return null;
    const max = Math.max(1, ...data.map((p) => Math.max(p.down, p.up))) * 1.12;
    const plotH = H - PAD_TOP - PAD_BOTTOM;
    const x = (i: number) => (i / (data.length - 1)) * W;
    const y = (v: number) => PAD_TOP + plotH - (v / max) * plotH;
    const down = data.map((p, i) => ({ x: x(i), y: y(p.down) }));
    const up = data.map((p, i) => ({ x: x(i), y: y(p.up) }));
    const downLine = smoothPath(down);
    const area = `${downLine} L${W},${PAD_TOP + plotH} L0,${PAD_TOP + plotH} Z`;
    const ticks = [0.12, 0.37, 0.62, 0.87].map((f) => {
      const index = Math.round(f * (data.length - 1));
      return { x: x(index), label: timeLabel(data[index].t) };
    });
    return { down, downLine, upLine: smoothPath(up), area, ticks, baseY: PAD_TOP + plotH };
  }, [data]);

  if (!geometry) {
    return <div className="pulse-chart-empty">{t('bog.traffic.collecting')}</div>;
  }

  const onMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    setHover(Math.max(0, Math.min(data.length - 1, Math.round(ratio * (data.length - 1)))));
  };

  const hovered = hover === null ? null : data[hover];
  const hoverPoint = hover === null ? null : geometry.down[hover];

  return (
    <div className="pulse-chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={t('bog.traffic.title')}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--bog-accent)" stopOpacity="0.55" />
            <stop offset="100%" stopColor="var(--bog-accent)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <line x1="0" x2={W} y1={geometry.baseY} y2={geometry.baseY} className="pulse-chart-axis" />
        <path d={geometry.area} fill={`url(#${gradientId})`} />
        <path d={geometry.upLine} className="pulse-chart-up" vectorEffect="non-scaling-stroke" />
        <path
          d={geometry.downLine}
          className="pulse-chart-down"
          vectorEffect="non-scaling-stroke"
        />
        {hoverPoint && (
          <line
            x1={hoverPoint.x}
            x2={hoverPoint.x}
            y1={PAD_TOP}
            y2={geometry.baseY}
            className="pulse-chart-cursor"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <div className="pulse-chart-ticks" aria-hidden>
        {geometry.ticks.map((tick, index) => (
          <span key={index} style={{ left: `${(tick.x / W) * 100}%` }}>
            {tick.label}
          </span>
        ))}
      </div>
      {hovered && hoverPoint && (
        <div
          className="pulse-chart-tip"
          style={{ left: `${(hoverPoint.x / W) * 100}%`, top: `${(hoverPoint.y / H) * 100}%` }}
        >
          <strong>{timeLabel(hovered.t)}</strong>
          <span>↓ {bitrateText(hovered.down)}</span>
          <span>↑ {bitrateText(hovered.up)}</span>
        </div>
      )}
    </div>
  );
}
