import { apiClient } from '@water-supply-crm/data-access';
import type {
  SheetAuditLogEntry,
  SheetDeletePreview,
  SheetDeleteResult,
  SheetResetPreview,
  SheetResetSummary,
  MoveReason,
} from '@water-supply-crm/types';

export interface PreviewRowResult {
  rowIndex: number;
  itemId: string | null;
  customerName: string;
  customerCode: string;
  productName: string;
  currentDbStatus: string;
  importStatus: string;
  filledDropped: number;
  emptyReturned: number;
  cashCollected: number;
  failureReason?: string;
  errors: string[];
  warnings: string[];
}

export interface SheetImportPreviewResponse {
  sheetId: string;
  valid: PreviewRowResult[];
  invalid: PreviewRowResult[];
  summary: { total: number; valid: number; invalid: number };
}

export interface ImportRowConfirmDto {
  itemId: string;
  status: 'COMPLETED' | 'SKIPPED' | 'FAILED';
  filledDropped: number;
  emptyReturned: number;
  cashCollected: number;
  failureReason?: string;
  failureCategory?: string;
}

export interface SheetImportConfirmResponse {
  sheetId: string;
  processed: number;
  errors: Array<{ itemId: string; customerCode?: string; message: string }>;
}

export interface AdhocPreviewRow {
  rowIndex: number;
  customerId: string;
  customerCode: string;
  customerName: string;
  importStatus: string;
  filledDropped: number;
  emptyReturned: number;
  cashCollected: number;
  failureReason?: string;
  warnings: string[];
}

export interface AmbiguousPreviewRow {
  rowIndex: number;
  customerId: string;
  customerCode: string;
  customerName: string;
  importStatus: string;
  filledDropped: number;
  emptyReturned: number;
  cashCollected: number;
  failureReason?: string;
  warnings: string[];
  availableVans: Array<{ vanId: string; plateNumber: string }>;
}

export interface GlobalPreviewGroup {
  date: string;
  vanPlateNumber: string;
  sheetId: string | null;
  sheetFound: boolean;
  isClosed: boolean;
  blockReason?: string;
  valid: PreviewRowResult[];
  adhoc: AdhocPreviewRow[];
  invalid: PreviewRowResult[];
}

export interface GlobalImportPreviewResponse {
  groups: GlobalPreviewGroup[];
  ambiguous: AmbiguousPreviewRow[];
  summary: {
    totalRows: number;
    validRows: number;
    adhocRows: number;
    invalidRows: number;
    blockedGroups: number;
    ambiguousRows: number;
  };
}

export interface AdhocImportRowDto {
  customerId: string;
  sheetId: string;
  status: string;
  filledDropped: number;
  emptyReturned: number;
  cashCollected: number;
  failureReason?: string;
}

export interface GlobalImportGroupDto {
  sheetId: string;
  rows: ImportRowConfirmDto[];
  adhocRows: AdhocImportRowDto[];
}

export interface GlobalConfirmGroupResult {
  sheetId: string;
  date: string;
  vanPlateNumber: string;
  success: boolean;
  processed: number;
  error?: string;
}

export interface GlobalImportConfirmResponse {
  results: GlobalConfirmGroupResult[];
  totalProcessed: number;
  failedGroups: number;
}

// 'both' (default, unchanged behavior) mixes delivery + standalone-payment
// rows in one CSV; 'deliveries'/'payments' download only one kind.
export type ExportType = 'both' | 'deliveries' | 'payments';

export interface ExportPreviewVan {
  vanId: string;
  plateNumber: string;
  completed: number;
  pending: number;
  cancelled: number;
  filledDropped: number;
  emptyReceived: number;
  cashCollected: number;
}

export interface ExportPreviewResponse {
  perVan: ExportPreviewVan[];
  totals: {
    completed: number;
    pending: number;
    cancelled: number;
    filledDropped: number;
    emptyReceived: number;
    cashCollected: number;
    // Office/walk-in "Record Payment" collections — never van-scoped (a
    // payment has no van of its own), so this is a single vendor+date-wide
    // figure, not summed from perVan.
    standalonePayments: number;
  };
}

