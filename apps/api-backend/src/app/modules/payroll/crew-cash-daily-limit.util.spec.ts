import { BadRequestException } from '@nestjs/common';
import { assertCrewCashDailyLimit } from './crew-cash-daily-limit.util';

function makeDb(opts: { limit: number | null; sheetSum?: number; standaloneSum?: number }) {
  return {
    payrollVendorConfig: {
      findUnique: jest.fn().mockResolvedValue(opts.limit === null ? null : { crewCashDailyLimit: opts.limit }),
    },
    crewCashDistribution: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: opts.sheetSum ?? null } }) },
    standaloneCrewCashExpense: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: opts.standaloneSum ?? null } }) },
  };
}

const base = { vendorId: 'v1', employeeId: 'e1', day: '2026-12-10' };

describe('assertCrewCashDailyLimit', () => {
  it('is a no-op (and runs no sums) when no limit is configured', async () => {
    const db = makeDb({ limit: null });
    await expect(assertCrewCashDailyLimit(db as any, { ...base, amount: 99999 })).resolves.toBeUndefined();
    expect(db.crewCashDistribution.aggregate).not.toHaveBeenCalled();
  });

  it('allows an amount exactly equal to the limit on an empty day', async () => {
    const db = makeDb({ limit: 350 });
    await expect(assertCrewCashDailyLimit(db as any, { ...base, amount: 350 })).resolves.toBeUndefined();
  });

  it('rejects a single amount above the limit', async () => {
    const db = makeDb({ limit: 350 });
    await expect(assertCrewCashDailyLimit(db as any, { ...base, amount: 351 })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects once the day is already full (350 recorded, 350 limit)', async () => {
    const db = makeDb({ limit: 350, sheetSum: 350 });
    await expect(assertCrewCashDailyLimit(db as any, { ...base, amount: 1 })).rejects.toThrow(/already reached/);
  });

  it('counts sheet-linked AND standalone rows together and reports the remainder', async () => {
    const db = makeDb({ limit: 350, sheetSum: 200, standaloneSum: 100 });
    await expect(assertCrewCashDailyLimit(db as any, { ...base, amount: 60 })).rejects.toThrow(/at most Rs 50 more/);
    await expect(assertCrewCashDailyLimit(db as any, { ...base, amount: 50 })).resolves.toBeUndefined();
  });

  it('excludes the row being edited from its own total', async () => {
    const db = makeDb({ limit: 350 });
    await assertCrewCashDailyLimit(db as any, { ...base, amount: 300, excludeDistributionId: 'd1', excludeStandaloneId: 's1' });
    expect(db.crewCashDistribution.aggregate.mock.calls[0][0].where.id).toEqual({ not: 'd1' });
    expect(db.standaloneCrewCashExpense.aggregate.mock.calls[0][0].where.id).toEqual({ not: 's1' });
  });

  it('only sums ACTIVE standalone rows for the same employee and vendor', async () => {
    const db = makeDb({ limit: 350 });
    await assertCrewCashDailyLimit(db as any, { ...base, amount: 10 });
    const where = db.standaloneCrewCashExpense.aggregate.mock.calls[0][0].where;
    expect(where).toMatchObject({ vendorId: 'v1', employeeId: 'e1', status: 'ACTIVE' });
  });
});
