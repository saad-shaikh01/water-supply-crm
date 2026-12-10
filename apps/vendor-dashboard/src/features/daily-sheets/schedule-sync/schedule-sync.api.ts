import { apiClient } from '@water-supply-crm/data-access';

export interface SyncAddRow { customerId: string; customerName: string; customerCode: string | null; routeSequence: number | null }
export interface SyncMoveRow { customerId: string; customerName: string; customerCode: string | null; itemId: string; fromSheetId: string; fromVanPlate: string }
export interface SyncRemoveRow { customerId: string; customerName: string; customerCode: string | null; itemId: string }
export interface SyncSkippedRow { customerId: string; customerName: string; code: string; detail: string }
export interface SyncKeptRow { customerId: string; customerName: string; itemId: string; code: string }

export interface ScheduleSyncPlan {
  sheetId: string;
  date: string;
  vanId: string;
  vanPlate: string;
  eligible: boolean;
  ineligibleReason: string | null;
  add: SyncAddRow[];
  move: SyncMoveRow[];
  remove: SyncRemoveRow[];
  skipped: SyncSkippedRow[];
  kept: SyncKeptRow[];
  hasChanges: boolean;
  planHash: string;
}

export interface ScheduleSyncApplyResult {
  sheetId: string;
  added: number;
  removed: number;
  moved: number;
  failedMoves: { customerId: string; customerName: string; message: string }[];
}

export interface ScheduleSyncSheetHint {
  sheetId: string;
  date: string;
  vanId: string;
  vanPlate: string;
  addCount: number;
  moveCount: number;
  removeCount: number;
}
export interface ScheduleSyncMissingSheetHint {
  vanId: string;
  vanPlate: string;
  date: string;
  customerCount: number;
  customerNames: string[];
}
export interface ScheduleSyncHints {
  sheets: ScheduleSyncSheetHint[];
  missingSheets: ScheduleSyncMissingSheetHint[];
}

export const scheduleSyncApi = {
  preview: (sheetId: string) =>
    apiClient.get<ScheduleSyncPlan>(`/daily-sheets/${sheetId}/schedule-sync/preview`).then((r) => r.data),
  apply: (sheetId: string, body: { planHash: string; excludeCustomerIds?: string[] }) =>
    apiClient.post<ScheduleSyncApplyResult>(`/daily-sheets/${sheetId}/schedule-sync`, body).then((r) => r.data),
  hints: (customerIds: string[]) =>
    apiClient
      .get<ScheduleSyncHints>('/daily-sheets/schedule-sync/hints', { params: { customerIds: customerIds.join(',') } })
      .then((r) => r.data),
  createSheet: (vanId: string) =>
    apiClient
      .post<{ sheetId: string; created: boolean }>('/daily-sheets/schedule-sync/create-sheet', { vanId })
      .then((r) => r.data),
};
