import { BadRequestException } from '@nestjs/common';
import { Prisma, StandaloneCrewCashStatus } from '@prisma/client';
import { vendorDayEnd, vendorDayStart } from '../../common/helpers/date.util';

/** The slice of a Prisma client (or transaction client) this check reads. */
export type CrewCashLimitDb = Pick<
  Prisma.TransactionClient,
  'payrollVendorConfig' | 'crewCashDistribution' | 'standaloneCrewCashExpense'
>;

export interface CrewCashDailyLimitCheck {
  vendorId: string;
  employeeId: string;
  /** The calendar day the entry belongs to (sheet date, or the standalone entry's date). */
  day: Date | string;
  /** The amount being recorded (create) or the NEW amount (edit/correct). */
  amount: number;
  /** When editing/correcting, the row being changed — its old amount must not count against itself. */
  excludeDistributionId?: string;
  excludeStandaloneId?: string;
}

export interface CrewCashDailyStatus {
  /** Configured cap in whole rupees; null = no limit. */
  limit: number | null;
  /** Already recorded for this employee on this day (both tables, excluding the row being edited). */
  recorded: number;
}

/** Cap + what the employee already has recorded that day. Skips the sums entirely when no limit is set. */
export async function getCrewCashDailyStatus(
  db: CrewCashLimitDb,
  check: Omit<CrewCashDailyLimitCheck, 'amount'>,
): Promise<CrewCashDailyStatus> {
  const config = await db.payrollVendorConfig.findUnique({
    where: { vendorId: check.vendorId },
    select: { crewCashDailyLimit: true },
  });
  const limit = config?.crewCashDailyLimit && config.crewCashDailyLimit > 0 ? config.crewCashDailyLimit : null;
  if (limit === null) return { limit: null, recorded: 0 };

  const range = { gte: vendorDayStart(check.day), lte: vendorDayEnd(check.day) };
  const [sheetSum, standaloneSum] = await Promise.all([
    db.crewCashDistribution.aggregate({
      _sum: { amount: true },
      where: {
        vendorId: check.vendorId,
        employeeId: check.employeeId,
        date: range,
        ...(check.excludeDistributionId && { id: { not: check.excludeDistributionId } }),
      },
    }),
    db.standaloneCrewCashExpense.aggregate({
      _sum: { amount: true },
      where: {
        vendorId: check.vendorId,
        employeeId: check.employeeId,
        status: StandaloneCrewCashStatus.ACTIVE,
        date: range,
        ...(check.excludeStandaloneId && { id: { not: check.excludeStandaloneId } }),
      },
    }),
  ]);
  return { limit, recorded: (sheetSum._sum.amount ?? 0) + (standaloneSum._sum.amount ?? 0) };
}

/**
 * Vendor-wide crew cash cap per employee per calendar day (`PayrollVendorConfig.crewCashDailyLimit`,
 * owner-requested 2026-12-10). The day's total is summed across BOTH crew-cash tables — sheet-linked
 * `CrewCashDistribution` and sheet-less `StandaloneCrewCashExpense` (ACTIVE only) — so recording the
 * same employee from a sheet and from the Expense Center cannot dodge it. Off (null/0) = no-op.
 *
 * Callers should only invoke this for a NEW or INCREASED amount, or when the employee/day changes;
 * lowering an entry must stay possible even if history already sits above a newly-set limit.
 */
export async function assertCrewCashDailyLimit(db: CrewCashLimitDb, check: CrewCashDailyLimitCheck): Promise<void> {
  const { limit, recorded } = await getCrewCashDailyStatus(db, check);
  if (limit === null || recorded + check.amount <= limit) return;

  const remaining = Math.max(0, limit - recorded);
  throw new BadRequestException(
    remaining === 0
      ? `Daily crew cash limit of Rs ${limit} per employee is already reached for this day (Rs ${recorded} recorded).`
      : `Daily crew cash limit is Rs ${limit} per employee. Rs ${recorded} is already recorded for this day, so at most Rs ${remaining} more can be added.`,
  );
}
