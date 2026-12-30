import { BadRequestException } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';

/**
 * Group-wise analytics, Phase 1 (docs/features/group-wise-analytics.md §2, §7).
 * The most important rule: without an active group scope, every query, cache key
 * and response must be exactly what a request with no group params produces.
 */

const VENDOR = 'vendor-1';
const DAY = new Date('2026-12-10T00:00:00.000Z');

const GROUPS = [
  { id: 'g1', vendorId: VENDOR, parentId: null as string | null },
  { id: 'g1a', vendorId: VENDOR, parentId: 'g1' },
  { id: 'g1b', vendorId: VENDOR, parentId: 'g1' },
  { id: 'g2', vendorId: VENDOR, parentId: null },
  { id: 'gx', vendorId: 'vendor-2', parentId: null },
];

/** One delivery per customer; amounts are distinct powers so any leak between segments shows up in a sum. */
const CUSTOMERS = [
  { id: 'c1', groupId: 'g1', subGroupId: 'g1a', bottles: 1 },
  { id: 'c2', groupId: 'g1', subGroupId: 'g1b', bottles: 2 },
  { id: 'c3', groupId: 'g1', subGroupId: null, bottles: 4 },
  { id: 'c4', groupId: 'g2', subGroupId: null, bottles: 8 },
  { id: 'c5', groupId: null, subGroupId: null, bottles: 16 },
];

const matches = (row: any, where: any = {}) => Object.entries(where).every(([k, v]) => row[k] === v);

function setup(opts: { enabled?: boolean; groups?: typeof GROUPS } = {}) {
  const enabled = opts.enabled ?? true;
  const groups = opts.groups ?? GROUPS;
  const calls: [string, any][] = [];
  const model = (name: string, impl: Record<string, (args: any) => any>) =>
    Object.fromEntries(
      Object.entries(impl).map(([method, fn]) => [
        method,
        jest.fn(async (args: any) => {
          calls.push([`${name}.${method}`, args]);
          return fn(args);
        }),
      ]),
    );
  const inScope = (customerWhere: any) => CUSTOMERS.filter((c) => matches(c, customerWhere));
  const zero = () => ({ _sum: {} });
  const none = () => [];

  const prisma = {
    vendor: model('vendor', { findUnique: () => ({ customerGroupingEnabled: enabled }) }),
    customerGroup: model('customerGroup', {
      count: ({ where }) => groups.filter((g) => matches(g, where)).length,
      findFirst: ({ where }) => groups.find((g) => matches(g, where)) ?? null,
      findMany: () => [{ id: 'g1', name: 'DHA', deletedAt: null, children: [{ id: 'g1a', name: 'Phase 5', deletedAt: null }] }],
    }),
    transaction: model('transaction', {
      findMany: ({ where }) =>
        where.type !== 'DELIVERY'
          ? []
          : inScope(where.customer?.is).map((c) => ({
              amount: c.bottles * 100,
              createdAt: DAY,
              customerId: c.id,
              customer: { paymentType: 'CASH' },
              dailySheet: { date: DAY, vanId: 'van-1', van: { plateNumber: 'ABC-1' } },
            })),
      aggregate: zero,
      groupBy: none,
    }),
    dailySheetItem: model('dailySheetItem', {
      findMany: ({ where, select }) =>
        !select.product
          ? []
          : inScope(where.customer).map((c) => ({
              status: 'COMPLETED',
              filledDropped: c.bottles,
              filledReceived: 0,
              pricePerBottle: 100,
              cashCollected: c.bottles * 50,
              customer: { paymentType: 'CASH' },
              product: { id: 'p1', name: '19L' },
              dailySheet: { date: DAY, vanId: 'van-1', van: { plateNumber: 'ABC-1' } },
            })),
    }),
    customer: model('customer', {
      aggregate: zero,
      count: () => 0,
      findMany: ({ where }) =>
        where.financialBalance ? [] : inScope({ ...(where.groupId !== undefined && { groupId: where.groupId }) }).map((c) => ({ id: c.id, isActive: true, paymentType: 'CASH', createdAt: DAY })),
    }),
    expense: model('expense', { findMany: none, aggregate: zero }),
    dailySheet: model('dailySheet', { findMany: none }),
    dailySheetLoad: model('dailySheetLoad', { findMany: none }),
    crewCashDistribution: model('crewCashDistribution', { findMany: none }),
    payrollEntry: model('payrollEntry', { aggregate: zero }),
    sheetDiscrepancyCase: model('sheetDiscrepancyCase', { findMany: none }),
    productCost: model('productCost', {
      findMany: ({ where }) =>
        where.kind === 'BOTTLE' ? [{ productId: 'p1', costPerUnit: 40, effectiveFrom: new Date('2026-01-01'), effectiveTo: null }] : [],
    }),
    customerDeposit: model('customerDeposit', { groupBy: none }),
    customerDepositEntry: model('customerDepositEntry', { groupBy: none }),
    deliveryIssue: model('deliveryIssue', { findMany: none }),
    bottleWallet: model('bottleWallet', { aggregate: zero }),
    auditLog: model('auditLog', { count: () => 0 }),
  };

  const cacheKeys: string[] = [];
  const cache = {
    vendorKey: jest.fn((v: string, k: string) => `${v}:${k}`),
    get: jest.fn(async (k: string) => {
      cacheKeys.push(k);
      return null;
    }),
    set: jest.fn(),
  };
  const ledger = { getStats: jest.fn().mockResolvedValue({ availableBalance: 0 }) };
  const svc = new AnalyticsService(prisma as any, cache as any, ledger as any);
  return { svc, calls, cacheKeys, ledger };
}

