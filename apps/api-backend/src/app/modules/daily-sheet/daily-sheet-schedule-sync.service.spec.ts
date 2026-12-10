import { ConflictException, NotFoundException } from '@nestjs/common';
import { DailySheetScheduleSyncService } from './daily-sheet-schedule-sync.service';
import type { AuthUser } from '@water-supply-crm/types';

const TODAY = new Date();
TODAY.setHours(12, 0, 0, 0);
const YESTERDAY = new Date(TODAY.getTime() - 86400000);

const user = { userId: 'u1', vendorId: 'v1', name: 'Admin' } as unknown as AuthUser;

const cust = (name: string) => ({ name, customerCode: `C-${name}` });

function item(over: Record<string, unknown> = {}) {
  return {
    id: 'i-' + Math.random().toString(36).slice(2, 8),
    customerId: 'c1',
    status: 'PENDING',
    deliveryType: 'SCHEDULED',
    sourceOrderId: null,
    carriedFromItemId: null,
    isCorrection: false,
    filledDropped: 0,
    emptyReceived: 0,
    filledReceived: 0,
    cashCollected: 0,
    depositCashCollected: 0,
    depositBottlesCollected: 0,
    depositBottlesReturned: 0,
    recordedAt: null,
    deliveredAt: null,
    customer: cust('X'),
    deliveryIssue: null,
    _count: { transactions: 0, damageCases: 0, notes: 0, repricingItems: 0, depositEntries: 0, moveLogs: 0 },
    ...over,
  };
}

interface World {
  sheet?: Record<string, unknown> | null;
  schedules?: { customerId: string; routeSequence: number | null; customer: { name: string; customerCode: string } }[];
  items?: ReturnType<typeof item>[];
  other?: Record<string, unknown>[];
  product?: { id: string } | null;
}

