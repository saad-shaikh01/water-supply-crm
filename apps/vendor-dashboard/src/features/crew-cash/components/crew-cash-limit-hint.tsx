'use client';

import { AlertTriangle } from 'lucide-react';
import type { CrewCashDailyLimitStatus } from '../api/crew-cash.api';

const rs = (n: number) => `₨ ${n.toLocaleString('en-PK')}`;

/**
 * True when recording `amount` on top of what is already recorded would break the vendor's daily
 * per-employee crew-cash cap. False when there is no cap, no amount yet, or the status is still loading.
 */
export function exceedsCrewCashLimit(status: CrewCashDailyLimitStatus | undefined, amount: number | undefined): boolean {
  if (!status || status.limit === null || !amount) return false;
  return status.recorded + amount > status.limit;
}

/**
 * Shows the daily crew-cash cap for the chosen employee and how much of it is left. Renders nothing when
 * no cap is configured, so forms look exactly as before for vendors that never set one.
 */
export function CrewCashLimitHint({
  status,
  amount,
}: {
  status: CrewCashDailyLimitStatus | undefined;
  amount: number | undefined;
}) {
  if (!status || status.limit === null) return null;
  const over = exceedsCrewCashLimit(status, amount);
  const remaining = status.remaining ?? 0;

  if (over) {
    return (
      <p className="flex items-start gap-1.5 text-[11px] font-medium text-destructive" role="alert">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />
        {remaining === 0
          ? `Daily limit of ${rs(status.limit)} per employee is already reached (${rs(status.recorded)} recorded).`
          : `Daily limit is ${rs(status.limit)} per employee — only ${rs(remaining)} more can be added for this day.`}
      </p>
    );
  }
  return (
    <p className="text-[11px] text-muted-foreground">
      Daily limit {rs(status.limit)} per employee · {rs(status.recorded)} recorded · {rs(remaining)} left
    </p>
  );
}
