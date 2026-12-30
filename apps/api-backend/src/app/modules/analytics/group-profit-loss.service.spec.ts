import { AnalyticsService } from './analytics.service';
import { GroupProfitLossService } from './group-profit-loss.service';
import { ProfitLossService } from './profit-loss.service';

/** Group-wise analytics Phase 2 and 3 (docs/features/group-wise-analytics.md §4.4, §7). */

const DAY = new Date('2026-12-10T00:00:00.000Z');
const COST = [
  { kind: 'BOTTLE', productId: 'p1', costPerUnit: 30, effectiveFrom: new Date('2026-01-01'), effectiveTo: null },
  { kind: 'CAP', productId: 'p1', costPerUnit: 10, effectiveFrom: new Date('2026-01-01'), effectiveTo: null },
];
const GROUPS = [
  { id: 'g1', name: 'DHA', parentId: null, deletedAt: null },
  { id: 'g1a', name: 'Phase 5', parentId: 'g1', deletedAt: null },
  { id: 'g2', name: 'Gulshan', parentId: null, deletedAt: null },
];
const CUSTOMERS = [
  { id: 'c1', groupId: 'g1', subGroupId: 'g1a', isActive: true },
  { id: 'c2', groupId: 'g1', subGroupId: null, isActive: true },
  { id: 'c3', groupId: 'g2', subGroupId: null, isActive: true },
  { id: 'c4', groupId: null, subGroupId: null, isActive: true },
];
const BOTTLES: Record<string, number> = { c1: 10, c2: 20, c3: 30, c4: 40 };

const company = {
  month: '2026-12',
  summary: { saleAmount: 10000, totalExpenses: 5000, saleProfit: 5000 },
  domains: [
    { categories: [{ key: 'BOTTLE_REFILL_PAYMENT', amount: 2000 }, { key: 'CAPS_PURCHASED', amount: 1000 }] },
    { categories: [{ key: 'FUEL', amount: 2000 }] },
  ],
};

function setup(opts: { enabled?: boolean; costs?: typeof COST; bottles?: Record<string, number> } = {}) {
  const bottles = opts.bottles ?? BOTTLES;
  const ids = Object.keys(bottles);
  const prisma = {
    vendor: { findUnique: jest.fn().mockResolvedValue({ customerGroupingEnabled: opts.enabled ?? true }) },
    customerGroup: { findMany: jest.fn().mockResolvedValue(GROUPS) },
    customer: { findMany: jest.fn().mockResolvedValue(CUSTOMERS) },
    transaction: {
      groupBy: jest.fn(async ({ where }: any) =>
        ids.map((id) => ({
          customerId: id,
          _sum:
            where.type === 'DELIVERY'
              ? { amount: bottles[id] * 100, filledDropped: bottles[id], filledReceived: 0 }
              : { amount: -bottles[id] * 50 },
        })),
      ),
    },
    dailySheetItem: {
      findMany: jest.fn().mockResolvedValue(
        ids.filter((id) => bottles[id] > 0).map((id) => ({ customerId: id, productId: 'p1', filledDropped: bottles[id], dailySheet: { date: DAY } })),
      ),
    },
    productCost: { findMany: jest.fn().mockResolvedValue(opts.costs ?? COST) },
  };
  const cache = { vendorKey: (v: string, k: string) => `${v}:${k}`, get: jest.fn().mockResolvedValue(null), set: jest.fn() };
  const profitLoss = { getProfitLoss: jest.fn().mockResolvedValue(company) };
  return { svc: new GroupProfitLossService(prisma as any, cache as any, profitLoss as any), prisma, profitLoss };
}

const sum = (rows: any[], key: string) => Math.round(rows.reduce((s, r) => s + r[key], 0) * 100) / 100;

describe('GroupProfitLossService.getByGroup', () => {
  it('does nothing for a vendor without grouping', async () => {
    const h = setup({ enabled: false });
    await expect(h.svc.getByGroup('v1', '2026-12')).resolves.toEqual({ enabled: false });
    expect(h.profitLoss.getProfitLoss).not.toHaveBeenCalled();
    expect(h.prisma.customer.findMany).not.toHaveBeenCalled();
  });

  it('splits sale exactly and shared expenses by bottles', async () => {
    const res: any = await setup().svc.getByGroup('v1', '2026-12');
    expect(res.company).toMatchObject({ sharedExpenses: 2000, plantCapsPaid: 3000, plantCapsCost: 4000 });
    const [dha, gulshan, none] = res.segments;
    expect(dha).toMatchObject({ name: 'DHA', sale: 3000, received: 1500, bottles: 30, directCost: 1200, directProfit: 1800, sharePercent: 30, sharedExpense: 600, estimatedNet: 1200 });
    expect(gulshan).toMatchObject({ name: 'Gulshan', sale: 3000, sharePercent: 30 });
    expect(none).toMatchObject({ id: 'none', sale: 4000, sharePercent: 40 });
    for (const key of ['sale', 'received', 'bottles', 'sharedExpense', 'sharePercent', 'estimatedNet']) {
      expect([key, sum(res.segments, key)]).toEqual([key, res.total[key]]);
    }
    expect(res.total.sale).toBe(10000);
    expect(res.total.sharePercent).toBe(100);
  });

  it('sub-groups plus "No sub-group" add up to the group', async () => {
    const res: any = await setup().svc.getByGroup('v1', '2026-12');
    const dha = res.segments[0];
    expect(dha.subSegments.map((s: any) => s.name)).toEqual(['Phase 5', 'No sub-group']);
    for (const key of ['sale', 'received', 'bottles', 'sharedExpense', 'estimatedNet']) {
      expect([key, sum(dha.subSegments, key)]).toEqual([key, dha[key]]);
    }
  });

  it('a group with net returned bottles gets no share and shares still total 100%', async () => {
    const res: any = await setup({ bottles: { c1: 10, c2: 0, c3: -5, c4: 30 } }).svc.getByGroup('v1', '2026-12');
    expect(res.segments[1].sharePercent).toBe(0);
    expect(res.total.sharePercent).toBe(100);
  });

  it('no bottles at all: share and estimated net are null', async () => {
    const res: any = await setup({ bottles: { c1: 0, c2: 0, c3: 0, c4: 0 } }).svc.getByGroup('v1', '2026-12');
    expect(res.total).toMatchObject({ sharePercent: null, sharedExpense: null, estimatedNet: null });
  });

  it('0% cost coverage gives null profit, never a fabricated one', async () => {
    const res: any = await setup({ costs: [] }).svc.getByGroup('v1', '2026-12');
    expect(res.total).toMatchObject({ directCost: null, directProfit: null, estimatedNet: null, costCoverage: 0 });
  });
});

