import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useQueryState, parseAsInteger, parseAsString } from 'nuqs';
import { toast } from 'sonner';
import type { SheetDetail, CustomerDeliveryHistoryItem, CustomerFinancialSummary } from '@water-supply-crm/types';
import {
  dailySheetsApi,
  type SheetQuery,
  type SheetImportPreviewResponse,
  type ImportRowConfirmDto,
  type GlobalImportPreviewResponse,
  type GlobalImportGroupDto,
  type ExportPreviewResponse,
  type ExportType,
  type ReassignRemainingData,
  type ReassignRemainingResponse,
  type ReassignPreview,
  type ReassignReport,
  type MoveDeliveryItemsData,
  type MoveDeliveryItemsResponse,
  type DestinationOption,
} from '../api/daily-sheets.api';
import { customersApi } from '../../customers/api/customers.api';
import { queryKeys } from '../../../lib/query-keys';
import { useAuthStore } from '../../../store/auth.store';
import { offerReceiptAfterDelivery } from '../../receipt-printing/lib/receipt-print.store';

export const useDailySheets = () => {
  const user = useAuthStore((s) => s.user);
  const [page, setPage] = useQueryState('page', parseAsInteger.withDefault(1));
  const [limit, setLimit] = useQueryState('limit', parseAsInteger.withDefault(20));
  const [from] = useQueryState('from', parseAsString.withDefault(''));
  const [to] = useQueryState('to', parseAsString.withDefault(''));
  const [routeId] = useQueryState('routeId', parseAsString.withDefault(''));
  const [vanId] = useQueryState('vanId', parseAsString.withDefault(''));
  const [driverId] = useQueryState('driverId', parseAsString.withDefault(''));
  const [isClosed] = useQueryState('isClosed', parseAsString.withDefault(''));
  // Walk-in / Self-Pickup Delivery — synthetic WALK_IN sheets are hidden from
  // the main list unless this is set to 'WALK_IN'.
  const [kind] = useQueryState('kind', parseAsString.withDefault(''));

  const params: SheetQuery = {
    page,
    limit,
    dateFrom: from || undefined,
    dateTo: to || undefined,
    routeId: routeId || undefined,
    vanId: vanId || undefined,
    isClosed: isClosed === 'true' ? true : isClosed === 'false' ? false : undefined,
    kind: kind === 'WALK_IN' ? 'WALK_IN' : undefined,
    // DRIVER/SALESMAN (treated as an interchangeable field-driver role — see
    // crew-validation.ts's FIELD_STAFF_ROLES) only sees their own sheets
    driverId: user?.role === 'DRIVER' || user?.role === 'SALESMAN' ? user.id : (driverId || undefined),
  };

  return {
    ...useQuery({
      queryKey: queryKeys.sheets.all(params),
      queryFn: () => dailySheetsApi.getAll(params).then((r) => r.data),
    }),
    page,
    setPage,
    limit,
    setLimit,
    from,
    to,
    routeId,
    vanId,
    driverId,
    isClosed,
  };
};

export const useDailySheet = (id: string) => {
  return useQuery({
    queryKey: queryKeys.sheets.one(id),
    queryFn: (): Promise<SheetDetail> => dailySheetsApi.getOne(id).then((r) => r.data),
    enabled: !!id,
  });
};

export const useGenerateSheet = () => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: (data: Record<string, unknown>) => dailySheetsApi.generate(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Sheet generation started...');
    },
    onError: () => toast.error('Failed to start sheet generation'),
  });
};

export const useGenerationStatus = (jobId: string) => {
  return useQuery({
    queryKey: ['sheet-generation-status', jobId],
    queryFn: () => dailySheetsApi.getGenerationStatus(jobId),
    enabled: !!jobId,
    refetchInterval: (query) => {
      const data = query.state.data as any;
      if (data?.status === 'completed' || data?.status === 'failed') {
        return false;
      }
      return 1000; // Poll every second
    },
  });
};

export const useLoadOut = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: (data: Record<string, unknown>) => dailySheetsApi.loadOut(sheetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Load-out recorded');
    },
    onError: () => toast.error('Failed to record load-out'),
  });
};

export const useCheckIn = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: (data: Record<string, unknown>) => dailySheetsApi.checkIn(sheetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Check-in recorded');
    },
    onError: () => toast.error('Failed to record check-in'),
  });
};