export interface MoveDeliveryItemsData {
  itemIds: string[];
  destinationVanId: string;
  destinationDate: string;
  note?: string;
  reason?: MoveReason;
}

export interface ReassignRemainingData {
  destinationDate: string;
  reason: MoveReason;
  note?: string;
  groups: { destinationVanId: string; itemIds: string[] }[];
}

export interface ReassignRemainingResponse {
  batchId: string;
  movedCount: number;
  destinations: { vanId: string; sheetId: string; createdNewSheet: boolean; count: number }[];
}

export interface ReassignPreviewItem {
  id: string;
  sequence: number;
  status: string;
  customer: { id: string; name: string; customerCode: string; address?: string | null };
  product: { id: string; name: string };
}

export interface ReassignPreviewVan extends DestinationOption {
  isSource: boolean;
  totalStops: number;
  pendingStops: number;
}

export interface ReassignPreview {
  sheet: { id: string; date: string; isClosed: boolean; kind: string; van: { id: string; plateNumber: string } };
  items: ReassignPreviewItem[];
  notMovableCount: number;
  vans: ReassignPreviewVan[];
}

export interface ReassignReport {
  dateFrom: string;
  dateTo: string;
  totalMoved: number;
  reassignBatches: number;
  byReason: Record<string, number>;
  byVan: { vanId: string; plateNumber: string; total: number; byReason: Record<string, number> }[];
}

export interface MoveDeliveryItemsResponse {
  destinationSheetId: string;
  createdNewSheet: boolean;
  movedCount: number;
}

export interface DestinationOption {
  vanId: string;
  plateNumber: string;
  salesmanName: string | null;
  hasSheetForDate: boolean;
  sheetId?: string;
  isClosed: boolean;
}

export interface SheetQuery {
  page?: number;
  limit?: number;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  routeId?: string;
  vanId?: string;
  driverId?: string;
  isClosed?: boolean;
  // Walk-in / Self-Pickup Delivery — omit for only ROUTE sheets (default),
  // 'WALK_IN' for only walk-in sheets, 'ALL' for both.
  kind?: 'ROUTE' | 'WALK_IN' | 'ALL';
}

export interface RecordWalkInDeliveryData {
  customerId: string;
  productId: string;
  filledDropped: number;
  emptyReceived: number;
  filledReceived: number;
  cashCollected: number;
  taxDeducted?: number;
  /** YYYY-MM-DD; today or earlier. */
  date: string;
  deliveryChannel: 'SELF_PICKUP' | 'THIRD_PARTY' | 'OTHER';
  note?: string;
  sendWhatsapp: boolean;
}