function buildDb(w: World) {
  const created: unknown[] = [];
  const db: any = {
    dailySheet: {
      findFirst: jest.fn().mockResolvedValue(
        w.sheet === undefined
          ? { id: 's1', vanId: 'van1', date: TODAY, isClosed: false, kind: 'ROUTE', van: { plateNumber: 'ABC-1' } }
          : w.sheet,
      ),
      findMany: jest.fn().mockResolvedValue([{ id: 's1' }]),
    },
    customerDeliverySchedule: {
      findMany: jest.fn().mockResolvedValue(w.schedules ?? []),
    },
    dailySheetItem: {
      findMany: jest.fn().mockImplementation((args: any) =>
        Promise.resolve(args.where.dailySheetId ? (w.items ?? []) : (w.other ?? [])),
      ),
      aggregate: jest.fn().mockResolvedValue({ _max: { sequence: 5 } }),
      create: jest.fn().mockImplementation((args: any) => {
        created.push(args.data);
        return Promise.resolve({ id: 'new-' + created.length });
      }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    van: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
    product: { findFirst: jest.fn().mockResolvedValue(w.product === undefined ? { id: 'p1' } : w.product) },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
  };
  db.$transaction.mockImplementation((fn: any) => fn(db));
  return { db, created };
}

function build(w: World) {
  const { db, created } = buildDb(w);
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const sheets = {
    moveDeliveryItems: jest.fn().mockResolvedValue({}),
    ensureSheetForVanDate: jest.fn().mockResolvedValue({ sheet: { id: 'new-sheet', isClosed: false }, createdNewSheet: true }),
  };
  const svc = new DailySheetScheduleSyncService(db, audit as any, sheets as any);
  return { svc, db, audit, sheets, created };
}

const sched = (customerId: string, name: string, routeSequence: number | null = null) => ({
  customerId,
  routeSequence,
  customer: cust(name),
});

describe('DailySheetScheduleSyncService.computePlan', () => {
  it('404 when sheet is missing', async () => {
    const { svc } = build({ sheet: null });
    await expect(svc.preview('v1', 's1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it.each([
    ['closed', { isClosed: true }],
    ['walk-in', { kind: 'WALK_IN' }],
    ['past-date', { date: new Date(YESTERDAY.getTime() - 86400000) }],
  ])('%s sheet is ineligible and plans nothing', async (_n, over) => {
    const { svc, db } = build({
      sheet: { id: 's1', vanId: 'van1', date: TODAY, isClosed: false, kind: 'ROUTE', van: { plateNumber: 'A' }, ...over },
      schedules: [sched('c1', 'A')],
    });
    const plan = await svc.preview('v1', 's1');
    expect(plan.eligible).toBe(false);
    expect(plan.ineligibleReason).toBeTruthy();
    expect(plan.hasChanges).toBe(false);
    expect(db.customerDeliverySchedule.findMany).not.toHaveBeenCalled();
  });

  it('queries the schedule with the sheet van, weekday and active customers (same as generation)', async () => {
    const { svc, db } = build({});
    await svc.preview('v1', 's1');
    expect(db.customerDeliverySchedule.findMany.mock.calls[0][0].where).toEqual({
      vanId: 'van1',
      dayOfWeek: TODAY.getDay(),
      customer: { vendorId: 'v1', isActive: true },
    });
  });

  it('ADD: scheduled customer missing from sheet', async () => {
    const { svc } = build({ schedules: [sched('c1', 'A', 3)], items: [] });
    const plan = await svc.preview('v1', 's1');
    expect(plan.add.map((r) => r.customerId)).toEqual(['c1']);
    expect(plan.hasChanges).toBe(true);
  });

  it('no-op when every scheduled customer is already on the sheet', async () => {
    const { svc } = build({
      schedules: [sched('c1', 'A')],
      items: [item({ customerId: 'c1' })],
    });
    const plan = await svc.preview('v1', 's1');
    expect(plan.hasChanges).toBe(false);
  });

  it('an ON_DEMAND / any active item counts as "already on the sheet" (no duplicate ADD)', async () => {
    const { svc } = build({
      schedules: [sched('c1', 'A')],
      items: [item({ customerId: 'c1', deliveryType: 'ON_DEMAND', sourceOrderId: 'o1' })],
    });
    expect((await svc.preview('v1', 's1')).add).toHaveLength(0);
  });

  it('SKIP (not re-add) a customer whose only item was CANCELLED / VOIDED', async () => {
    const { svc } = build({
      schedules: [sched('c1', 'A'), sched('c2', 'B')],
      items: [item({ customerId: 'c1', status: 'CANCELLED' }), item({ customerId: 'c2', status: 'VOIDED' })],
    });
    const plan = await svc.preview('v1', 's1');
    expect(plan.add).toHaveLength(0);
    expect(plan.skipped.map((s) => s.code)).toEqual(['PREVIOUSLY_REMOVED', 'PREVIOUSLY_REMOVED']);
  });

  it('MOVE: untouched PENDING scheduled stop on another open sheet', async () => {
    const { svc } = build({
      schedules: [sched('c1', 'A')],
      other: [
        {
          id: 'old-item', customerId: 'c1', status: 'PENDING', deliveryType: 'SCHEDULED', sourceOrderId: null,
          dailySheetId: 'sOld', dailySheet: { isClosed: false, van: { plateNumber: 'OLD-9' } },
        },
      ],
    });
    const plan = await svc.preview('v1', 's1');
    expect(plan.add).toHaveLength(0);
    expect(plan.move).toEqual([
      expect.objectContaining({ customerId: 'c1', itemId: 'old-item', fromSheetId: 'sOld', fromVanPlate: 'OLD-9' }),
    ]);
  });

  it.each([
    ['already delivered elsewhere', { status: 'COMPLETED' }, 'DONE_ON_OTHER_SHEET'],
    ['order-linked elsewhere', { sourceOrderId: 'o9', deliveryType: 'ON_DEMAND' }, 'ORDER_ON_OTHER_SHEET'],
    ['other sheet closed', { dailySheet: { isClosed: true, van: { plateNumber: 'Z' } } }, 'DONE_ON_OTHER_SHEET'],
  ])('SKIP, never ADD/MOVE: %s', async (_n, over, code) => {
    const { svc } = build({
      schedules: [sched('c1', 'A')],
      other: [
        {
          id: 'old', customerId: 'c1', status: 'PENDING', deliveryType: 'SCHEDULED', sourceOrderId: null,
          dailySheetId: 'sOld', dailySheet: { isClosed: false, van: { plateNumber: 'OLD' } }, ...over,
        },
      ],
    });
    const plan = await svc.preview('v1', 's1');
    expect(plan.add).toHaveLength(0);
    expect(plan.move).toHaveLength(0);
    expect(plan.skipped[0].code).toBe(code);
  });

  describe('REMOVE / KEEP of stops whose customer left this van-day', () => {
    const run = (over: Record<string, unknown>) =>
      build({ schedules: [], items: [item({ id: 'it', customerId: 'cX', ...over })] }).svc.preview('v1', 's1');

    it('removes a pristine PENDING scheduled stop', async () => {
      const p = await run({});
      expect(p.remove.map((r) => r.itemId)).toEqual(['it']);
    });

    it.each([
      ['delivered', { status: 'COMPLETED' }, 'NOT_PENDING'],
      ['not available', { status: 'NOT_AVAILABLE' }, 'NOT_PENDING'],
      ['has drop count', { filledDropped: 2 }, 'DELIVERY_RECORDED'],
      ['has cash', { cashCollected: 10 }, 'DELIVERY_RECORDED'],
      ['has deposit cash', { depositCashCollected: 5 }, 'DELIVERY_RECORDED'],
      ['has recordedAt', { recordedAt: new Date() }, 'DELIVERY_RECORDED'],
      ['has issue', { deliveryIssue: { id: 'di' } }, 'HAS_LINKED_RECORDS'],
      ['has conversation message', { _count: { transactions: 0, damageCases: 0, notes: 1, repricingItems: 0, depositEntries: 0, moveLogs: 0 } }, 'HAS_LINKED_RECORDS'],
      ['has transaction', { _count: { transactions: 1, damageCases: 0, notes: 0, repricingItems: 0, depositEntries: 0, moveLogs: 0 } }, 'HAS_LINKED_RECORDS'],
      ['was moved here manually', { _count: { transactions: 0, damageCases: 0, notes: 0, repricingItems: 0, depositEntries: 0, moveLogs: 1 } }, 'MOVED_HERE_MANUALLY'],
    ])('KEEPS (never removes): %s', async (_n, over, code) => {
      const p = await run(over);
      expect(p.remove).toHaveLength(0);
      expect(p.kept.map((k) => k.code)).toEqual([code]);
    });

    it.each([
      ['on-demand', { deliveryType: 'ON_DEMAND' }],
      ['order-sourced', { sourceOrderId: 'o1' }],
      ['carried forward', { carriedFromItemId: 'old' }],
      ['correction', { isCorrection: true }],
      ['already cancelled', { status: 'CANCELLED' }],
    ])('ignores (neither remove nor kept-warning): %s', async (_n, over) => {
      const p = await run(over);
      expect(p.remove).toHaveLength(0);
      expect(p.kept).toHaveLength(0);
    });
  });

  it('planHash is stable and changes with the plan', async () => {
    const a = await build({ schedules: [sched('c1', 'A')] }).svc.preview('v1', 's1');
    const b = await build({ schedules: [sched('c1', 'A')] }).svc.preview('v1', 's1');
    const c = await build({ schedules: [sched('c1', 'A'), sched('c2', 'B')] }).svc.preview('v1', 's1');
    expect(a.planHash).toBe(b.planHash);
    expect(a.planHash).not.toBe(c.planHash);
  });
});

describe('DailySheetScheduleSyncService.apply', () => {
  const world = (): World => ({
    schedules: [sched('c1', 'A', 1), sched('c2', 'B', 2), sched('c3', 'C', 3)],
    items: [item({ id: 'gone', customerId: 'cOld' })],
    other: [
      {
        id: 'mv', customerId: 'c3', status: 'PENDING', deliveryType: 'SCHEDULED', sourceOrderId: null,
        dailySheetId: 'sOld', dailySheet: { isClosed: false, van: { plateNumber: 'OLD' } },
      },
    ],
  });

  it('rejects ineligible sheets with 409', async () => {
    const { svc } = build({ sheet: { id: 's1', vanId: 'van1', date: TODAY, isClosed: true, kind: 'ROUTE', van: { plateNumber: 'A' } } });
    await expect(svc.apply(user, 's1', { planHash: 'x'.repeat(10) })).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects a stale planHash with 409 and writes nothing', async () => {
    const { svc, db, sheets } = build(world());
    await expect(svc.apply(user, 's1', { planHash: 'stale-hash-value' })).rejects.toBeInstanceOf(ConflictException);
    expect(db.dailySheetItem.create).not.toHaveBeenCalled();
    expect(db.dailySheetItem.deleteMany).not.toHaveBeenCalled();
    expect(sheets.moveDeliveryItems).not.toHaveBeenCalled();
  });

  it('adds (appended after max sequence, SCHEDULED/PENDING, default product), removes, moves, audits', async () => {
    const { svc, db, created, sheets, audit } = build(world());
    db.dailySheetItem.deleteMany.mockResolvedValue({ count: 1 });
    const plan = await svc.preview('v1', 's1');
    const res = await svc.apply(user, 's1', { planHash: plan.planHash });

    expect(created).toEqual([
      { dailySheetId: 's1', customerId: 'c1', productId: 'p1', sequence: 6, deliveryType: 'SCHEDULED', status: 'PENDING' },
      { dailySheetId: 's1', customerId: 'c2', productId: 'p1', sequence: 7, deliveryType: 'SCHEDULED', status: 'PENDING' },
    ]);
    expect(db.dailySheetItem.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['gone'] }, dailySheetId: 's1', status: 'PENDING' },
    });
    expect(sheets.moveDeliveryItems).toHaveBeenCalledWith(user, {
      itemIds: ['mv'],
      destinationVanId: 'van1',
      destinationDate: TODAY.toISOString(),
      note: 'Schedule sync',
    });
    expect(res).toEqual({ sheetId: 's1', added: 2, removed: 1, moved: 1, failedMoves: [] });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DAILY_SHEET_SCHEDULE_SYNCED', entity: 'DailySheet', entityId: 's1' }),
    );
  });

  it('excludeCustomerIds leaves those customers untouched', async () => {
    const { svc, created, sheets, db } = build(world());
    const plan = await svc.preview('v1', 's1');
    const res = await svc.apply(user, 's1', { planHash: plan.planHash, excludeCustomerIds: ['c1', 'c3', 'cOld'] });
    expect(created.map((c: any) => c.customerId)).toEqual(['c2']);
    expect(sheets.moveDeliveryItems).not.toHaveBeenCalled();
    expect(db.dailySheetItem.deleteMany).not.toHaveBeenCalled();
    expect(res.added).toBe(1);
  });

  it('a failing move is reported, does not throw, and other work is kept', async () => {
    const { svc, sheets } = build(world());
    sheets.moveDeliveryItems.mockRejectedValueOnce(new ConflictException('already has a delivery'));
    const plan = await svc.preview('v1', 's1');
    const res = await svc.apply(user, 's1', { planHash: plan.planHash });
    expect(res.added).toBe(2);
    expect(res.moved).toBe(0);
    expect(res.failedMoves).toEqual([
      { customerId: 'c3', customerName: 'C', message: 'already has a delivery' },
    ]);
  });

  it('409 and no add when no active product exists', async () => {
    const { svc, db } = build({ ...world(), product: null });
    const plan = await svc.preview('v1', 's1');
    await expect(svc.apply(user, 's1', { planHash: plan.planHash })).rejects.toBeInstanceOf(ConflictException);
    expect(db.dailySheetItem.create).not.toHaveBeenCalled();
  });

  it('is idempotent: second apply on the synced sheet has nothing to do', async () => {
    const w: World = { schedules: [sched('c1', 'A')], items: [] };
    const { svc, db } = build(w);
    const plan1 = await svc.preview('v1', 's1');
    await svc.apply(user, 's1', { planHash: plan1.planHash });
    // after apply the sheet contains c1
    w.items = [item({ customerId: 'c1' })];
    const plan2 = await svc.preview('v1', 's1');
    expect(plan2.hasChanges).toBe(false);
    expect(db.dailySheetItem.create).toHaveBeenCalledTimes(1);
  });
});

