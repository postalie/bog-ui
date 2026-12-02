import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { HttpUtil } from '@/utils';
import { parseMsg } from '@/utils/zodValidate';
import { keys } from '@/api/queryKeys';
import { ExternalInboundSchema, type ExternalInboundForm } from '@/schemas/external-inbound';

const endpoint = '/panel/api/inbounds/external';
const JSON_HEADERS = { headers: { 'Content-Type': 'application/json' } };

export function useExternalInboundsQuery() {
  return useQuery({
    queryKey: keys.inbounds.external(),
    queryFn: async () => {
      const msg = await HttpUtil.get(endpoint, undefined, { silent: true });
      if (!msg?.success) throw new Error(msg?.msg || 'Failed to load external inbounds');
      return (
        parseMsg(msg, ExternalInboundSchema.array(), 'external inbounds', { strict: true }).obj ??
        []
      );
    },
  });
}

export function useExternalInboundMutations() {
  const client = useQueryClient();
  const onSuccess = (msg: { success?: boolean } | null | undefined) => {
    if (msg?.success) {
      void client.invalidateQueries({ queryKey: keys.inbounds.external() });
      void client.invalidateQueries({ queryKey: keys.squads.root() });
    }
  };
  const save = useMutation({
    mutationFn: ({ id, values }: { id?: number; values: ExternalInboundForm }) =>
      HttpUtil.post(id ? `${endpoint}/${id}` : endpoint, values, JSON_HEADERS),
    onSuccess,
  });
  const remove = useMutation({
    mutationFn: (id: number) => HttpUtil.post(`${endpoint}/${id}/del`),
    onSuccess,
  });
  return { save: save.mutateAsync, saving: save.isPending, remove: remove.mutateAsync };
}