export const useUpdateDeliveryItem = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: ({ itemId, data }: { itemId: string; data: Record<string, unknown> & { forceResubmit?: boolean } }) =>
      dailySheetsApi.updateDeliveryItem(itemId, data),
    onSuccess: (response) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      queryClient.invalidateQueries({ queryKey: ['delivery-issues'] });
      toast.success('Delivery recorded');
      offerReceiptAfterDelivery(response?.data);
    },
    onError: (error: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      // Gate violations (COLLECTION_POLICY_VIOLATION, CASH_COLLECTION_POLICY_VIOLATION,
      // STOCK_EXCEEDED) already get a dedicated warning card / specific toast from the
      // caller (delivery-record-form.tsx) — skip the generic toast so the driver isn't
      // shown two messages for the same failure.
      const code = error?.response?.data?.code;
      const handledElsewhere = ['COLLECTION_POLICY_VIOLATION', 'CASH_COLLECTION_POLICY_VIOLATION', 'STOCK_EXCEEDED'];
      if (!handledElsewhere.includes(code)) {
        toast.error(error?.response?.data?.message ?? 'Failed to record delivery');
      }
    },
  });
};

export const useAddAdhocItem = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { customerId: string; productId: string; filledDropped: number; emptyReceived: number; filledReceived: number; cashCollected: number; priceOverride?: number }) =>
      dailySheetsApi.addAdhocItem(sheetId, data),
    onSuccess: (response) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Ad-hoc delivery recorded');
      offerReceiptAfterDelivery(response?.data);
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to add delivery'),
  });
};

export const useAddCorrectionItem = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { customerId: string; productId: string; filledDropped: number; emptyReceived: number; filledReceived: number; cashCollected: number; priceOverride?: number; correctionNote: string }) =>
      dailySheetsApi.addCorrectionItem(sheetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Correction entry recorded');
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to add correction'),
  });
};

// Walk-in / Self-Pickup Delivery — records a delivery made off the route
// pipeline. No sheet id: the backend finds-or-creates the synthetic WALK_IN
// sheet. Moves the customer's balance + bottle wallet like any delivery, so the
// customers / transactions / analytics / dashboard caches must drop too.
export const useRecordWalkInDelivery = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: import('../api/daily-sheets.api').RecordWalkInDeliveryData) =>
      dailySheetsApi.recordWalkIn(data),
    onSuccess: (item) => {
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Walk-in delivery recorded');
      offerReceiptAfterDelivery(item);
    },
    onError: (e: any) =>
      toast.error(e?.response?.data?.message ?? 'Failed to record walk-in delivery'),
  });
};

export const useVoidDelivery = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, voidReason, voidNote }: { itemId: string; voidReason: string; voidNote?: string }) =>
      dailySheetsApi.voidDelivery(itemId, { voidReason, voidNote }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      queryClient.invalidateQueries({ queryKey: ['customer-financial-summary'] });
      toast.success('Delivery voided');
    },
    onError: (error: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (error?.response?.data?.code === 'VOID_WOULD_MAKE_WALLET_NEGATIVE') {
        toast.error(error.response.data.message);
        return;
      }
      toast.error(error?.response?.data?.message ?? 'Failed to void delivery');
    },
  });
};

export const useCorrectClosedDelivery = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    // Applies a signed ledger delta server-side — a blind retry would
    // double-apply the correction, so never auto-retry.
    retry: 0,
    mutationFn: ({
      itemId,
      filledDropped,
      emptyReceived,
      filledReceived,
      cashCollected,
      priceOverride,
      correctionNote,
    }: {
      itemId: string;
      filledDropped: number;
      emptyReceived: number;
      filledReceived: number;
      cashCollected: number;
      priceOverride?: number;
      correctionNote: string;
    }) =>
      dailySheetsApi.correctClosedDelivery(itemId, {
        filledDropped,
        emptyReceived,
        filledReceived,
        cashCollected,
        priceOverride,
        correctionNote,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      queryClient.invalidateQueries({ queryKey: ['customer-financial-summary'] });
      toast.success('Delivery corrected');
    },
    onError: (error: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (error?.response?.data?.code === 'CLOSED_DELIVERY_CORRECTION_WALLET_NEGATIVE') {
        toast.error(error.response.data.message);
        return;
      }
      toast.error(error?.response?.data?.message ?? 'Failed to correct delivery');
    },
  });
};