describe('Staff and Operations group scope', () => {
  const make = (enabled: boolean) => {
    const calls: Record<string, any> = {};
    const list = (name: string, rows: any[] = []) => ({
      findMany: jest.fn(async (args: any) => {
        calls[name] = args;
        return rows;
      }),
    });
    const prisma: any = {
      vendor: { findUnique: jest.fn().mockResolvedValue({ customerGroupingEnabled: enabled }) },
      customerGroup: { count: jest.fn().mockResolvedValue(1), findFirst: jest.fn().mockResolvedValue({ id: 'g1' }) },
      dailySheet: list('sheets', [
        { driverId: 'd1', driver: { id: 'd1', name: 'A', role: 'DRIVER' }, items: [{ status: 'COMPLETED', filledDropped: 2, cashCollected: 100 }] },
        { driverId: 'd2', driver: { id: 'd2', name: 'B', role: 'DRIVER' }, items: [] },
      ]),
      staffAttendance: list('attendance'),
      van: list('van'),
      fuelLog: list('fuel'),
      vehicleDailyCheck: list('checks'),
      expense: { aggregate: jest.fn(async () => ((calls.maintenance = true), { _sum: {} })) },
      damageCase: list('damage'),
      customerTicket: list('tickets'),
      reminderSendLog: list('reminders'),
    };
    const cache = { vendorKey: (v: string, k: string) => `${v}:${k}`, get: jest.fn().mockResolvedValue(null), set: jest.fn() };
    return { svc: new AnalyticsService(prisma, cache as any, {} as any), calls };
  };

  it.each(['getStaff', 'getOperations'] as const)('%s: grouping off ignores the group params completely', async (method) => {
    const base = make(false);
    const sent = make(false);
    const a = await base.svc[method]('v1', '2026-12-01', '2026-12-31');
    const b = await sent.svc[method]('v1', '2026-12-01', '2026-12-31', undefined, 'g1');
    expect(b).toStrictEqual(a);
    expect(sent.calls).toStrictEqual(base.calls);
  });

  it('staff: only the group’s stops, no attendance, idle drivers left out', async () => {
    const h = make(true);
    const res: any = await h.svc.getStaff('v1', undefined, undefined, undefined, 'g1');
    expect(h.calls.sheets.include.items.where.customer).toEqual({ groupId: 'g1' });
    expect(res.staff.map((s: any) => s.userId)).toEqual(['d1']);
    expect(res.attendance).toBeNull();
    expect(h.calls.attendance).toBeUndefined();
  });

  it('operations: damage and tickets scoped, fleet and reminders not queried', async () => {
    const h = make(true);
    const res: any = await h.svc.getOperations('v1', undefined, undefined, undefined, 'g1');
    expect(res).toMatchObject({ scoped: true, fleet: null, reminders: null });
    expect(h.calls.damage.where.customer).toEqual({ groupId: 'g1' });
    expect(h.calls.tickets.where.customer).toEqual({ groupId: 'g1' });
    for (const name of ['van', 'fuel', 'checks', 'maintenance', 'reminders']) expect(h.calls[name]).toBeUndefined();
  });
});

describe('ProfitLossService.getPayments group scope', () => {
  const run = async (enabled: boolean, groupId?: string) => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      vendor: { findUnique: jest.fn().mockResolvedValue({ customerGroupingEnabled: enabled }) },
      customerGroup: { count: jest.fn().mockResolvedValue(1), findFirst: jest.fn().mockResolvedValue({ id: 'g1' }) },
      transaction: { findMany, aggregate: jest.fn().mockResolvedValue({ _sum: {}, _count: { _all: 0 } }) },
    };
    await new ProfitLossService(prisma as any, {} as any, {} as any).getPayments('v1', '2026-12', 'ALL', 1, 20, groupId);
    return findMany.mock.calls[0][0].where;
  };

  it('filters by the group, and not at all when grouping is off', async () => {
    expect((await run(true, 'g1')).customer).toEqual({ is: { groupId: 'g1' } });
    expect(await run(false, 'g1')).toStrictEqual(await run(false));
  });
});