const METHODS = ['getFinancial', 'getDeliveries', 'getCustomers'] as const;
type Method = (typeof METHODS)[number];
const FROM = '2026-12-01';
const TO = '2026-12-31';

async function run(method: Method, opts: Parameters<typeof setup>[0], vanId?: string, groupId?: string, subGroupId?: string) {
  const h = setup(opts);
  const result: any = await h.svc[method](VENDOR, FROM, TO, vanId, groupId, subGroupId);
  return { ...h, result };
}

/** Queries made for the report itself, without the scope helper's own lookups. */
const reportCalls = (calls: [string, any][]) => calls.filter(([n]) => !n.startsWith('vendor.') && !n.startsWith('customerGroup.'));

beforeAll(() => jest.useFakeTimers({ now: new Date('2026-12-30T00:00:00.000Z') }));
afterAll(() => jest.useRealTimers());

describe.each(METHODS)('AnalyticsService.%s — vendors without an active group scope are untouched', (method) => {
  describe.each([undefined, 'van-1'])('vanId=%s', (vanId) => {
    it.each([
      ['grouping OFF, group + sub-group sent', { enabled: false }, 'g1', 'g1a'],
      ['grouping OFF, another vendor’s group sent', { enabled: false }, 'gx', undefined],
      ['grouping OFF, sub-group without group', { enabled: false }, undefined, 'g1a'],
      ['grouping ON but no group created', { groups: [] as typeof GROUPS }, 'none', undefined],
    ])('%s', async (_label, opts, groupId, subGroupId) => {
      const base = await run(method, opts, vanId);
      const sent = await run(method, opts, vanId, groupId, subGroupId);

      expect(reportCalls(sent.calls)).toStrictEqual(reportCalls(base.calls));
      expect(sent.cacheKeys).toStrictEqual(base.cacheKeys);
      expect(sent.result).toStrictEqual(base.result);
      expect(sent.ledger.getStats.mock.calls).toStrictEqual(base.ledger.getStats.mock.calls);
      expect(sent.result).not.toHaveProperty('scoped');
      expect(JSON.stringify(reportCalls(sent.calls))).not.toMatch(/groupId|subGroupId/i);
    });
  });

  it('grouping ON, "All Groups": no extra query at all and the old cache key', async () => {
    const all = await run(method, {});
    expect(all.calls.some(([n]) => n.startsWith('vendor.') || n.startsWith('customerGroup.'))).toBe(false);
    const tab = method.slice(3).toLowerCase();
    expect(all.cacheKeys[0]).toMatch(new RegExp(`analytics:${tab}:${FROM}:${TO}:$`));
    expect(all.result).not.toHaveProperty('scoped');
  });

  it('a selected group gets its own cache key and scoped: true', async () => {
    const base = await run(method, {});
    const scoped = await run(method, {}, undefined, 'g1', 'g1a');
    expect(scoped.cacheKeys[0]).toBe(`${base.cacheKeys[0]}:g:g1:g1a`);
    expect(scoped.result.scoped).toBe(true);
  });

  it.each([
    ['another vendor’s group', 'gx', undefined],
    ['unknown group', 'nope', undefined],
    ['sub-group of a different group', 'g2', 'g1a'],
    ['sub-group without a group', undefined, 'g1a'],
    ['sub-group under "No group"', 'none', 'g1a'],
  ])('rejects %s before reading any report data', async (_label, groupId, subGroupId) => {
    const h = setup({});
    await expect(h.svc[method](VENDOR, FROM, TO, undefined, groupId, subGroupId)).rejects.toThrow(BadRequestException);
    expect(reportCalls(h.calls)).toHaveLength(0);
  });
});