export interface BulkRepriceResult {
  batchId: string;
  customerId: string;
  itemCount: number;
  totalDifference: number;
  items: Array<{
    dailySheetItemId: string;
    oldPricePerBottle: number;
    newPricePerBottle: number;
    oldAmount: number;
    newAmount: number;
    difference: number;
  }>;
}

/**
 * Bulk Closed Delivery Repricing — retroactive rate change on N closed
 * deliveries for one customer, applied across possibly several sheets/dates
 * in one management-approved action. Deliberately separate from
 * useCorrectClosedDelivery above (driver-mistake fixes on a single item vs a
 * business decision spanning several).
 */
export const useBulkRepriceClosedDeliveries = (customerId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    // Applies a signed ledger delta per item server-side — a blind retry
    // would double-apply the batch, so never auto-retry.
    retry: 0,
    mutationFn: (data: { dailySheetItemIds: string[]; newPricePerBottle: number; reason: string }): Promise<BulkRepriceResult> =>
      dailySheetsApi.bulkRepriceClosedDeliveries(data).then((r) => r.data),
    onSuccess: (result) => {
      // A batch can span multiple sheets, so invalidate broadly rather than
      // one specific sheetId.
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      queryClient.invalidateQueries({ queryKey: ['customers', customerId, 'statement-data'] });
      queryClient.invalidateQueries({ queryKey: queryKeys.customers.one(customerId) });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customer-financial-summary'] });
      toast.success(
        `${result.itemCount} deliver${result.itemCount === 1 ? 'y' : 'ies'} repriced — balance ${result.totalDifference >= 0 ? 'increased' : 'decreased'} by ₨${Math.abs(result.totalDifference).toLocaleString()}`,
      );
    },
    onError: (error: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (error?.response?.data?.code === 'BULK_REPRICE_WALLET_NEGATIVE') {
        toast.error(error.response.data.message);
        return;
      }
      toast.error(error?.response?.data?.message ?? 'Failed to reprice deliveries');
    },
  });
};

/** Per-item edit history (AuditLog rows scoped to one DailySheetItem) — fetched lazily, only when the timeline is actually opened. */
export const useDeliveryItemHistory = (itemId: string, enabled: boolean) => {
  return useQuery({
    queryKey: ['daily-sheet-item-history', itemId],
    queryFn: (): Promise<import('@water-supply-crm/types').DeliveryItemHistoryEntry[]> =>
      dailySheetsApi.getItemHistory(itemId),
    enabled: enabled && !!itemId,
  });
};

export const useSheetAuditLog = (sheetId: string, enabled: boolean) => {
  return useQuery({
    queryKey: ['daily-sheet-audit-log', sheetId],
    queryFn: (): Promise<import('@water-supply-crm/types').SheetAuditLogEntry[]> =>
      dailySheetsApi.getAuditLog(sheetId),
    enabled: enabled && !!sheetId,
  });
};

export const useCloseSheet = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: (data: { actualCashHandedIn: number }) => dailySheetsApi.close(sheetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Sheet closed successfully');
    },
    onError: () => toast.error('Failed to close sheet'),
  });
};

// Soft Close (Amendment R9): Driver/Salesman self-close + Staff/Admin review.
export const useRequestCloseSheet = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: (data: { actualCashHandedIn: number }) => dailySheetsApi.requestClose(sheetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Sheet closed — sent to Staff/Admin for approval');
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to close sheet'), // eslint-disable-line @typescript-eslint/no-explicit-any
  });
};

export const useApproveCloseSheet = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: () => dailySheetsApi.approveClose(sheetId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Close request approved — sheet finalized');
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to approve close'), // eslint-disable-line @typescript-eslint/no-explicit-any
  });
};

export const useRejectCloseSheet = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { reason: string }) => dailySheetsApi.rejectClose(sheetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Close request rejected — sheet reopened');
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to reject close'), // eslint-disable-line @typescript-eslint/no-explicit-any
  });
};

export const useSwapAssignment = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: (data: Record<string, unknown>) => dailySheetsApi.swapAssignment(sheetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Assignment updated — crew needs re-confirmation');
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to update assignment'),
  });
};