export const dailySheetsApi = {
  getAll: (params: SheetQuery) => apiClient.get('/daily-sheets', { params }),
  getOne: (id: string) => apiClient.get(`/daily-sheets/${id}`),
  generate: (data: Record<string, unknown>) => apiClient.post('/daily-sheets/generate', data).then((r) => r.data),
  getGenerationStatus: (jobId: string) => apiClient.get(`/daily-sheets/generation-status/${jobId}`).then((r) => r.data),
  loadOut: (id: string, data: Record<string, unknown>) =>
    apiClient.patch(`/daily-sheets/${id}/load-out`, data),
  checkIn: (id: string, data: Record<string, unknown>) =>
    apiClient.patch(`/daily-sheets/${id}/check-in`, data),
  // actualCashHandedIn: a fresh point-in-time cash count entered at close time
  // (not related to any per-trip cashHandedIn) — required by the backend.
  close: (id: string, data: { actualCashHandedIn: number }) =>
    apiClient.post(`/daily-sheets/${id}/close`, data),
  // Soft Close (Amendment R9): Driver/Salesman self-close + Staff/Admin review.
  requestClose: (id: string, data: { actualCashHandedIn: number }) =>
    apiClient.post(`/daily-sheets/${id}/request-close`, data),
  approveClose: (id: string) => apiClient.post(`/daily-sheets/${id}/approve-close`),
  rejectClose: (id: string, data: { reason: string }) =>
    apiClient.post(`/daily-sheets/${id}/reject-close`, data),
  // Stale-sheet force close (admin tool, daily_sheets:correct).
  getForceClosePreview: (id: string) =>
    apiClient.get(`/daily-sheets/${id}/force-close-preview`).then((r) => r.data),
  forceClose: (id: string, data: { reason: string; actualCashHandedIn?: number }) =>
    apiClient.post(`/daily-sheets/${id}/force-close`, data).then((r) => r.data),
  forceCloseBulk: (data: { sheetIds: string[]; reason: string }) =>
    apiClient.post('/daily-sheets/force-close-bulk', data).then((r) => r.data),
  getReconciliationPreview: (id: string) =>
    apiClient.get(`/daily-sheets/${id}/reconciliation-preview`).then((r) => r.data),
  getItemHistory: (itemId: string) =>
    apiClient.get(`/daily-sheets/items/${itemId}/history`).then((r) => r.data),
  getAuditLog: (id: string): Promise<SheetAuditLogEntry[]> =>
    apiClient.get(`/daily-sheets/${id}/audit-log`).then((r) => r.data),
  insertItemFromOrder: (
    id: string,
    data: { orderId: string; sequenceMode?: 'APPEND' | 'CUSTOM'; sequence?: number },
  ) => apiClient.post(`/daily-sheets/${id}/items/from-order`, data),
  addAdhocItem: (
    id: string,
    data: { customerId: string; productId: string; filledDropped: number; emptyReceived: number; cashCollected: number; taxDeducted?: number; priceOverride?: number },
  ) => apiClient.post(`/daily-sheets/${id}/items/adhoc`, data),
  addCorrectionItem: (
    id: string,
    data: { customerId: string; productId: string; filledDropped: number; emptyReceived: number; cashCollected: number; taxDeducted?: number; priceOverride?: number; correctionNote: string },
  ) => apiClient.post(`/daily-sheets/${id}/items/correction`, data),
  // Walk-in / Self-Pickup Delivery — no sheet id: the backend finds-or-creates
  // the synthetic per-vendor-per-date WALK_IN sheet.
  recordWalkIn: (data: RecordWalkInDeliveryData) =>
    apiClient.post('/daily-sheets/walk-in', data).then((r) => r.data),
  updateDeliveryItem: (itemId: string, data: Record<string, unknown>) =>
    apiClient.patch(`/daily-sheets/items/${itemId}`, data),
  swapAssignment: (id: string, data: Record<string, unknown>) =>
    apiClient.patch(`/daily-sheets/${id}/swap-assignment`, data),
  confirmCrew: (id: string, body?: { absentUserIds?: string[] }) =>
    apiClient.post(`/daily-sheets/${id}/confirm-crew`, body ?? {}),
  moveDeliveryItems: (data: MoveDeliveryItemsData) =>
    apiClient.patch<MoveDeliveryItemsResponse>('/daily-sheets/items/move', data).then((r) => r.data),
  getReassignPreview: (sheetId: string, date?: string) =>
    apiClient.get<ReassignPreview>(`/daily-sheets/${sheetId}/reassign-preview`, { params: date ? { date } : {} }).then((r) => r.data),
  reassignRemaining: (sheetId: string, data: ReassignRemainingData) =>
    apiClient.post<ReassignRemainingResponse>(`/daily-sheets/${sheetId}/reassign-remaining`, data).then((r) => r.data),
  getReassignReport: (dateFrom: string, dateTo: string) =>
    apiClient.get<ReassignReport>('/daily-sheets/reassign-report', { params: { dateFrom, dateTo } }).then((r) => r.data),
  getDestinationOptions: (date: string) =>
    apiClient.get<DestinationOption[]>('/daily-sheets/destination-options', { params: { date } }).then((r) => r.data),
  exportPdf: (id: string) =>
    apiClient.get(`/daily-sheets/${id}/export`, { responseType: 'blob' }),
  exportInvoice: (id: string) =>
    apiClient.get(`/daily-sheets/${id}/invoice`, { responseType: 'blob' }),
  // Load trips
  createLoad: (id: string, data: Record<string, unknown>) =>
    apiClient.post(`/daily-sheets/${id}/loads`, data),
  checkinLoad: (id: string, loadId: string, data: Record<string, unknown>) =>
    apiClient.patch(`/daily-sheets/${id}/loads/${loadId}/checkin`, data),
  // Post-Close Trip Correction — amend a checked-in trip's physical counts on an
  // already-closed sheet. correctionNote is mandatory (min 3 non-whitespace chars).
  correctClosedTrip: (
    sheetId: string,
    loadId: string,
    body: {
      returnedFilled: number;
      collectedEmpty: number;
      damagedOnVan: number;
      leakedOnVan: number;
      correctionNote: string;
    },
  ) => apiClient.patch(`/daily-sheets/${sheetId}/loads/${loadId}/correct-checkin`, body),
  getLoads: (id: string) =>
    apiClient.get(`/daily-sheets/${id}/loads`),
  // Cancel & redo an OPEN sheet — every write needs a reason (min 3 chars).
  getResetPreview: (id: string) =>
    apiClient.get<SheetResetPreview>(`/daily-sheets/${id}/reset-preview`).then((r) => r.data),
  resetSheet: (id: string, reason: string) =>
    apiClient.post<SheetResetSummary>(`/daily-sheets/${id}/reset`, { reason }).then((r) => r.data),
  getDeletePreview: (id: string) =>
    apiClient.get<SheetDeletePreview>(`/daily-sheets/${id}/delete-preview`).then((r) => r.data),
  deleteSheet: (id: string, reason: string) =>
    apiClient.post<SheetDeleteResult>(`/daily-sheets/${id}/delete`, { reason }).then((r) => r.data),
  reopenTrip: (id: string, loadId: string, reason: string) =>
    apiClient.post(`/daily-sheets/${id}/loads/${loadId}/reopen`, { reason }).then((r) => r.data),
  deleteTrip: (id: string, loadId: string, reason: string) =>
    apiClient.post(`/daily-sheets/${id}/loads/${loadId}/delete`, { reason }).then((r) => r.data),
  requestTripEdit: (id: string, loadId: string) =>
    apiClient.patch(`/daily-sheets/${id}/loads/${loadId}/request-edit`, {}),
  unlockTripEdit: (id: string, loadId: string, data?: { windowMinutes?: number }) =>
    apiClient.patch(`/daily-sheets/${id}/loads/${loadId}/unlock-edit`, data ?? {}),
  getCustomerDeliveryHistory: (customerId: string, limit = 6) =>
    apiClient.get(`/daily-sheets/customers/${customerId}/delivery-history`, { params: { limit } }),
  getCustomerFinancialSummary: (customerId: string, sheetId: string) =>
    apiClient.get(`/daily-sheets/customers/${customerId}/financial-summary`, { params: { sheetId } }),
  unlockDeliveryEdit: (itemId: string, data?: { windowMinutes?: number }) =>
    apiClient.patch(`/daily-sheets/items/${itemId}/unlock-edit`, data ?? {}),
  requestDeliveryEdit: (itemId: string) =>
    apiClient.patch(`/daily-sheets/items/${itemId}/request-edit`, {}),
  // Void Delivery — strikes a stop from the operational record and reverses its
  // ledger effect. voidNote is required (min 3 chars) only when voidReason === 'OTHER'.
  voidDelivery: (itemId: string, body: { voidReason: string; voidNote?: string }) =>
    apiClient.post(`/daily-sheets/items/${itemId}/void`, body),
  // Edit Closed-Sheet Delivery — amend the figures of an already-recorded
  // COMPLETED/EMPTY_ONLY delivery on a closed sheet (one row, not void + re-add).
  // correctionNote is mandatory (min 3 non-whitespace chars).
  correctClosedDelivery: (
    itemId: string,
    body: {
      filledDropped: number;
      emptyReceived: number;
      filledReceived: number;
      cashCollected: number;
      priceOverride?: number;
      correctionNote: string;
    },
  ) => apiClient.patch(`/daily-sheets/items/${itemId}/correct`, body),
  // Bulk Closed Delivery Repricing — retroactive rate change (management-
  // approved) on N closed deliveries for one customer. Deliberately a
  // SEPARATE endpoint from correctClosedDelivery above (driver mistakes vs a
  // business decision). Quantities are never part of this call — only the
  // rate changes. `reason` is always mandatory (min 3 chars).
  bulkRepriceClosedDeliveries: (body: {
    dailySheetItemIds: string[];
    newPricePerBottle: number;
    reason: string;
  }) => apiClient.post('/daily-sheets/items/bulk-reprice', body),
  // Delivery failure photo
  uploadDeliveryPhoto: (file: File): Promise<{ key: string }> => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient
      .post<{ key: string }>('/daily-sheets/items/upload-photo', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      .then((r) => r.data);
  },
  getDeliveryPhotoUrl: (itemId: string) =>
    apiClient.get<{ signedUrl: string }>(`/daily-sheets/items/${itemId}/photo-url`),
  downloadReceipt: (itemId: string) =>
    apiClient.get(`/daily-sheets/items/${itemId}/receipt`, { responseType: 'blob' }),
  downloadReceiptsZip: (sheetId: string) =>
    apiClient.get<Blob>(`/daily-sheets/${sheetId}/receipts`, { responseType: 'blob' }),
  resendReceipt: (itemId: string) =>
    apiClient.post<{ queued: boolean }>(`/daily-sheets/items/${itemId}/resend-receipt`),
  // Bulk import
  downloadBulkImportTemplate: (sheetId: string) =>
    apiClient.get('/daily-sheets/bulk-import/template', {
      params: { sheetId },
      responseType: 'blob',
    }),
  previewBulkImport: (sheetId: string, file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.post<SheetImportPreviewResponse>(
      '/daily-sheets/bulk-import/preview',
      formData,
      { params: { sheetId }, headers: { 'Content-Type': undefined } },
    );
  },
  confirmBulkImport: (sheetId: string, rows: ImportRowConfirmDto[]) =>
    apiClient.post<SheetImportConfirmResponse>(
      '/daily-sheets/bulk-import/confirm',
      { rows },
      { params: { sheetId } },
    ),
  // Global bulk import
  downloadGlobalBulkImportTemplate: () =>
    apiClient.get('/daily-sheets/bulk-import/global-template', {
      responseType: 'blob',
    }),
  previewGlobalBulkImport: (file: File, date: string) => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.post<GlobalImportPreviewResponse>(
      `/daily-sheets/bulk-import/global-preview?date=${encodeURIComponent(date)}`,
      formData,
      { headers: { 'Content-Type': undefined } },
    );
  },
  confirmGlobalBulkImport: (groups: GlobalImportGroupDto[]) =>
    apiClient.post<GlobalImportConfirmResponse>(
      '/daily-sheets/bulk-import/global-confirm',
      { groups },
    ),
  // CSV export
  getExportPreview: (data: { date: string; vanIds?: string[]; exportType?: ExportType }) =>
    apiClient.post('/daily-sheets/export/preview', data).then((r) => r.data),
  downloadExportCsv: (date: string, vanIds?: string[], exportType?: ExportType) =>
    apiClient.get('/daily-sheets/export/csv', {
      params: { date, vanIds: vanIds?.length ? vanIds.join(',') : undefined, exportType },
      responseType: 'blob',
    }),
};
