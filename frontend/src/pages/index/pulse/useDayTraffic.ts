import { useQuery } from '@tanstack/react-query';

import { HttpUtil } from '@/utils';

// 1440s buckets × 60 points the server returns = the last 24 hours.
const DAY_BUCKET_SECONDS = 1440;
const REFRESH_MS = 60000;

export interface TrafficPoint {
  t: number;
  down: number;
  up: number;
}

interface RawPoint {
  t: number;
  v: number;
}

async function fetchMetric(metric: string): Promise<RawPoint[]> {
  const msg = await HttpUtil.get<RawPoint[]>(
    `/panel/api/server/history/${metric}/${DAY_BUCKET_SECONDS}`,
    undefined,
    { silent: true },
  );
  if (!msg?.success) throw new Error(msg?.msg || `Failed to fetch ${metric} history`);
  return Array.isArray(msg.obj) ? msg.obj : [];
}

async function fetchDayTraffic(): Promise<TrafficPoint[]> {
  const [down, up] = await Promise.all([fetchMetric('proxyDown'), fetchMetric('proxyUp')]);
  const upByTime = new Map(up.map((p) => [p.t, p.v]));
  return down.map((p) => ({ t: p.t, down: p.v, up: upByTime.get(p.t) ?? 0 }));
}

export function useDayTraffic() {
  return useQuery({
    queryKey: ['server', 'dayTraffic'],
    queryFn: fetchDayTraffic,
    refetchInterval: REFRESH_MS,
    refetchIntervalInBackground: false,
  });
}