export const useConfirmCrew = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    // Optional `absentUserIds` records those roster members ABSENT for the day
    // (Staff Attendance Phase 2). Idempotent — safe to retry.
    mutationFn: (body?: { absentUserIds?: string[] }) => dailySheetsApi.confirmCrew(sheetId, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success("Today's crew confirmed");
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to confirm crew'),
  });
};

export const useDestinationOptions = (date: string, enabled = true) => {
  return useQuery({
    queryKey: ['daily-sheets', 'destination-options', date],
    queryFn: (): Promise<DestinationOption[]> => dailySheetsApi.getDestinationOptions(date),
    enabled: enabled && !!date,
  });
};

export const useMoveDeliveryItems = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: MoveDeliveryItemsData): Promise<MoveDeliveryItemsResponse> =>
      dailySheetsApi.moveDeliveryItems(data),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(result.destinationSheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      const who = result.movedCount > 1 ? `${result.movedCount} customers` : 'Customer';
      toast.success(`${who} moved${result.createdNewSheet ? ' — new sheet created' : ''}`);
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to move customer'),
  });
};

export const useReassignPreview = (sheetId: string, date: string, enabled = true) => {
  return useQuery({
    queryKey: ['daily-sheets', 'reassign-preview', sheetId, date],
    queryFn: (): Promise<ReassignPreview> => dailySheetsApi.getReassignPreview(sheetId, date || undefined),
    enabled: enabled && !!sheetId,
  });
};

export const useReassignRemaining = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: ReassignRemainingData): Promise<ReassignRemainingResponse> =>
      dailySheetsApi.reassignRemaining(sheetId, data),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      for (const d of result.destinations) {
        queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(d.sheetId) });
      }
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      queryClient.invalidateQueries({ queryKey: ['daily-sheets', 'reassign-report'] });
      toast.success(
        `${result.movedCount} customer${result.movedCount === 1 ? '' : 's'} reassigned to ${result.destinations.length} van${result.destinations.length === 1 ? '' : 's'}`,
      );
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to reassign remaining customers'),
  });
};

export const useReassignReport = (dateFrom: string, dateTo: string, enabled = true) => {
  return useQuery({
    queryKey: ['daily-sheets', 'reassign-report', dateFrom, dateTo],
    queryFn: (): Promise<ReassignReport> => dailySheetsApi.getReassignReport(dateFrom, dateTo),
    enabled: enabled && !!dateFrom && !!dateTo,
  });
};

export const useCreateLoad = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: (data: Record<string, unknown>) => dailySheetsApi.createLoad(sheetId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Trip started — load-out recorded');
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to start trip'),
  });
};

export const useCheckinLoad = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: ({ loadId, data }: { loadId: string; data: Record<string, unknown> }) =>
      dailySheetsApi.checkinLoad(sheetId, loadId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Trip checked in');
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to check in'),
  });
};

export const useCorrectClosedTrip = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    // Non-idempotent — applies a SIGNED delta server-side. A blind retry would
    // double-apply the correction, so never auto-retry this one.
    retry: 0,
    mutationFn: ({
      loadId,
      returnedFilled,
      collectedEmpty,
      damagedOnVan,
      leakedOnVan,
      correctionNote,
    }: {
      loadId: string;
      returnedFilled: number;
      collectedEmpty: number;
      damagedOnVan: number;
      leakedOnVan: number;
      correctionNote: string;
    }) =>
      dailySheetsApi.correctClosedTrip(sheetId, loadId, {
        returnedFilled,
        collectedEmpty,
        damagedOnVan,
        leakedOnVan,
        correctionNote,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Trip check-in corrected');
    },
    onError: (error: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (error?.response?.data?.code === 'CLOSED_TRIP_CORRECTION_INSUFFICIENT_STOCK') {
        toast.error(error.response.data.message);
        return;
      }
      toast.error(error?.response?.data?.message ?? 'Failed to correct trip check-in');
    },
  });
};

export const useUpdateCustomerLocation = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    retry: 2,
    mutationFn: async ({ customerId, latitude, longitude, address }: { customerId: string; latitude: number; longitude: number; address?: string }) => {
      await customersApi.updateLocation(customerId, latitude, longitude);
      if (address) await customersApi.update(customerId, { address });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
    },
    onError: () => toast.error('Failed to save location'),
  });
};