describe('DailySheetScheduleSyncService.getHints', () => {
  it('empty input → no queries', async () => {
    const { svc, db } = build({});
    expect(await svc.getHints('v1', [])).toEqual({ sheets: [], missingSheets: [] });
    expect(db.dailySheet.findMany).not.toHaveBeenCalled();
  });

  it('returns only sheets with changes for the edited customers and ignores others', async () => {
    const { svc, db } = build({ schedules: [sched('c1', 'A'), sched('c9', 'Z')], items: [] });
    db.customerDeliverySchedule.findMany
      .mockResolvedValueOnce([{ vanId: 'van1' }]) // getHints' own van lookup
      .mockResolvedValue([sched('c1', 'A'), sched('c9', 'Z')]); // computePlan
    const { sheets } = await svc.getHints('v1', ['c1']);
    expect(sheets).toHaveLength(1);
    expect(sheets[0]).toMatchObject({ sheetId: 's1', addCount: 1, moveCount: 0, removeCount: 0 });
  });

  it('swallows per-sheet errors (hints are advisory)', async () => {
    const { svc, db } = build({});
    db.customerDeliverySchedule.findMany.mockResolvedValueOnce([{ vanId: 'van1' }]);
    db.dailySheet.findFirst.mockRejectedValueOnce(new Error('boom'));
    await expect(svc.getHints('v1', ['c1'])).resolves.toEqual({ sheets: [], missingSheets: [] });
  });

  it('reports a van that has the edited customer scheduled today but no sheet', async () => {
    const { svc, db } = build({});
    db.customerDeliverySchedule.findMany.mockResolvedValueOnce([{ vanId: 'vanC' }]);
    db.dailySheet.findMany.mockResolvedValueOnce([]);
    db.van.findMany.mockResolvedValueOnce([
      {
        id: 'vanC', plateNumber: 'C-3', dailySheets: [],
        deliverySchedules: [{ customerId: 'c1', customer: { name: 'A' } }, { customerId: 'cOther', customer: { name: 'Q' } }],
      },
      { id: 'vanD', plateNumber: 'D-4', dailySheets: [{ id: 'x' }], deliverySchedules: [{ customerId: 'c1', customer: { name: 'A' } }] },
    ]);
    const { missingSheets } = await svc.getHints('v1', ['c1']);
    expect(missingSheets).toEqual([
      expect.objectContaining({ vanId: 'vanC', vanPlate: 'C-3', customerCount: 1, customerNames: ['A'] }),
    ]);
  });
});

