import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { scheduleSyncApi } from './schedule-sync.api';

export const scheduleSyncKeys = {
  preview: (sheetId: string) => ['schedule-sync', 'preview', sheetId] as const,
  hints: (customerIds: string[]) => ['schedule-sync', 'hints', [...customerIds].sort().join(',')] as const,
};

export const useScheduleSyncPreview = (sheetId: string, enabled = true) =>
  useQuery({
    queryKey: scheduleSyncKeys.preview(sheetId),
    queryFn: () => scheduleSyncApi.preview(sheetId),
    enabled: enabled && !!sheetId,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

export const useScheduleSyncHints = (customerIds: string[] | null, enabled: boolean) =>
  useQuery({
    queryKey: scheduleSyncKeys.hints(customerIds ?? []),
    queryFn: () => scheduleSyncApi.hints(customerIds ?? []),
    enabled: enabled && !!customerIds?.length,
    staleTime: 0,
    retry: false,
  });

const refreshSheetData = (qc: ReturnType<typeof useQueryClient>, sheetId: string) => {
  qc.invalidateQueries({ queryKey: ['sheets'] });
  qc.invalidateQueries({ queryKey: ['sheets', sheetId] });
  qc.invalidateQueries({ queryKey: ['schedule-sync'] });
};

export const useApplyScheduleSync = (sheetId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { planHash: string; excludeCustomerIds?: string[] }) => scheduleSyncApi.apply(sheetId, body),
    onSuccess: (r) => {
      refreshSheetData(qc, sheetId);
      const parts = [
        r.added ? `${r.added} added` : '',
        r.moved ? `${r.moved} moved in` : '',
        r.removed ? `${r.removed} removed` : '',
      ].filter(Boolean);
      toast.success(parts.length ? `Sheet synced — ${parts.join(', ')}` : 'Sheet already up to date');
      for (const f of r.failedMoves) toast.error(`${f.customerName}: ${f.message}`);
    },
    onError: (e: any) => {
      toast.error(e?.response?.data?.message ?? 'Failed to sync sheet');
      qc.invalidateQueries({ queryKey: ['schedule-sync'] });
    },
  });
};

export const useCreateScheduleSyncSheet = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vanId: string) => scheduleSyncApi.createSheet(vanId),
    onSuccess: (r) => {
      refreshSheetData(qc, r.sheetId);
      toast.success(r.created ? 'Sheet created for today' : 'Sheet already existed');
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to create sheet'),
  });
};
