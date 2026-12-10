/**
 * Cancel & redo an open daily sheet — response shapes shared by the API and the
 * vendor dashboard (`/daily-sheets/:id/reset*`, `/daily-sheets/:id/delete*`).
 */

export interface SheetResetSummary {
  /** Stops that will be (or were) cleared. */
  stopsToReset: number;
  /** Of those: recorded as delivered / empty-only. */
  deliveredStops: number;
  /** Of those: recorded as not available / rescheduled. */
  unsuccessfulStops: number;
  /** Of those: previously voided (they come back as pending). */
  voidedStops: number;
  /** Ledger figures that will be reversed. */
  bottlesDropped: number;
  emptiesReceived: number;
  filledReceived: number;
  cashCollected: number;
  depositCashCollected: number;
  /** Stops whose WhatsApp receipt already reached the customer (cannot be recalled). */
  receiptsAlreadySent: number;
  tripCount: number;
  hasActiveTrip: boolean;
}

export interface SheetResetPreview extends SheetResetSummary {
  canReset: boolean;
  /** Human-readable reasons the reset is refused; empty when `canReset`. */
  blockers: string[];
}

export interface SheetDeletePreview {
  canDelete: boolean;
  blockers: string[];
  stopCount: number;
  /** On-demand orders that go back to the generation queue. */
  ordersToRequeue: number;
  /** Rescheduled stops handed back to the earlier sheet they came from. */
  carriedStopsToRestore: number;
  /** Odometer readings (vehicle checks) that are removed together with the sheet. */
  vehicleCheckCount: number;
  /** Vehicles whose current odometer goes back because their latest reading is removed. */
  odometerRollbacks: { vehicleId: string; plateNumber: string; from: number; to: number }[];
}

export interface SheetDeleteResult {
  deleted: true;
  sheetId: string;
  ordersRequeued: number;
  carriedStopsRestored: number;
}