describe('group totals add up to the company total', () => {
  const revenue = async (groupId?: string, subGroupId?: string) => {
    const { result } = await run('getFinancial', {}, undefined, groupId, subGroupId);
    const bottles = result.revenueByProduct.reduce((s: number, p: any) => s + p.bottles, 0);
    return { revenue: result.revenue.total as number, bottles: bottles as number };
  };
  const sum = (rows: { revenue: number; bottles: number }[]) =>
    rows.reduce((a, b) => ({ revenue: a.revenue + b.revenue, bottles: a.bottles + b.bottles }));

  it('all groups + No group = company', async () => {
    const parts = [await revenue('g1'), await revenue('g2'), await revenue('none')];
    expect(sum(parts)).toEqual(await revenue());
    expect(await revenue()).toEqual({ revenue: 3100, bottles: 31 });
  });

  it('all sub-groups + No sub-group = group', async () => {
    const parts = [await revenue('g1', 'g1a'), await revenue('g1', 'g1b'), await revenue('g1', 'none')];
    expect(sum(parts)).toEqual(await revenue('g1'));
  });
});

describe('scoped view', () => {
  it('nulls company-wide figures and never queries them', async () => {
    const { result, calls, ledger } = await run('getFinancial', {}, undefined, 'g1');
    for (const key of [
      'expenses', 'profit', 'profitMargin', 'payrollCost', 'netProfit', 'netProfitMargin', 'discrepancyWriteOff',
      'plantBalance', 'capBalance', 'walkInCash', 'officeCash', 'revenueByRoute', 'collectionRate',
    ]) {
      expect([key, result[key]]).toEqual([key, null]);
    }
    const queried = new Set(calls.map(([n]) => n.split('.')[0]));
    for (const m of ['expense', 'payrollEntry', 'sheetDiscrepancyCase', 'crewCashDistribution', 'dailySheet', 'dailySheetLoad']) {
      expect([m, queried.has(m)]).toEqual([m, false]);
    }
    expect(ledger.getStats).not.toHaveBeenCalled();
    expect(result.cashByVan).toEqual([{ vanId: 'van-1', plateNumber: 'ABC-1', sale: 700, cashCollected: 350 }]);
    expect(result.onDeliveryCollectionRate).toBe(50);
    expect(result.grossProfitAfterCaps).toBe(700 - 7 * 40);
  });

  it('0% cost coverage gives null direct profit, never a fabricated number', async () => {
    const { svc } = setup({});
    (svc as any).prisma.productCost.findMany.mockResolvedValue([]);
    const result: any = await svc.getFinancial(VENDOR, FROM, TO, undefined, 'g1');
    expect(result.cogs.coverage).toBe(0);
    expect(result.grossProfitAfterCaps).toBeNull();
  });

  it('van and group filters are both applied', async () => {
    const financial = await run('getFinancial', {}, 'van-1', 'g1');
    const where = (name: string, r: { calls: [string, any][] }) => r.calls.find(([n]) => n === name)![1].where;
    const vanAndGroup = { deliverySchedules: { some: { vanId: 'van-1' } }, groupId: 'g1' };
    expect(where('customer.aggregate', financial)).toMatchObject(vanAndGroup);
    expect(where('customerDeposit.groupBy', financial).customer).toEqual(vanAndGroup);
    expect(where('transaction.findMany', financial)).toMatchObject({ dailySheet: { vanId: 'van-1' }, customer: { is: { groupId: 'g1' } } });

    const deliveries = await run('getDeliveries', {}, 'van-1', 'g1');
    for (const [, args] of deliveries.calls.filter(([n]) => n === 'deliveryIssue.findMany')) {
      expect(args.where.dailySheetItem).toEqual({ dailySheet: { vanId: 'van-1' }, customer: { groupId: 'g1' } });
    }
    expect(where('bottleWallet.aggregate', deliveries).customer).toMatchObject(vanAndGroup);

    const customers = await run('getCustomers', {}, 'van-1', 'g1');
    expect(where('customer.findMany', customers)).toMatchObject(vanAndGroup);
    expect(where('auditLog.count', customers).entityId).toEqual({ in: ['c1', 'c2', 'c3'] });
  });

  it('"none" filters on null', async () => {
    const r = await run('getDeliveries', {}, undefined, 'g1', 'none');
    expect(r.calls.find(([n]) => n === 'dailySheetItem.findMany')![1].where.customer).toEqual({ groupId: 'g1', subGroupId: null });
  });
});

describe('group-options', () => {
  it('is empty when grouping is off, without reading groups', async () => {
    const h = setup({ enabled: false });
    await expect(h.svc.getGroupOptions(VENDOR)).resolves.toEqual({ enabled: false, groups: [] });
    expect(h.calls.some(([n]) => n.startsWith('customerGroup.'))).toBe(false);
  });

  it('lists this vendor’s groups with their sub-groups', async () => {
    const h = setup({});
    const res = await h.svc.getGroupOptions(VENDOR);
    expect(res.groups).toEqual([{ id: 'g1', name: 'DHA', deletedAt: null, subGroups: [{ id: 'g1a', name: 'Phase 5', deletedAt: null }] }]);
    expect(h.calls.find(([n]) => n === 'customerGroup.findMany')![1].where).toEqual({ vendorId: VENDOR, parentId: null });
  });
});
