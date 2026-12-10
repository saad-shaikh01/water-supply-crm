import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@water-supply-crm/database';
import type { AuthUser } from '@water-supply-crm/types';
import { AuditService } from '../audit/audit.service';
import { DailySheetService } from './daily-sheet.service';

type Db = Prisma.TransactionClient | PrismaService;

export type ScheduleSyncSkipCode = 'PREVIOUSLY_REMOVED' | 'DONE_ON_OTHER_SHEET' | 'ORDER_ON_OTHER_SHEET';
export type ScheduleSyncKeptCode =
  | 'DELIVERY_RECORDED'
  | 'HAS_LINKED_RECORDS'
  | 'MOVED_HERE_MANUALLY'
  | 'NOT_PENDING';

export interface ScheduleSyncAddRow {
  customerId: string;
  customerName: string;
  customerCode: string | null;
  routeSequence: number | null;
}
export interface ScheduleSyncMoveRow {
  customerId: string;
  customerName: string;
  customerCode: string | null;
  itemId: string;
  fromSheetId: string;
  fromVanPlate: string;
}
export interface ScheduleSyncRemoveRow {
  customerId: string;
  customerName: string;
  customerCode: string | null;
  itemId: string;
}
export interface ScheduleSyncSkippedRow {
  customerId: string;
  customerName: string;
  code: ScheduleSyncSkipCode;
  detail: string;
}
export interface ScheduleSyncKeptRow {
  customerId: string;
  customerName: string;
  itemId: string;
  code: ScheduleSyncKeptCode;
}

export interface ScheduleSyncPlan {
  sheetId: string;
  date: Date;
  vanId: string;
  vanPlate: string;
  eligible: boolean;
  /** Set when `eligible` is false — safe, user-readable reason. */
  ineligibleReason: string | null;
  add: ScheduleSyncAddRow[];
  move: ScheduleSyncMoveRow[];
  remove: ScheduleSyncRemoveRow[];
  skipped: ScheduleSyncSkippedRow[];
  kept: ScheduleSyncKeptRow[];
  hasChanges: boolean;
  /** Fingerprint of add/move/remove — apply() must echo it back (409 when the sheet drifted since preview). */
  planHash: string;
}

export interface ScheduleSyncApplyInput {
  planHash: string;
  /** Customers the user un-ticked in the preview — left exactly as they are. */
  excludeCustomerIds?: string[];
}

/** A van that has customers scheduled today but NO sheet (generation skips vans with an empty schedule). */
export interface ScheduleSyncMissingSheetHint {
  vanId: string;
  vanPlate: string;
  date: string; // YYYY-MM-DD
  customerCount: number;
  customerNames: string[];
}

export interface ScheduleSyncHints {
  sheets: ScheduleSyncHint[];
  missingSheets: ScheduleSyncMissingSheetHint[];
}

export interface ScheduleSyncHint {
  sheetId: string;
  date: Date;
  vanId: string;
  vanPlate: string;
  addCount: number;
  moveCount: number;
  removeCount: number;
}

// Statuses that mean "this stop is gone" — a customer whose only item has one of
// these is NOT currently on the sheet.
const GONE_STATUSES: string[] = ['CANCELLED', 'VOIDED'];

/** "Today" the way the nightly generator computes it (PKT, pure UTC math). */
const pktToday = (): string => new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);

const startOfLocalDay = (d: Date): Date => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
};
const endOfLocalDay = (d: Date): Date => {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
};