export const useCustomerDeliveryHistory = (customerId: string, enabled: boolean) => {
  return useQuery({
    queryKey: ['customer-delivery-history', customerId],
    queryFn: (): Promise<CustomerDeliveryHistoryItem[]> =>
      dailySheetsApi.getCustomerDeliveryHistory(customerId).then((r) => r.data),
    enabled: enabled && !!customerId,
    staleTime: 1000 * 60 * 5,
  });
};

export const useCustomerFinancialSummary = (
  customerId: string,
  sheetId: string,
  enabled: boolean,
) => {
  return useQuery({
    queryKey: ['customer-financial-summary', customerId, sheetId],
    queryFn: (): Promise<CustomerFinancialSummary> =>
      dailySheetsApi.getCustomerFinancialSummary(customerId, sheetId).then((r) => r.data),
    enabled: enabled && !!customerId && !!sheetId,
    staleTime: 1000 * 60 * 5,
  });
};

export const useUnlockDeliveryEdit = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, windowMinutes }: { itemId: string; windowMinutes?: number }) =>
      dailySheetsApi.unlockDeliveryEdit(itemId, windowMinutes ? { windowMinutes } : undefined),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Edit unlocked for 30 minutes');
    },
    onError: () => toast.error('Failed to unlock edit'),
  });
};

export const useRequestDeliveryEdit = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (itemId: string) => dailySheetsApi.requestDeliveryEdit(itemId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Edit request sent to admin');
    },
    onError: () => toast.error('Failed to send edit request'),
  });
};

// Trip Edit-Unlock — same shape as the delivery-item pair above.
export const useUnlockTripEdit = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ loadId, windowMinutes }: { loadId: string; windowMinutes?: number }) =>
      dailySheetsApi.unlockTripEdit(sheetId, loadId, windowMinutes ? { windowMinutes } : undefined),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Edit unlocked for 30 minutes');
    },
    onError: () => toast.error('Failed to unlock edit'),
  });
};

export const useRequestTripEdit = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (loadId: string) => dailySheetsApi.requestTripEdit(sheetId, loadId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      toast.success('Edit request sent to admin');
    },
    onError: () => toast.error('Failed to send edit request'),
  });
};

export const useDeliveryPhotoUrl = (itemId: string, enabled: boolean) => {
  return useQuery({
    queryKey: ['delivery-photo-url', itemId],
    queryFn: (): Promise<{ signedUrl: string }> =>
      dailySheetsApi.getDeliveryPhotoUrl(itemId).then((r) => r.data),
    enabled: enabled && !!itemId,
    staleTime: 1000 * 60 * 10, // 10 min (signed URL valid for 15 min)
    gcTime: 1000 * 60 * 12,
  });
};

export const useUploadDeliveryPhoto = () => {
  return useMutation({
    mutationFn: (file: File) => dailySheetsApi.uploadDeliveryPhoto(file),
  });
};

export const usePreviewBulkImport = (sheetId: string) => {
  return useMutation({
    mutationFn: (file: File): Promise<SheetImportPreviewResponse> =>
      dailySheetsApi.previewBulkImport(sheetId, file).then((r) => r.data),
    onError: (e: any) =>
      toast.error(e?.response?.data?.message ?? 'Failed to parse file. Check the format and try again.'),
  });
};

export const useConfirmBulkImport = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (rows: ImportRowConfirmDto[]) =>
      dailySheetsApi.confirmBulkImport(sheetId, rows).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Deliveries imported successfully');
    },
    onError: (e: any) =>
      toast.error(e?.response?.data?.message ?? 'Import failed. Please try again.'),
  });
};

export const usePreviewGlobalBulkImport = () => {
  return useMutation({
    mutationFn: ({ file, date }: { file: File; date: string }): Promise<GlobalImportPreviewResponse> =>
      dailySheetsApi.previewGlobalBulkImport(file, date).then((r) => r.data),
    onError: (e: any) =>
      toast.error(e?.response?.data?.message ?? 'Failed to parse file. Check the format and try again.'),
  });
};

