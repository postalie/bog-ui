import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { HttpUtil } from '@/utils';
import { parseMsg } from '@/utils/zodValidate';
import { keys } from '@/api/queryKeys';
import { SquadListSchema, type Squad, type SquadFormValues } from '@/schemas/squad';

const JSON_HEADERS = { headers: { 'Content-Type': 'application/json' } } as const;

async function fetchSquads(): Promise<Squad[]> {
  const msg = await HttpUtil.get('/panel/api/squads', undefined, { silent: true });
  if (!msg?.success) throw new Error(msg?.msg || 'Failed to fetch squads');
  const validated = parseMsg(msg, SquadListSchema, 'squads');
  return Array.isArray(validated.obj) ? validated.obj : [];
}

export function useSquadsQuery() {
  const query = useQuery({ queryKey: keys.squads.list(), queryFn: fetchSquads });
  const squads = useMemo(() => query.data ?? [], [query.data]);
  return {
    squads,
    loading: query.isFetching,
    fetched: query.data !== undefined || query.isError,
    fetchError: query.error ? (query.error as Error).message : '',
    refetch: query.refetch,
  };
}

// Squad writes move clients between keys, so the client views refresh with them.
export function useSquadMutations() {
  const queryClient = useQueryClient();
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: keys.squads.root() });
    void queryClient.invalidateQueries({ queryKey: keys.clients.root() });
  };
  const onSuccess = (msg: { success?: boolean } | null | undefined) => {
    if (msg?.success) invalidate();
  };

  const createMut = useMutation({
    mutationFn: (values: SquadFormValues) =>
      HttpUtil.post('/panel/api/squads', values, JSON_HEADERS),
    onSuccess,
  });
  const updateMut = useMutation({
    mutationFn: ({ id, values }: { id: number; values: SquadFormValues }) =>
      HttpUtil.post(`/panel/api/squads/${id}`, values, JSON_HEADERS),
    onSuccess,
  });
  const removeMut = useMutation({
    mutationFn: (id: number) => HttpUtil.post(`/panel/api/squads/${id}/del`),
    onSuccess,
  });
  const assignMut = useMutation({
    mutationFn: ({ squadId, emails }: { squadId: number; emails: string[] }) =>
      HttpUtil.post('/panel/api/squads/assign', { squadId, emails }, JSON_HEADERS),
    onSuccess,
  });

  return {
    create: (values: SquadFormValues) => createMut.mutateAsync(values),
    update: (id: number, values: SquadFormValues) => updateMut.mutateAsync({ id, values }),
    remove: (id: number) => removeMut.mutateAsync(id),
    assign: (squadId: number, emails: string[]) => assignMut.mutateAsync({ squadId, emails }),
  };
}
