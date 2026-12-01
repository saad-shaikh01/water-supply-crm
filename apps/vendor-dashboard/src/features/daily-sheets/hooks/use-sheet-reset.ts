import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { dailySheetsApi } from '../api/daily-sheets.api';
import { queryKeys } from '../../../lib/query-keys';

/**
 * Cancel & redo an open daily sheet: reset / delete the sheet, reopen / delete a
 * trip. All four move money or warehouse stock, so none of them is ever retried
 * automatically.
 */

const errorMessage = (e: unknown, fallback: string): string => {
  const message = (e as { response?: { data?: { message?: string | string[] } } })?.response?.data?.message;
  return (Array.isArray(message) ? message.join(', ') : message) || fallback;
};

/** Everything whose figures can move when a sheet or trip is undone. */
const invalidateFigures = (queryClient: QueryClient) => {
  for (const key of ['customer-financial-summary', 'transactions', 'customers', 'customer', 'analytics', 'dashboard', 'warehouse']) {
    queryClient.invalidateQueries({ queryKey: [key] });
  }
};

// Previews are only meaningful at the moment the dialog is open — never cached.
export const useSheetResetPreview = (sheetId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['sheet-reset-preview', sheetId],
    queryFn: () => dailySheetsApi.getResetPreview(sheetId),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

export const useSheetDeletePreview = (sheetId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['sheet-delete-preview', sheetId],
    queryFn: () => dailySheetsApi.getDeletePreview(sheetId),
    enabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

export const useResetSheet = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (reason: string) => dailySheetsApi.resetSheet(sheetId, reason),
    onSuccess: (summary) => {
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      invalidateFigures(queryClient);
      const stops = `${summary.stopsToReset} stop${summary.stopsToReset === 1 ? '' : 's'}`;
      toast.success(
        summary.tripCount > 0 && !summary.hasActiveTrip
          ? `Sheet reset — ${stops} cleared. Reopen the latest trip to record deliveries again.`
          : `Sheet reset — ${stops} cleared.`,
      );
    },
    onError: (e) => {
      queryClient.invalidateQueries({ queryKey: ['sheet-reset-preview', sheetId] });
      toast.error(errorMessage(e, 'Failed to reset the sheet'));
    },
  });
};

export const useDeleteSheet = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (reason: string) => dailySheetsApi.deleteSheet(sheetId, reason),
    onSuccess: () => {
      // Refresh the lists, but never refetch the sheet that no longer exists
      // (its page is still mounted while we navigate away).
      queryClient.invalidateQueries({ queryKey: ['sheets'], predicate: (q) => q.queryKey[1] !== sheetId });
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId), refetchType: 'none' });
      invalidateFigures(queryClient);
      toast.success('Sheet deleted. You can generate it again for the same date and van.');
    },
    onError: (e) => {
      queryClient.invalidateQueries({ queryKey: ['sheet-delete-preview', sheetId] });
      toast.error(errorMessage(e, 'Failed to delete the sheet'));
    },
  });
};

export const useReopenTrip = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: ({ loadId, reason }: { loadId: string; reason: string }) =>
      dailySheetsApi.reopenTrip(sheetId, loadId, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      invalidateFigures(queryClient);
      toast.success('Trip reopened — it is active again');
    },
    onError: (e) => toast.error(errorMessage(e, 'Failed to reopen the trip')),
  });
};

export const useDeleteTrip = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: ({ loadId, reason }: { loadId: string; reason: string }) =>
      dailySheetsApi.deleteTrip(sheetId, loadId, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      invalidateFigures(queryClient);
      toast.success('Trip deleted — warehouse stock restored');
    },
    onError: (e) => toast.error(errorMessage(e, 'Failed to delete the trip')),
  });
};
