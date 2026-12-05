import { useQuery } from '@tanstack/react-query';

import { HttpUtil } from '@/utils';
import { keys } from '@/api/queryKeys';
import { parseMsg } from '@/utils/zodValidate';
import { PanelUpdateInfoSchema, type PanelUpdateInfo } from '@/schemas/panel-update';

// The panel builds published on GitHub; one fetch serves the update dialogs and version badges.
export function usePanelReleases(enabled = true) {
  return useQuery<PanelUpdateInfo>({
    queryKey: keys.server.panelReleases(),
    queryFn: async () => {
      const raw = await HttpUtil.get('/panel/api/server/panelReleases', undefined, {
        silent: true,
      });
      const msg = parseMsg(raw, PanelUpdateInfoSchema, 'server/panelReleases');
      if (!msg.success || !msg.obj) throw new Error(msg.msg || 'panelReleases');
      return msg.obj;
    },
    enabled,
    staleTime: 10 * 60 * 1000,
    retry: 1,
  });
}