export const useExportPreview = () => {
  return useMutation({
    mutationFn: (data: { date: string; vanIds?: string[]; exportType?: ExportType }): Promise<ExportPreviewResponse> =>
      dailySheetsApi.getExportPreview(data),
    onError: (e: any) =>
      toast.error(e?.response?.data?.message ?? 'Failed to load export preview. Please try again.'),
  });
};

export const useConfirmGlobalBulkImport = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (groups: GlobalImportGroupDto[]) =>
      dailySheetsApi.confirmGlobalBulkImport(groups).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success('Global import completed');
    },
    onError: (e: any) =>
      toast.error(e?.response?.data?.message ?? 'Global import failed. Please try again.'),
  });
};


// ── Stale-sheet force close (admin tool, daily_sheets:correct) ──────────────
export interface ForceClosePreview {
  sheetId: string;
  date: string;
  kind: 'ROUTE' | 'WALK_IN';
  vanPlateNumber: string | null;
  salesmanName: string | null;
  eligible: boolean;
  ineligibleReason: string | null;
  pendingCount: number;
  recordedCount: number;
  bottles: { delivered: number; filledReceived: number; emptiesCollected: number };
  cash: { deliveryCashRecorded: number; vanExpenses: number; crewCash: number; expectedHandIn: number };
  vehicleCheck: { required: boolean; endCheckRecorded: boolean };
}

export const useForceClosePreview = (sheetId: string, enabled: boolean) =>
  useQuery<ForceClosePreview>({
    queryKey: ['daily-sheet-force-close-preview', sheetId],
    queryFn: () => dailySheetsApi.getForceClosePreview(sheetId),
    enabled: enabled && !!sheetId,
    // The numbers decide a financial close — never show a cached preview.
    gcTime: 0,
  });

export const useForceCloseSheet = (sheetId: string) => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: { reason: string; actualCashHandedIn?: number }) => dailySheetsApi.forceClose(sheetId, data),
    onSuccess: (r: { cancelledPendingCount?: number }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.sheets.one(sheetId) });
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      toast.success(
        r?.cancelledPendingCount
          ? `Sheet closed — ${r.cancelledPendingCount} pending deliveries cancelled`
          : 'Sheet closed',
      );
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to close sheet'), // eslint-disable-line @typescript-eslint/no-explicit-any
  });
};

export interface ForceCloseBulkResult {
  total: number;
  closed: number;
  failed: number;
  results: Array<{ sheetId: string; ok: boolean; cancelledPendingCount?: number; error?: string }>;
}

export const useForceCloseBulk = () => {
  const queryClient = useQueryClient();
  return useMutation<ForceCloseBulkResult, unknown, { sheetIds: string[]; reason: string }>({
    mutationFn: (data) => dailySheetsApi.forceCloseBulk(data),
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['sheets'] });
      queryClient.invalidateQueries({ queryKey: ['stale-open-sheets'] });
      if (r.failed === 0) toast.success(`Closed ${r.closed} sheet${r.closed === 1 ? '' : 's'}`);
      else toast.warning(`Closed ${r.closed} of ${r.total} — ${r.failed} failed`);
    },
    onError: (e: any) => toast.error(e?.response?.data?.message ?? 'Failed to close sheets'), // eslint-disable-line @typescript-eslint/no-explicit-any
  });
};

export interface StaleOpenSheet {
  id: string;
  date: string;
  kind?: 'ROUTE' | 'WALK_IN';
  van?: { plateNumber: string };
  itemCounts?: { pending: number; completed: number; issues: number };
  tripState?: { tripCount: number; hasActiveTrip: boolean };
}

/** Every OPEN sheet dated before today (route sheets + walk-in sheets), oldest first. */
export const useStaleOpenSheets = (enabled: boolean) =>
  useQuery<StaleOpenSheet[]>({
    queryKey: ['stale-open-sheets'],
    enabled,
    gcTime: 0,
    queryFn: async () => {
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const base = { page: 1, limit: 100, isClosed: false, dateTo: yesterday } as const;
      const [route, walkIn] = await Promise.all([
        dailySheetsApi.getAll(base as never),
        dailySheetsApi.getAll({ ...base, kind: 'WALK_IN' } as never),
      ]);
      const all = [...((route.data?.data ?? []) as StaleOpenSheet[]), ...((walkIn.data?.data ?? []) as StaleOpenSheet[])];
      return all.sort((a, b) => (a.date < b.date ? -1 : 1));
    },
  });
