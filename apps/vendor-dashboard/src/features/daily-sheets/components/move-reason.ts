import type { MoveReason } from '@water-supply-crm/types';

export const MOVE_REASON_LABELS: Record<MoveReason, string> = {
  VAN_BREAKDOWN: 'Van breakdown',
  DRIVER_UNAVAILABLE: 'Driver / salesman unavailable',
  OVERLOAD: 'Overload',
  STOCK_SHORTAGE: 'Stock shortage',
  ROUTE_REBALANCE: 'Route rebalance',
  OTHER: 'Other',
};

export const MOVE_REASON_OPTIONS = (Object.keys(MOVE_REASON_LABELS) as MoveReason[]).map((value) => ({
  value,
  label: MOVE_REASON_LABELS[value],
}));

export const moveReasonLabel = (reason?: MoveReason | null) => (reason ? MOVE_REASON_LABELS[reason] : null);