describe('DailySheetScheduleSyncService.createMissingSheet', () => {
  it('404 for an unknown / system / inactive van', async () => {
    const { svc } = build({});
    await expect(svc.createMissingSheet(user, 'vanX')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('409 when nobody is scheduled on the van today', async () => {
    const { svc, db, sheets } = build({});
    db.van.findFirst.mockResolvedValueOnce({ id: 'vanC', plateNumber: 'C', deliverySchedules: [] });
    await expect(svc.createMissingSheet(user, 'vanC')).rejects.toBeInstanceOf(ConflictException);
    expect(sheets.ensureSheetForVanDate).not.toHaveBeenCalled();
  });

  it('creates through the generator path and audits; reuses an existing sheet without auditing', async () => {
    const { svc, db, sheets, audit } = build({});
    db.van.findFirst.mockResolvedValue({ id: 'vanC', plateNumber: 'C', deliverySchedules: [{ customerId: 'c1' }] });
    expect(await svc.createMissingSheet(user, 'vanC')).toEqual({ sheetId: 'new-sheet', created: true });
    expect(sheets.ensureSheetForVanDate).toHaveBeenCalledWith(db, 'v1', 'vanC', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'DAILY_SHEET_CREATED_BY_SCHEDULE_SYNC' }));

    audit.log.mockClear();
    sheets.ensureSheetForVanDate.mockResolvedValueOnce({ sheet: { id: 'old', isClosed: false }, createdNewSheet: false });
    expect(await svc.createMissingSheet(user, 'vanC')).toEqual({ sheetId: 'old', created: false });
    expect(audit.log).not.toHaveBeenCalled();
  });
});