/**
 * Schedule → open-sheet sync (owner-requested 2026-12). When a customer's van or
 * delivery day is edited AFTER today's sheet was generated, the sheet is stale.
 * This service diffs the van's schedule for the sheet's weekday against the sheet
 * and applies the difference — additively and conservatively:
 *
 *  - ADD     scheduled customer missing from the sheet (SCHEDULED/PENDING, appended).
 *  - MOVE    scheduled customer whose untouched PENDING stop sits on another open
 *            sheet of the same date (van changed) — done through the EXISTING
 *            DailySheetService.moveDeliveryItems so item ids/conversations/move-log
 *            stay intact and no double delivery can exist.
 *  - REMOVE  an untouched ("pristine") PENDING scheduled stop whose customer is no
 *            longer scheduled here. Hard-deleted (not CANCELLED) because
 *            analytics counts CANCELLED as a missed delivery. Anything with a
 *            delivery, cash, linked record, order link, or manual move is KEPT.
 *
 * It never edits generation (createSheetForVan) and creates no ledger effect.
 */
@Injectable()
export class DailySheetScheduleSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly dailySheets: DailySheetService,
  ) {}

  // ───────────────────────────── plan (read-only) ─────────────────────────────

  async preview(vendorId: string, sheetId: string): Promise<ScheduleSyncPlan> {
    return this.computePlan(this.prisma, vendorId, sheetId);
  }

  async computePlan(db: Db, vendorId: string, sheetId: string): Promise<ScheduleSyncPlan> {
    const sheet = await db.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      select: {
        id: true,
        vanId: true,
        date: true,
        isClosed: true,
        kind: true,
        van: { select: { plateNumber: true } },
      },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');

    const empty = (reason: string): ScheduleSyncPlan => ({
      sheetId: sheet.id,
      date: sheet.date,
      vanId: sheet.vanId,
      vanPlate: sheet.van.plateNumber,
      eligible: false,
      ineligibleReason: reason,
      add: [],
      move: [],
      remove: [],
      skipped: [],
      kept: [],
      hasChanges: false,
      planHash: DailySheetScheduleSyncService.hashPlan([], [], []),
    });

    if (sheet.kind !== 'ROUTE') return empty('Only route sheets can be synced with the delivery schedule');
    if (sheet.isClosed) return empty('This sheet is closed');
    if (sheet.date.toISOString().slice(0, 10) < pktToday()) {
      return empty('This sheet is from a past date');
    }

    const dayOfWeek = sheet.date.getDay(); // identical derivation to sheet generation

    const schedules = await db.customerDeliverySchedule.findMany({
      where: { vanId: sheet.vanId, dayOfWeek, customer: { vendorId, isActive: true } },
      select: {
        customerId: true,
        routeSequence: true,
        customer: { select: { name: true, customerCode: true } },
      },
      orderBy: [{ routeSequence: 'asc' }, { customer: { name: 'asc' } }],
    });
    const desired = new Map(schedules.map((s) => [s.customerId, s]));

    const items = await db.dailySheetItem.findMany({
      where: { dailySheetId: sheet.id },
      select: {
        id: true,
        customerId: true,
        status: true,
        deliveryType: true,
        sourceOrderId: true,
        carriedFromItemId: true,
        isCorrection: true,
        filledDropped: true,
        emptyReceived: true,
        filledReceived: true,
        cashCollected: true,
        depositCashCollected: true,
        depositBottlesCollected: true,
        depositBottlesReturned: true,
        recordedAt: true,
        deliveredAt: true,
        customer: { select: { name: true, customerCode: true } },
        deliveryIssue: { select: { id: true } },
        _count: {
          select: {
            transactions: true,
            damageCases: true,
            notes: true,
            repricingItems: true,
            depositEntries: true,
            moveLogs: true,
          },
        },
      },
    });

    const activeItems = items.filter((i) => !GONE_STATUSES.includes(i.status));
    const activeCustomerIds = new Set(activeItems.map((i) => i.customerId));
    const goneCustomerIds = new Set(items.filter((i) => GONE_STATUSES.includes(i.status)).map((i) => i.customerId));

    // ── customers scheduled here but not on the sheet ──
    const missingIds = [...desired.keys()].filter((id) => !activeCustomerIds.has(id));
    const otherSheetItems = missingIds.length
      ? await db.dailySheetItem.findMany({
          where: {
            customerId: { in: missingIds },
            status: { notIn: GONE_STATUSES as never[] },
            dailySheet: {
              vendorId,
              kind: 'ROUTE',
              id: { not: sheet.id },
              date: { gte: startOfLocalDay(sheet.date), lte: endOfLocalDay(sheet.date) },
            },
          },
          select: {
            id: true,
            customerId: true,
            status: true,
            deliveryType: true,
            sourceOrderId: true,
            dailySheetId: true,
            dailySheet: { select: { isClosed: true, van: { select: { plateNumber: true } } } },
          },
        })
      : [];

    const add: ScheduleSyncAddRow[] = [];
    const move: ScheduleSyncMoveRow[] = [];
    const skipped: ScheduleSyncSkippedRow[] = [];

    for (const customerId of missingIds) {
      const s = desired.get(customerId)!;
      const base = { customerId, customerName: s.customer.name, customerCode: s.customer.customerCode ?? null };

      if (goneCustomerIds.has(customerId)) {
        skipped.push({
          customerId,
          customerName: base.customerName,
          code: 'PREVIOUSLY_REMOVED',
          detail: 'Was cancelled or voided on this sheet earlier',
        });
        continue;
      }

      const elsewhere = otherSheetItems.filter((o) => o.customerId === customerId);
      if (elsewhere.length > 0) {
        const movable = elsewhere.find(
          (o) =>
            o.status === 'PENDING' &&
            o.deliveryType === 'SCHEDULED' &&
            !o.sourceOrderId &&
            !o.dailySheet.isClosed,
        );
        if (movable) {
          move.push({
            ...base,
            itemId: movable.id,
            fromSheetId: movable.dailySheetId,
            fromVanPlate: movable.dailySheet.van.plateNumber,
          });
        } else {
          const first = elsewhere[0];
          const orderLinked = elsewhere.some((o) => o.sourceOrderId);
          skipped.push({
            customerId,
            customerName: base.customerName,
            code: orderLinked ? 'ORDER_ON_OTHER_SHEET' : 'DONE_ON_OTHER_SHEET',
            detail: `Already has a ${first.status} stop today on van ${first.dailySheet.van.plateNumber}`,
          });
        }
        continue;
      }

      add.push({ ...base, routeSequence: s.routeSequence ?? null });
    }

    // ── stops on this sheet whose customer is no longer scheduled here ──
    const remove: ScheduleSyncRemoveRow[] = [];
    const kept: ScheduleSyncKeptRow[] = [];
    for (const it of activeItems) {
      if (desired.has(it.customerId)) continue;
      // Only stops the generator itself would have created are candidates.
      // Order-sourced / correction / carried-forward / ad-hoc stops are never ours to touch.
      const generatorStop =
        it.deliveryType === 'SCHEDULED' && !it.sourceOrderId && !it.carriedFromItemId && !it.isCorrection;
      if (!generatorStop) continue;

      const base = { customerId: it.customerId, customerName: it.customer.name, itemId: it.id };
      if (it._count.moveLogs > 0) {
        kept.push({ ...base, code: 'MOVED_HERE_MANUALLY' });
        continue;
      }
      if (it.status !== 'PENDING') {
        kept.push({ ...base, code: 'NOT_PENDING' });
        continue;
      }
      const hasDelivery =
        it.filledDropped > 0 ||
        it.emptyReceived > 0 ||
        it.filledReceived > 0 ||
        it.cashCollected > 0 ||
        it.depositCashCollected > 0 ||
        it.depositBottlesCollected > 0 ||
        it.depositBottlesReturned > 0 ||
        it.recordedAt !== null ||
        it.deliveredAt !== null;
      if (hasDelivery) {
        kept.push({ ...base, code: 'DELIVERY_RECORDED' });
        continue;
      }
      const c = it._count;
      const linked =
        it.deliveryIssue !== null ||
        c.transactions > 0 ||
        c.damageCases > 0 ||
        c.notes > 0 ||
        c.repricingItems > 0 ||
        c.depositEntries > 0;
      if (linked) {
        kept.push({ ...base, code: 'HAS_LINKED_RECORDS' });
        continue;
      }
      remove.push({ ...base, customerCode: it.customer.customerCode ?? null });
    }

    return {
      sheetId: sheet.id,
      date: sheet.date,
      vanId: sheet.vanId,
      vanPlate: sheet.van.plateNumber,
      eligible: true,
      ineligibleReason: null,
      add,
      move,
      remove,
      skipped,
      kept,
      hasChanges: add.length + move.length + remove.length > 0,
      planHash: DailySheetScheduleSyncService.hashPlan(add, move, remove),
    };
  }

  static hashPlan(
    add: ScheduleSyncAddRow[],
    move: ScheduleSyncMoveRow[],
    remove: ScheduleSyncRemoveRow[],
  ): string {
    const canon = JSON.stringify({
      a: add.map((r) => r.customerId).sort(),
      m: move.map((r) => `${r.customerId}:${r.itemId}`).sort(),
      r: remove.map((r) => `${r.customerId}:${r.itemId}`).sort(),
    });
    return createHash('sha256').update(canon).digest('hex').slice(0, 32);
  }

  // ───────────────────────────── apply ─────────────────────────────

  async apply(user: AuthUser, sheetId: string, input: ScheduleSyncApplyInput) {
    const vendorId = user.vendorId;
    const exclude = new Set(input.excludeCustomerIds ?? []);

    const pre = await this.computePlan(this.prisma, vendorId, sheetId);
    if (!pre.eligible) throw new ConflictException(pre.ineligibleReason ?? 'Sheet cannot be synced');
    if (pre.planHash !== input.planHash) {
      throw new ConflictException('The sheet changed since the preview was opened — please review it again.');
    }

    const result = await this.prisma.$transaction(
      async (tx) => {
        // Serialise concurrent syncs / generation touching this sheet, then
        // re-derive the plan INSIDE the lock so the apply is exactly what was previewed.
        await tx.$queryRaw`SELECT 1 FROM "DailySheet" WHERE id = ${sheetId} FOR UPDATE`;
        const plan = await this.computePlan(tx, vendorId, sheetId);
        if (!plan.eligible) throw new ConflictException(plan.ineligibleReason ?? 'Sheet cannot be synced');
        if (plan.planHash !== input.planHash) {
          throw new ConflictException('The sheet changed since the preview was opened — please review it again.');
        }

        const adds = plan.add.filter((r) => !exclude.has(r.customerId));
        const removes = plan.remove.filter((r) => !exclude.has(r.customerId));
        const moves = plan.move.filter((r) => !exclude.has(r.customerId));

        const createdItemIds: string[] = [];
        if (adds.length > 0) {
          // Same default product the generator uses.
          const defaultProduct = await tx.product.findFirst({ where: { vendorId, isActive: true } });
          if (!defaultProduct) {
            throw new ConflictException('No active product is configured for this vendor — cannot add stops');
          }
          const maxSeq = await tx.dailySheetItem.aggregate({
            where: { dailySheetId: sheetId },
            _max: { sequence: true },
          });
          let seq = (maxSeq._max.sequence ?? 0) + 1;
          for (const row of adds) {
            const created = await tx.dailySheetItem.create({
              data: {
                dailySheetId: sheetId,
                customerId: row.customerId,
                productId: defaultProduct.id,
                sequence: seq++,
                deliveryType: 'SCHEDULED',
                status: 'PENDING',
              },
              select: { id: true },
            });
            createdItemIds.push(created.id);
          }
        }

        let removedCount = 0;
        if (removes.length > 0) {
          const res = await tx.dailySheetItem.deleteMany({
            where: {
              id: { in: removes.map((r) => r.itemId) },
              dailySheetId: sheetId,
              status: 'PENDING', // belt-and-braces: never delete anything that left PENDING
            },
          });
          removedCount = res.count;
        }

        return { plan, adds, removes, moves, createdItemIds, removedCount };
      },
      { timeout: 30_000 },
    );

    // Moves reuse the existing, independently-transactional move flow.
    const moved: string[] = [];
    const failedMoves: { customerId: string; customerName: string; message: string }[] = [];
    for (const m of result.moves) {
      try {
        await this.dailySheets.moveDeliveryItems(user, {
          itemIds: [m.itemId],
          destinationVanId: result.plan.vanId,
          destinationDate: result.plan.date.toISOString(),
          note: 'Schedule sync',
        });
        moved.push(m.customerId);
      } catch (err) {
        failedMoves.push({
          customerId: m.customerId,
          customerName: m.customerName,
          message: err instanceof Error ? err.message : 'Move failed',
        });
      }
    }

    await this.audit.log({
      vendorId,
      userId: user.userId,
      userName: user.name,
      action: 'DAILY_SHEET_SCHEDULE_SYNCED',
      entity: 'DailySheet',
      entityId: sheetId,
      changes: {
        after: {
          addedCustomerIds: result.adds.map((r) => r.customerId),
          addedItemIds: result.createdItemIds,
          removedItemIds: result.removes.map((r) => r.itemId),
          removedCustomerIds: result.removes.map((r) => r.customerId),
          movedCustomerIds: moved,
          failedMoveCustomerIds: failedMoves.map((f) => f.customerId),
          excludedCustomerIds: [...exclude],
        },
      },
    });

    return {
      sheetId,
      added: result.createdItemIds.length,
      removed: result.removedCount,
      moved: moved.length,
      failedMoves,
    };
  }

  // ───────────────────────────── hints (read-only) ─────────────────────────────

  /**
   * After customers' schedules were edited: which still-open sheets (today onward)
   * would a sync change for these customers, and which vans now have scheduled
   * customers but no sheet yet? Pure read; the caller decides whether to prompt.
   * Never throws for an individual sheet — a broken sheet just yields no hint.
   */
  async getHints(vendorId: string, customerIds: string[]): Promise<ScheduleSyncHints> {
    const ids = [...new Set(customerIds)].slice(0, 500);
    if (ids.length === 0) return { sheets: [], missingSheets: [] };

    const scheduled = await this.prisma.customerDeliverySchedule.findMany({
      where: { customerId: { in: ids }, customer: { vendorId } },
      select: { vanId: true },
    });
    const vanIds = [...new Set(scheduled.map((s) => s.vanId))];

    const sheets = await this.prisma.dailySheet.findMany({
      where: {
        vendorId,
        kind: 'ROUTE',
        isClosed: false,
        date: { gte: new Date(pktToday()) },
        OR: [
          { vanId: { in: vanIds } },
          { items: { some: { customerId: { in: ids }, status: { notIn: GONE_STATUSES as never[] } } } },
        ],
      },
      select: { id: true },
      take: 60,
    });

    const wanted = new Set(ids);
    const hints: ScheduleSyncHint[] = [];
    for (const s of sheets) {
      try {
        const plan = await this.computePlan(this.prisma, vendorId, s.id);
        if (!plan.eligible) continue;
        const addCount = plan.add.filter((r) => wanted.has(r.customerId)).length;
        const moveCount = plan.move.filter((r) => wanted.has(r.customerId)).length;
        const removeCount = plan.remove.filter((r) => wanted.has(r.customerId)).length;
        if (addCount + moveCount + removeCount === 0) continue;
        hints.push({
          sheetId: plan.sheetId,
          date: plan.date,
          vanId: plan.vanId,
          vanPlate: plan.vanPlate,
          addCount,
          moveCount,
          removeCount,
        });
      } catch {
        // a hint is advisory — never surface an error for it
      }
    }

    let missingSheets: ScheduleSyncMissingSheetHint[] = [];
    try {
      missingSheets = await this.findMissingSheets(vendorId, vanIds, wanted);
    } catch {
      // advisory only
    }

    return { sheets: hints.sort((a, b) => a.date.getTime() - b.date.getTime()), missingSheets };
  }

  /** Vans (among `vanIds`) with ≥1 of `wanted` customers scheduled today but no sheet today. */
  private async findMissingSheets(
    vendorId: string,
    vanIds: string[],
    wanted: Set<string>,
  ): Promise<ScheduleSyncMissingSheetHint[]> {
    if (vanIds.length === 0) return [];
    const date = pktToday();
    const target = new Date(date);
    const dayOfWeek = target.getDay();
    const vans = await this.prisma.van.findMany({
      where: { vendorId, id: { in: vanIds }, isActive: true, isSystem: false },
      select: {
        id: true,
        plateNumber: true,
        deliverySchedules: {
          where: { dayOfWeek, customer: { vendorId, isActive: true } },
          select: { customerId: true, customer: { select: { name: true } } },
        },
        dailySheets: {
          where: { date: { gte: startOfLocalDay(target), lte: endOfLocalDay(target) } },
          select: { id: true },
          take: 1,
        },
      },
    });
    return vans
      .filter((v) => v.dailySheets.length === 0)
      .map((v) => ({ v, mine: v.deliverySchedules.filter((s) => wanted.has(s.customerId)) }))
      .filter((x) => x.mine.length > 0)
      .map(({ v, mine }) => ({
        vanId: v.id,
        vanPlate: v.plateNumber,
        date,
        customerCount: mine.length,
        customerNames: mine.map((m) => m.customer.name).slice(0, 5),
      }));
  }

  /**
   * Creates today's sheet for a van that has scheduled customers but none yet —
   * exactly what the nightly generator would have done had the schedule been
   * set earlier (same createSheetForVan path via ensureSheetForVanDate).
   */
  async createMissingSheet(user: AuthUser, vanId: string) {
    const vendorId = user.vendorId;
    const date = pktToday();
    const target = new Date(date);
    const van = await this.prisma.van.findFirst({
      where: { id: vanId, vendorId, isActive: true, isSystem: false },
      select: {
        id: true,
        plateNumber: true,
        deliverySchedules: {
          where: { dayOfWeek: target.getDay(), customer: { vendorId, isActive: true } },
          select: { customerId: true },
          take: 1,
        },
      },
    });
    if (!van) throw new NotFoundException('Van not found');
    if (van.deliverySchedules.length === 0) {
      throw new ConflictException('No customers are scheduled on this van today — nothing to create');
    }

    let ensured: { sheet: { id: string; isClosed: boolean }; createdNewSheet: boolean };
    try {
      ensured = await this.dailySheets.ensureSheetForVanDate(this.prisma, vendorId, vanId, date);
    } catch (err) {
      // Lost a race with another creator of the same (vendor, van, date) sheet — use theirs.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const existing = await this.prisma.dailySheet.findFirst({
          where: { vendorId, vanId, date: { gte: startOfLocalDay(target), lte: endOfLocalDay(target) } },
          select: { id: true, isClosed: true },
        });
        if (!existing) throw err;
        ensured = { sheet: existing, createdNewSheet: false };
      } else {
        throw err;
      }
    }

    if (ensured.createdNewSheet) {
      await this.audit.log({
        vendorId,
        userId: user.userId,
        userName: user.name,
        action: 'DAILY_SHEET_CREATED_BY_SCHEDULE_SYNC',
        entity: 'DailySheet',
        entityId: ensured.sheet.id,
        changes: { after: { vanId, date } },
      });
    }
    return { sheetId: ensured.sheet.id, created: ensured.createdNewSheet };
  }
}
