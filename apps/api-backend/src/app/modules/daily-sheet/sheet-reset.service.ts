import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '@water-supply-crm/database';
import { CacheInvalidationService, CACHE_KEYS } from '@water-supply-crm/caching';
import {
  DailySheetKind,
  DeliveryIssueStatus,
  DeliveryStatus,
  DispatchMode,
  DispatchStatus,
  IssueResolution,
  Prisma,
  TransactionType,
  VanCashHandoverStatus,
} from '@prisma/client';
import type {
  AuthUser,
  SheetDeletePreview,
  SheetDeleteResult,
  SheetResetPreview,
  SheetResetSummary,
} from '@water-supply-crm/types';
import { LedgerService } from '../transaction/ledger.service';
import { WarehouseService } from '../warehouse/warehouse.service';
import { CustomerDepositsService } from '../customer-deposits/customer-deposits.service';
import { signedDepositAmount } from '../customer-deposits/deposit-posting.util';

type Db = Prisma.TransactionClient | PrismaService;

// A full reset reverses every stop's ledger posting one by one — far past
// Prisma's 5s interactive-transaction default on a busy sheet.
const TX_OPTIONS = { maxWait: 10_000, timeout: 120_000 };

const LEDGER_TYPES: TransactionType[] = [
  TransactionType.DELIVERY,
  TransactionType.PAYMENT,
  TransactionType.TAX_DEDUCTION,
];

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Plain-JSON copy (Dates → ISO strings) safe to store in AuditLog.changes. */
const toJson = (value: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(value));

/**
 * Cancel & redo an OPEN route sheet.
 *
 *  - resetSheet   reverse every recorded stop (ledger, bottle wallet, deposits,
 *                 delivery issues) and return it to PENDING on the same sheet.
 *                 Trips, expenses, crew cash and advances are deliberately kept.
 *  - deleteSheet  hard-delete a sheet that carries no recorded work, handing
 *                 queued orders / carried-forward stops back so that generating
 *                 the same van + date again rebuilds it correctly. A recorded
 *                 vehicle check counts as work, so a sheet that has started a
 *                 trip (which requires one) can only be reset, never deleted.
 *  - reopenTrip   undo a trip check-in (deliveries need an active trip).
 *  - deleteTrip   remove a trip and return its warehouse stock movements.
 *
 * Every action is closed-sheet-blocked (use Void / Edit / Correction there),
 * runs in one transaction under row locks, and writes its audit row (with a
 * snapshot of what was removed) inside that same transaction.
 *
 * Lock order everywhere is items → trips → sheet, the same order the delivery
 * and trip check-in writes take them in.
 */
@Injectable()
export class SheetResetService {
  private readonly logger = new Logger(SheetResetService.name);

  constructor(
    private prisma: PrismaService,
    private ledger: LedgerService,
    private warehouse: WarehouseService,
    private customerDeposits: CustomerDepositsService,
    private cache: CacheInvalidationService,
  ) {}

  // ── Reset ─────────────────────────────────────────────────────────────

  async getResetPreview(vendorId: string, sheetId: string): Promise<SheetResetPreview> {
    return (await this.evaluateReset(this.prisma, vendorId, sheetId)).preview;
  }

  async resetSheet(user: AuthUser, sheetId: string, reason: string): Promise<SheetResetSummary> {
    const vendorId = user.vendorId;
    await this.assertSheetExists(vendorId, sheetId);

    const done = await this.prisma.$transaction(async (tx) => {
      await this.lockItems(tx, sheetId);
      await this.lockSheet(tx, sheetId);

      const plan = await this.evaluateReset(tx, vendorId, sheetId);
      if (!plan.preview.canReset) {
        throw this.blocked('SHEET_RESET_BLOCKED', plan.preview.blockers);
      }
      const { sheet, targets, deliveryRowByItem, depositEntries, transactions } = plan;
      const targetIds = targets.map((i) => i.id);

      // 1. Ledger + bottle wallet. Postings that give bottles back to a wallet
      //    are reversed first, so a customer with two stops on this sheet can
      //    never dip negative half-way through a reversal that nets out fine.
      const postings = targets
        .map((item) => ({ item, row: deliveryRowByItem.get(item.id) }))
        .filter((p): p is { item: (typeof targets)[number]; row: (typeof transactions)[number] } => !!p.row)
        .sort((a, b) => (a.row.bottleCount ?? 0) - (b.row.bottleCount ?? 0));

      for (const { item, row } of postings) {
        await this.ledger.recordDelivery(
          {
            vendorId,
            customerId: row.customerId ?? item.customerId,
            productId: row.productId ?? item.productId,
            dailySheetId: sheetId,
            dailySheetItemId: item.id,
            filledDropped: 0,
            emptyReceived: 0,
            filledReceived: 0,
            cashCollected: 0,
            taxDeducted: 0,
            pricePerBottle: 0,
          },
          tx,
        );
        // The all-zero repost leaves one zero-value DELIVERY row behind — drop
        // it so nothing shows on the statement for a delivery that was undone.
        await tx.transaction.deleteMany({
          where: { dailySheetItemId: item.id, type: TransactionType.DELIVERY },
        });
      }

      // 2. Customer deposits collected / returned at these stops.
      const depositItemIds = new Set(depositEntries.map((e) => e.dailySheetItemId as string));
      for (const item of targets) {
        if (!depositItemIds.has(item.id)) continue;
        await this.customerDeposits.syncDeliveryEntriesTx(tx, user, {
          customerId: item.customerId,
          dailySheetItemId: item.id,
          effectiveDate: new Date(),
          cashCollected: 0,
          bottlesCollected: 0,
          bottlesReturned: 0,
        });
      }

      // 3. Delivery issues raised (or auto-resolved) by the records being undone.
      const attemptedIds = targets
        .filter((i) => i.status !== DeliveryStatus.PENDING && i.status !== DeliveryStatus.CANCELLED)
        .map((i) => i.id);
      if (attemptedIds.length) {
        await tx.deliveryIssue.deleteMany({
          where: { vendorId, dailySheetItemId: { in: attemptedIds }, status: DeliveryIssueStatus.OPEN },
        });
        // An issue this sheet's successful delivery closed on its own is live again.
        const autoResolved = await tx.deliveryIssue.findMany({
          where: { vendorId, dailySheetItemId: { in: attemptedIds }, resolution: IssueResolution.RETRY_SUCCESS },
          select: { id: true, plannedAt: true },
        });
        for (const issue of autoResolved) {
          await tx.deliveryIssue.update({
            where: { id: issue.id },
            data: {
              status: issue.plannedAt ? DeliveryIssueStatus.PLANNED : DeliveryIssueStatus.OPEN,
              resolution: null,
              resolvedNotes: null,
              resolvedAt: null,
              resolvedById: null,
            },
          });
        }
      }

      // 4. The stops themselves. A CANCELLED stop (deactivated customer, or one
      //    already carried forward to a later sheet) is never brought back.
      const cleared = {
        dailySheetLoadId: null,
        filledDropped: 0,
        emptyReceived: 0,
        filledReceived: 0,
        cashCollected: 0,
        taxDeducted: 0,
        pricePerBottle: 0,
        bottleBalanceAfter: null,
        financialBalanceAfter: null,
        depositCashCollected: 0,
        depositBottlesCollected: 0,
        depositBottlesReturned: 0,
        depositProductId: null,
        deliveredAt: null,
        editUnlockedBy: null,
        editUnlockExpiresAt: null,
        editRequestedAt: null,
        whatsappSentAt: null,
      };
      const cancelledIds = targets.filter((i) => i.status === DeliveryStatus.CANCELLED).map((i) => i.id);
      const reopenIds = targets.filter((i) => i.status !== DeliveryStatus.CANCELLED).map((i) => i.id);
      if (cancelledIds.length) {
        await tx.dailySheetItem.updateMany({ where: { id: { in: cancelledIds } }, data: cleared });
      }
      if (reopenIds.length) {
        await tx.dailySheetItem.updateMany({
          where: { id: { in: reopenIds } },
          data: {
            ...cleared,
            status: DeliveryStatus.PENDING,
            reason: null,
            failureCategory: null,
            photoKey: null,
            recordedAt: null,
            rescheduledTo: null,
            editCount: 0,
            lastEditedAt: null,
            isCorrection: false,
            correctionAddedAt: null,
            correctionNote: null,
            isRepriced: false,
            repricedAt: null,
            voidedAt: null,
            voidedById: null,
            voidReason: null,
            voidNote: null,
          },
        });
      }

      // 5. A close request that was rejected leaves its figures on the sheet.
      await tx.dailySheet.update({
        where: { id: sheetId },
        data: {
          cashCollected: 0,
          cashExpected: 0,
          closureStatus: null,
          closureRequestedAt: null,
          closureRequestedById: null,
          closureApprovedAt: null,
          closureApprovedById: null,
          closureRejectedAt: null,
          closureRejectedById: null,
          closureRejectionReason: null,
        },
      });

      // 6. Nothing money-shaped may survive the reset — otherwise roll it all back.
      const leftover =
        (await tx.transaction.count({
          where: {
            vendorId,
            type: { in: LEDGER_TYPES },
            OR: [{ dailySheetId: sheetId }, { dailySheetItemId: { in: targetIds } }],
          },
        })) + (await tx.customerDepositEntry.count({ where: { dailySheetItemId: { in: targetIds } } }));
      if (leftover > 0) {
        throw new ConflictException(
          'The sheet could not be fully reversed (some ledger entries remain). Nothing was changed.',
        );
      }

      const { summary } = plan;

      await tx.auditLog.create({
        data: {
          vendorId,
          userId: user.userId,
          userName: user.name,
          action: 'SHEET_RESET',
          entity: 'DailySheet',
          entityId: sheetId,
          changes: toJson({
            before: {
              stopsRecorded: summary.stopsToReset,
              bottlesDropped: summary.bottlesDropped,
              emptiesReceived: summary.emptiesReceived,
              filledReceived: summary.filledReceived,
              cashCollected: summary.cashCollected,
              depositCashCollected: summary.depositCashCollected,
            },
            after: { reason },
            // Full record of what was undone — the only surviving copy.
            snapshot: {
              sheet,
              items: targets,
              transactions,
              depositEntries,
            },
          }),
        },
      });

      return {
        summary,
        date: sheet.date,
        customerIds: [...new Set(targets.map((i) => i.customerId))],
        hadDeposits: depositEntries.length > 0,
      };
    }, TX_OPTIONS);

    await this.invalidate(vendorId, done.date, done.customerIds, done.hadDeposits);
    return done.summary;
  }

  private async evaluateReset(db: Db, vendorId: string, sheetId: string) {
    const sheet = await db.dailySheet.findFirst({ where: { id: sheetId, vendorId } });
    if (!sheet) throw new NotFoundException('Daily sheet not found');

    const items = await db.dailySheetItem.findMany({
      where: { dailySheetId: sheetId },
      include: {
        customer: { select: { name: true, customerCode: true } },
        product: { select: { name: true } },
      },
      orderBy: { sequence: 'asc' },
    });
    const itemIds = items.map((i) => i.id);
    const itemIdSet = new Set(itemIds);

    const [allRows, depositEntries, loads, handovers, cases] = await Promise.all([
      db.transaction.findMany({
        where: {
          vendorId,
          OR: [{ dailySheetItemId: { in: itemIds } }, { dailySheetId: sheetId, type: { in: LEDGER_TYPES } }],
        },
      }),
      db.customerDepositEntry.findMany({
        where: { dailySheetItemId: { in: itemIds } },
        include: { deposit: true },
      }),
      db.dailySheetLoad.findMany({ where: { dailySheetId: sheetId }, select: { endedAt: true } }),
      db.vanCashHandover.count({
        where: { dailySheetId: sheetId, status: { not: VanCashHandoverStatus.VOIDED } },
      }),
      db.sheetDiscrepancyCase.count({ where: { dailySheetId: sheetId } }),
    ]);

    const blockers: string[] = [];
    if (sheet.kind !== DailySheetKind.ROUTE) {
      blockers.push('Walk-in sheets cannot be reset. Void the individual delivery instead.');
    }
    if (sheet.isClosed) {
      blockers.push('This sheet is closed. Use Void, Edit Delivery or Correction Entry instead.');
    }
    if (handovers > 0) {
      blockers.push('This sheet already has a Cash Ledger entry, so it can no longer be reset.');
    }
    if (cases > 0) {
      blockers.push('This sheet already has discrepancy cases, so it can no longer be reset.');
    }

    const nameOf = new Map(items.map((i) => [i.id, i.customer.name]));

    // ── ledger integrity: only a clean DELIVERY (+ PAYMENT) pair per stop can
    //    be reversed exactly. Anything else would silently drift balances. ──
    const rowsByItem = new Map<string, typeof allRows>();
    let unlinked = 0;
    for (const row of allRows) {
      if (row.dailySheetItemId && itemIdSet.has(row.dailySheetItemId)) {
        const list = rowsByItem.get(row.dailySheetItemId) ?? [];
        list.push(row);
        rowsByItem.set(row.dailySheetItemId, list);
      } else {
        unlinked++;
      }
    }
    if (unlinked > 0) {
      blockers.push(
        `${unlinked} delivery/payment entr${unlinked > 1 ? 'ies are' : 'y is'} on this sheet without a matching stop and cannot be reversed automatically.`,
      );
    }

    const deliveryRowByItem = new Map<string, (typeof allRows)[number]>();
    const walletChange = new Map<string, { customerId: string; productId: string; change: number; itemId: string }>();
    for (const [itemId, rows] of rowsByItem) {
      const deliveries = rows.filter((r) => r.type === TransactionType.DELIVERY);
      const payments = rows.filter((r) => r.type === TransactionType.PAYMENT);
      const taxRows = rows.filter((r) => r.type === TransactionType.TAX_DEDUCTION);
      const other = rows.length - deliveries.length - payments.length - taxRows.length;
      if (other > 0 || deliveries.length !== 1 || payments.length > 1 || taxRows.length > 1) {
        blockers.push(
          `${nameOf.get(itemId)}: the ledger entries for this stop are not in the expected shape and cannot be reversed automatically.`,
        );
        continue;
      }
      const row = deliveries[0];
      deliveryRowByItem.set(itemId, row);
      const item = items.find((i) => i.id === itemId) as (typeof items)[number];
      const customerId = row.customerId ?? item.customerId;
      const productId = row.productId ?? item.productId;
      const key = `${customerId}|${productId}`;
      const entry = walletChange.get(key) ?? { customerId, productId, change: 0, itemId };
      entry.change -= row.bottleCount ?? 0;
      walletChange.set(key, entry);
    }

    const moving = [...walletChange.values()].filter((w) => w.change !== 0);
    if (moving.length) {
      const wallets = await db.bottleWallet.findMany({
        where: { OR: moving.map((w) => ({ customerId: w.customerId, productId: w.productId })) },
      });
      for (const w of moving) {
        const wallet = wallets.find((x) => x.customerId === w.customerId && x.productId === w.productId);
        if (!wallet || (w.change < 0 && wallet.balance + w.change < 0)) {
          blockers.push(
            `${nameOf.get(w.itemId)}: bottle balance is ${wallet?.balance ?? 0} but reversing would remove ${-w.change}. Resolve this customer's bottle balance first.`,
          );
        }
      }
    }

    // ── deposits ──
    const slots = new Set<string>();
    const depositChange = new Map<string, { balance: number; change: number; itemId: string }>();
    for (const entry of depositEntries) {
      const itemId = entry.dailySheetItemId as string;
      const slot = `${itemId}|${entry.direction}|${entry.deposit.type}`;
      if (entry.source !== 'DELIVERY' || entry.status !== 'POSTED' || slots.has(slot)) {
        blockers.push(
          `${nameOf.get(itemId)}: a deposit entry on this stop was changed outside the delivery and cannot be reversed automatically.`,
        );
        continue;
      }
      slots.add(slot);
      const d = depositChange.get(entry.depositId) ?? { balance: entry.deposit.balance, change: 0, itemId };
      d.change -= signedDepositAmount(entry.direction, entry.amount);
      depositChange.set(entry.depositId, d);
    }
    for (const d of depositChange.values()) {
      if (d.change < 0 && round2(d.balance + d.change) < 0) {
        blockers.push(
          `${nameOf.get(d.itemId)}: the deposit collected on this sheet has already been refunded or used. Void that office entry first.`,
        );
      }
    }

    // ── which stops carry something to undo ──
    const depositItemIds = new Set(depositEntries.map((e) => e.dailySheetItemId));
    const targets = items.filter((i) => {
      if (rowsByItem.has(i.id) || depositItemIds.has(i.id)) return true;
      if (i.status === DeliveryStatus.CANCELLED) return false;
      return (
        i.status !== DeliveryStatus.PENDING ||
        i.recordedAt !== null ||
        i.filledDropped > 0 ||
        i.emptyReceived > 0 ||
        i.filledReceived > 0 ||
        i.cashCollected > 0 ||
        i.depositCashCollected > 0 ||
        i.depositBottlesCollected > 0 ||
        i.depositBottlesReturned > 0
      );
    });
    if (targets.length === 0) {
      blockers.push('Nothing has been recorded on this sheet, so there is nothing to reset.');
    }

    const ledgerRows = [...rowsByItem.values()].flat();
    const sum = (pick: (r: (typeof allRows)[number]) => number) =>
      ledgerRows.reduce((total, r) => total + pick(r), 0);

    const summary: SheetResetSummary = {
      stopsToReset: targets.length,
      deliveredStops: targets.filter(
        (i) => i.status === DeliveryStatus.COMPLETED || i.status === DeliveryStatus.EMPTY_ONLY,
      ).length,
      unsuccessfulStops: targets.filter(
        (i) => i.status === DeliveryStatus.NOT_AVAILABLE || i.status === DeliveryStatus.RESCHEDULED,
      ).length,
      voidedStops: targets.filter((i) => i.status === DeliveryStatus.VOIDED).length,
      bottlesDropped: sum((r) => r.filledDropped ?? 0),
      emptiesReceived: sum((r) => r.emptyReceived ?? 0),
      filledReceived: sum((r) => r.filledReceived ?? 0),
      cashCollected: round2(sum((r) => (r.type === TransactionType.PAYMENT ? -(r.amount ?? 0) : 0))),
      depositCashCollected: round2(
        targets
          .filter((i) => i.status !== DeliveryStatus.VOIDED)
          .reduce((total, i) => total + i.depositCashCollected, 0),
      ),
      receiptsAlreadySent: targets.filter((i) => i.whatsappSentAt !== null).length,
      tripCount: loads.length,
      hasActiveTrip: loads.some((l) => l.endedAt === null),
    };
    const preview: SheetResetPreview = { canReset: blockers.length === 0, blockers, ...summary };

    return { sheet, preview, summary, targets, deliveryRowByItem, depositEntries, transactions: ledgerRows };
  }

  // ── Delete sheet ──────────────────────────────────────────────────────

  async getDeletePreview(vendorId: string, sheetId: string): Promise<SheetDeletePreview> {
    return (await this.evaluateDelete(this.prisma, vendorId, sheetId)).preview;
  }

  async deleteSheet(user: AuthUser, sheetId: string, reason: string): Promise<SheetDeleteResult> {
    const vendorId = user.vendorId;
    await this.assertSheetExists(vendorId, sheetId);

    const done = await this.prisma.$transaction(async (tx) => {
      await this.lockItems(tx, sheetId);
      await this.lockSheet(tx, sheetId);

      const { sheet, items, orderIds, carriedIds, preview, odometerRollbacks } = await this.evaluateDelete(
        tx,
        vendorId,
        sheetId,
      );
      if (!preview.canDelete) {
        throw this.blocked('SHEET_DELETE_BLOCKED', preview.blockers);
      }

      // Hand queued orders back so the next generation for this van + date picks them up.
      const requeued = orderIds.length
        ? await tx.customerOrder.updateMany({
            where: { id: { in: orderIds }, vendorId },
            data: {
              dispatchStatus: DispatchStatus.PLANNED,
              dispatchMode: DispatchMode.QUEUE_FOR_GENERATION,
              targetDate: sheet.date,
              dispatchVanId: sheet.vanId,
              dispatchedAt: null,
            },
          })
        : { count: 0 };

      // Give carried-forward stops back to the earlier sheet they came from.
      const restored = carriedIds.length
        ? await tx.dailySheetItem.updateMany({
            where: { id: { in: carriedIds }, status: DeliveryStatus.CANCELLED },
            data: { status: DeliveryStatus.RESCHEDULED },
          })
        : { count: 0 };

      // Optional links that outlive the sheet: warehouse history (net zero once
      // its trips were removed), attendance already captured, chat pointers.
      await tx.warehouseTransaction.updateMany({ where: { dailySheetId: sheetId }, data: { dailySheetId: null } });
      await tx.staffAttendance.updateMany({ where: { dailySheetId: sheetId }, data: { dailySheetId: null } });
      await tx.conversation.updateMany({
        where: { dailySheetId: sheetId },
        data: { dailySheetId: null, dailySheetItemId: null },
      });

      const crew = await tx.dailySheetCrew.findMany({ where: { dailySheetId: sheetId } });
      // Keep the readings in the audit snapshot, then drop them and re-sync each
      // vehicle's cached odometer to what is left.
      const vehicleChecks = await tx.vehicleDailyCheck.findMany({ where: { dailySheetId: sheetId } });
      await tx.vehicleDailyCheck.deleteMany({ where: { dailySheetId: sheetId } });
      for (const r of odometerRollbacks) {
        if (r.to !== r.from) {
          await tx.vehicleProfile.updateMany({
            where: { vehicleId: r.vehicleId, vendorId },
            data: { currentOdometer: r.to },
          });
        }
      }
      await tx.dailySheetItem.deleteMany({ where: { dailySheetId: sheetId } });
      await tx.dailySheetCrew.deleteMany({ where: { dailySheetId: sheetId } });
      await tx.dailySheet.delete({ where: { id: sheetId } });

      await tx.auditLog.create({
        data: {
          vendorId,
          userId: user.userId,
          userName: user.name,
          action: 'SHEET_DELETED',
          entity: 'DailySheet',
          entityId: sheetId,
          changes: toJson({
            before: { date: sheet.date, vanId: sheet.vanId, driverId: sheet.driverId, stops: items.length },
            after: { reason },
            snapshot: { sheet, items, crew, vehicleChecks, odometerRollbacks },
          }),
        },
      });

      return {
        date: sheet.date,
        result: {
          deleted: true as const,
          sheetId,
          ordersRequeued: requeued.count,
          carriedStopsRestored: restored.count,
        },
      };
    }, TX_OPTIONS);

    await this.invalidate(vendorId, done.date, [], false);
    return done.result;
  }

  /**
   * What each vehicle's cached odometer becomes once this sheet's checks are gone:
   * the highest of its latest remaining check and its latest service record
   * (maintenance also raises the cache), never above the current value.
   */
  private async computeOdometerRollbacks(db: Db, vendorId: string, sheetId: string, vehicleIds: string[]) {
    const out: { vehicleId: string; from: number; to: number }[] = [];
    for (const vehicleId of vehicleIds) {
      const [profile, lastCheck, lastService] = await Promise.all([
        db.vehicleProfile.findUnique({ where: { vehicleId }, select: { currentOdometer: true } }),
        db.vehicleDailyCheck.findFirst({
          where: { vendorId, vehicleId, dailySheetId: { not: sheetId } },
          orderBy: { recordedAt: 'desc' },
          select: { odometerReading: true },
        }),
        db.vehicleServiceRecord.findFirst({
          where: { vendorId, vehicleId },
          orderBy: { performedAtOdometer: 'desc' },
          select: { performedAtOdometer: true },
        }),
      ]);
      if (!profile) continue;
      const to = Math.min(
        profile.currentOdometer,
        Math.max(lastCheck?.odometerReading ?? 0, lastService?.performedAtOdometer ?? 0),
      );
      out.push({ vehicleId, from: profile.currentOdometer, to });
    }
    return out;
  }

  private async evaluateDelete(db: Db, vendorId: string, sheetId: string) {
    const sheet = await db.dailySheet.findFirst({ where: { id: sheetId, vendorId } });
    if (!sheet) throw new NotFoundException('Daily sheet not found');

    const items = await db.dailySheetItem.findMany({ where: { dailySheetId: sheetId } });
    const itemIds = items.map((i) => i.id);
    const onItems = { dailySheetItemId: { in: itemIds } };
    const onSheet = { dailySheetId: sheetId };

    const [
      loads,
      transactions,
      expenses,
      fuelLogs,
      crewCash,
      advances,
      vehicleChecks,
      handovers,
      cases,
      deposits,
      damage,
      messages,
      movedIn,
      movedOut,
      issues,
      repricing,
    ] = await Promise.all([
      db.dailySheetLoad.count({ where: onSheet }),
      db.transaction.count({ where: { OR: [onSheet, onItems] } }),
      db.expense.count({ where: onSheet }),
      db.fuelLog.count({ where: onSheet }),
      db.crewCashDistribution.count({ where: onSheet }),
      db.sheetAdvance.count({ where: onSheet }),
      db.vehicleDailyCheck.findMany({
        where: onSheet,
        select: { vehicleId: true, vehicle: { select: { plateNumber: true } } },
      }),
      db.vanCashHandover.count({ where: onSheet }),
      db.sheetDiscrepancyCase.count({ where: onSheet }),
      db.customerDepositEntry.count({ where: onItems }),
      db.damageCase.count({ where: onItems }),
      db.conversationMessage.count({ where: onItems }),
      db.deliveryItemMoveLog.count({ where: { toSheetId: sheetId } }),
      db.deliveryItemMoveLog.count({ where: { fromSheetId: sheetId } }),
      db.deliveryIssue.count({ where: onItems }),
      db.deliveryRepricingItem.count({ where: onItems }),
    ]);

    const hasRecord = (i: (typeof items)[number]) =>
      i.recordedAt !== null ||
      i.filledDropped > 0 ||
      i.emptyReceived > 0 ||
      i.filledReceived > 0 ||
      i.cashCollected > 0;
    // A stop the system cancelled before anyone touched it (e.g. the customer was
    // deactivated) is not work. One that was recorded and THEN cancelled (carried
    // forward to a later sheet) is history — and reset deliberately leaves it.
    const recorded = items.filter(
      (i) => i.status !== DeliveryStatus.CANCELLED && (i.status !== DeliveryStatus.PENDING || hasRecord(i)),
    ).length;
    const cancelledAfterRecord = items.filter(
      (i) => i.status === DeliveryStatus.CANCELLED && hasRecord(i),
    ).length;

    const blockers: string[] = [];
    if (sheet.kind !== DailySheetKind.ROUTE) blockers.push('Walk-in sheets cannot be deleted.');
    if (sheet.isClosed) blockers.push('This sheet is closed and cannot be deleted.');

    const block = (count: number, text: string) => {
      if (count > 0) blockers.push(`${text} (${count}).`);
    };
    block(recorded, 'Some stops are already recorded — reset the sheet first');
    block(cancelledAfterRecord, 'Some stops were recorded here and later cancelled or carried to another sheet, so this sheet has to be kept');
    block(loads, 'The sheet has trips — delete them first');
    block(transactions, 'The sheet has ledger entries');
    block(expenses, 'The sheet has expenses — delete them first');
    block(fuelLogs, 'The sheet has fuel logs');
    block(crewCash, 'The sheet has crew cash entries — delete them first');
    block(advances, 'The sheet has salary advance records (including deleted ones, which are kept for payroll history)');
    // Vehicle checks (odometer readings) no longer block: they are removed with the
    // sheet and the vehicle's cached odometer is rolled back (see odometerImpact).
    block(handovers, 'The sheet has Cash Ledger entries');
    block(cases, 'The sheet has discrepancy cases');
    block(deposits, 'Customer deposits are recorded on this sheet');
    block(damage, 'Bottle damage reports are linked to this sheet');
    block(messages, 'Customer messages are linked to stops on this sheet');
    block(movedIn, 'Customers were moved into this sheet from another sheet');
    block(movedOut, 'Customers were moved from this sheet to another sheet');
    block(issues, 'Delivery issues are linked to stops on this sheet');
    block(repricing, 'Repriced deliveries are linked to this sheet');
    // Figures written by the legacy load-out / check-in endpoints, which create no trip.
    if (
      loads === 0 &&
      (sheet.filledOutCount !== 0 || sheet.filledInCount !== 0 || sheet.emptyInCount !== 0 || sheet.cashCollected !== 0)
    ) {
      blockers.push('Load-out or check-in figures are recorded on this sheet.');
    }

    // Orders to requeue: still sitting "in a sheet", and in no other sheet.
    const sourceIds = [...new Set(items.map((i) => i.sourceOrderId).filter((id): id is string => !!id))];
    let orderIds: string[] = [];
    if (sourceIds.length) {
      const [orders, elsewhere] = await Promise.all([
        db.customerOrder.findMany({
          where: {
            id: { in: sourceIds },
            vendorId,
            status: 'APPROVED',
            dispatchStatus: DispatchStatus.INSERTED_IN_SHEET,
          },
          select: { id: true },
        }),
        db.dailySheetItem.findMany({
          where: { sourceOrderId: { in: sourceIds }, dailySheetId: { not: sheetId } },
          select: { sourceOrderId: true },
        }),
      ]);
      const used = new Set(elsewhere.map((i) => i.sourceOrderId));
      orderIds = orders.map((o) => o.id).filter((id) => !used.has(id));
    }

    const linkedIds = items.map((i) => i.carriedFromItemId).filter((id): id is string => !!id);
    const carriedIds = linkedIds.length
      ? (
          await db.dailySheetItem.findMany({
            where: { id: { in: linkedIds }, status: DeliveryStatus.CANCELLED, dailySheet: { vendorId } },
            select: { id: true },
          })
        ).map((i) => i.id)
      : [];

    const vehicleIds = [...new Set(vehicleChecks.map((c) => c.vehicleId).filter((id): id is string => !!id))];
    const odometerRollbacks = await this.computeOdometerRollbacks(db, vendorId, sheetId, vehicleIds);
    const plates = new Map(vehicleChecks.map((c) => [c.vehicleId, c.vehicle?.plateNumber ?? '']));

    const preview: SheetDeletePreview = {
      canDelete: blockers.length === 0,
      blockers,
      stopCount: items.length,
      ordersToRequeue: orderIds.length,
      carriedStopsToRestore: carriedIds.length,
      vehicleCheckCount: vehicleChecks.length,
      odometerRollbacks: odometerRollbacks
        .filter((r) => r.to < r.from)
        .map((r) => ({ vehicleId: r.vehicleId, plateNumber: plates.get(r.vehicleId) ?? '', from: r.from, to: r.to })),
    };

    return { sheet, items, orderIds, carriedIds, preview, odometerRollbacks };
  }

  // ── Trips ─────────────────────────────────────────────────────────────

  /** Undo the latest trip's check-in: its stock movements are returned and it becomes active again. */
  async reopenTrip(user: AuthUser, sheetId: string, loadId: string, reason: string) {
    const vendorId = user.vendorId;
    await this.assertSheetExists(vendorId, sheetId);

    const done = await this.prisma.$transaction(async (tx) => {
      const { sheet, loads, load } = await this.lockTrip(tx, vendorId, sheetId, loadId);

      if (!load.endedAt) throw new ConflictException('This trip is already active.');
      if (!sheet.crewConfirmed) {
        throw new ConflictException('Crew confirmation is required before reopening a trip.');
      }
      if (loads.some((l) => l.endedAt === null)) {
        throw new ConflictException('Another trip is in progress — check it in first.');
      }
      if (loads.some((l) => l.tripNumber > load.tripNumber)) {
        throw new ConflictException('Only the latest trip can be reopened.');
      }

      await this.moveStock(
        tx,
        vendorId,
        load.productId,
        {
          filledDelta: -load.returnedFilled,
          emptyDelta: -load.collectedEmpty,
          damagedDelta: -load.damagedOnVan,
          leakedDelta: -load.leakedOnVan,
        },
        sheetId,
        `Trip ${load.tripNumber} reopened`,
      );

      await tx.dailySheet.update({
        where: { id: sheetId },
        data: {
          filledInCount: { decrement: load.returnedFilled },
          emptyInCount: { decrement: load.collectedEmpty },
        },
      });

      const updated = await tx.dailySheetLoad.update({
        where: { id: loadId },
        data: {
          returnedFilled: 0,
          collectedEmpty: 0,
          damagedOnVan: 0,
          leakedOnVan: 0,
          endedAt: null,
          editUnlockedBy: null,
          editUnlockExpiresAt: null,
          editRequestedAt: null,
        },
      });

      await tx.auditLog.create({
        data: {
          vendorId,
          userId: user.userId,
          userName: user.name,
          action: 'TRIP_REOPENED',
          entity: 'DailySheet',
          entityId: sheetId,
          changes: toJson({
            before: {
              tripNumber: load.tripNumber,
              returnedFilled: load.returnedFilled,
              collectedEmpty: load.collectedEmpty,
              damagedOnVan: load.damagedOnVan,
              leakedOnVan: load.leakedOnVan,
              endedAt: load.endedAt,
            },
            after: { reason },
          }),
        },
      });

      return { date: sheet.date, load: updated };
    }, TX_OPTIONS);

    await this.invalidate(vendorId, done.date, [], false);
    return done.load;
  }

  /** Remove a trip entirely. Money records on it are kept and become "Unassigned". */
  async deleteTrip(user: AuthUser, sheetId: string, loadId: string, reason: string) {
    const vendorId = user.vendorId;
    await this.assertSheetExists(vendorId, sheetId);

    const done = await this.prisma.$transaction(async (tx) => {
      await this.lockItems(tx, sheetId);
      const { sheet, loads, load } = await this.lockTrip(tx, vendorId, sheetId, loadId);

      const items = await tx.dailySheetItem.findMany({
        where: { dailySheetId: sheetId },
        select: {
          id: true,
          status: true,
          productId: true,
          dailySheetLoadId: true,
          filledDropped: true,
          filledReceived: true,
        },
      });

      const recordedOnTrip = items.filter(
        (i) =>
          i.dailySheetLoadId === loadId &&
          i.status !== DeliveryStatus.PENDING &&
          i.status !== DeliveryStatus.CANCELLED,
      ).length;
      if (recordedOnTrip > 0) {
        throw new UnprocessableEntityException({
          code: 'TRIP_HAS_DELIVERIES',
          message: `${recordedOnTrip} deliver${recordedOnTrip > 1 ? 'ies are' : 'y is'} recorded on this trip. Reset the sheet or void them first.`,
        });
      }

      // Deliveries recorded on OTHER trips must still be covered by what remains loaded.
      const delivered = items.filter(
        (i) => i.status === DeliveryStatus.COMPLETED || i.status === DeliveryStatus.EMPTY_ONLY,
      );
      for (const productId of new Set(delivered.map((i) => i.productId))) {
        if (load.productId && load.productId !== productId) continue;
        const stillNeeded = delivered
          .filter((i) => i.productId === productId)
          .reduce((total, i) => total + i.filledDropped - i.filledReceived, 0);
        const remaining = loads
          .filter((l) => l.id !== loadId && (l.productId === productId || l.productId === null))
          .reduce((total, l) => total + l.loadedFilled, 0);
        if (stillNeeded > remaining) {
          throw new UnprocessableEntityException({
            code: 'TRIP_STOCK_IN_USE',
            message: `Deliveries already recorded on this sheet need ${stillNeeded} bottle(s), but only ${remaining} would remain loaded without this trip.`,
          });
        }
      }

      await this.moveStock(
        tx,
        vendorId,
        load.productId,
        {
          filledDelta: load.loadedFilled - load.returnedFilled,
          emptyDelta: -load.collectedEmpty,
          damagedDelta: -load.damagedOnVan,
          leakedDelta: -load.leakedOnVan,
        },
        sheetId,
        `Trip ${load.tripNumber} deleted`,
      );

      await tx.dailySheet.update({
        where: { id: sheetId },
        data: {
          filledOutCount: { decrement: load.loadedFilled },
          filledInCount: { decrement: load.returnedFilled },
          emptyInCount: { decrement: load.collectedEmpty },
        },
      });

      const unlink = { where: { dailySheetLoadId: loadId }, data: { dailySheetLoadId: null } };
      await tx.dailySheetItem.updateMany(unlink);
      const expenses = await tx.expense.updateMany(unlink);
      const crewCash = await tx.crewCashDistribution.updateMany(unlink);
      const advances = await tx.sheetAdvance.updateMany(unlink);
      await tx.dailySheetLoad.delete({ where: { id: loadId } });

      await tx.auditLog.create({
        data: {
          vendorId,
          userId: user.userId,
          userName: user.name,
          action: 'TRIP_DELETED',
          entity: 'DailySheet',
          entityId: sheetId,
          changes: toJson({
            before: {
              tripNumber: load.tripNumber,
              productId: load.productId,
              loadedFilled: load.loadedFilled,
              returnedFilled: load.returnedFilled,
              collectedEmpty: load.collectedEmpty,
              damagedOnVan: load.damagedOnVan,
              leakedOnVan: load.leakedOnVan,
              startedAt: load.startedAt,
              endedAt: load.endedAt,
            },
            after: {
              reason,
              unassignedExpenses: expenses.count,
              unassignedCrewCash: crewCash.count,
              unassignedAdvances: advances.count,
            },
          }),
        },
      });

      return {
        date: sheet.date,
        result: {
          deleted: true as const,
          tripNumber: load.tripNumber,
          unassignedExpenses: expenses.count,
          unassignedCrewCash: crewCash.count,
          unassignedAdvances: advances.count,
        },
      };
    }, TX_OPTIONS);

    await this.invalidate(vendorId, done.date, [], false);
    return done.result;
  }

  private async lockTrip(tx: Prisma.TransactionClient, vendorId: string, sheetId: string, loadId: string) {
    await tx.$queryRaw`SELECT 1 FROM "DailySheetLoad" WHERE "dailySheetId" = ${sheetId} ORDER BY id FOR UPDATE`;
    await this.lockSheet(tx, sheetId);

    const sheet = await tx.dailySheet.findFirst({ where: { id: sheetId, vendorId } });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (sheet.kind !== DailySheetKind.ROUTE) throw new BadRequestException('Walk-in sheets have no trips.');
    if (sheet.isClosed) {
      throw new ConflictException('This sheet is closed. Use the closed-sheet trip correction instead.');
    }

    const loads = await tx.dailySheetLoad.findMany({ where: { dailySheetId: sheetId } });
    const load = loads.find((l) => l.id === loadId);
    if (!load) throw new NotFoundException('Load trip not found');
    return { sheet, loads, load };
  }

  private async moveStock(
    tx: Prisma.TransactionClient,
    vendorId: string,
    productId: string | null,
    deltas: { filledDelta: number; emptyDelta: number; damagedDelta: number; leakedDelta: number },
    sheetId: string,
    notes: string,
  ) {
    if (!productId) return; // legacy trip with no product never touched warehouse stock
    // "+ 0" turns -0 into 0 so an untouched bucket is not written as -0.
    const clean = {
      filledDelta: deltas.filledDelta + 0,
      emptyDelta: deltas.emptyDelta + 0,
      damagedDelta: deltas.damagedDelta + 0,
      leakedDelta: deltas.leakedDelta + 0,
    };
    try {
      await this.warehouse.recordCheckinCorrection(vendorId, productId, clean, sheetId, tx, notes);
    } catch (e) {
      if (e instanceof BadRequestException && /insufficient/i.test(e.message)) {
        throw new UnprocessableEntityException({
          code: 'TRIP_CHANGE_INSUFFICIENT_STOCK',
          message: `${e.message} in the warehouse for this change. Adjust warehouse stock first.`,
        });
      }
      throw e;
    }
  }

  // ── shared ────────────────────────────────────────────────────────────

  /** Ownership check before any row lock is taken (never lock another vendor's rows). */
  private async assertSheetExists(vendorId: string, sheetId: string) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      select: { id: true },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
  }

  private async lockItems(tx: Prisma.TransactionClient, sheetId: string) {
    await tx.$queryRaw`SELECT 1 FROM "DailySheetItem" WHERE "dailySheetId" = ${sheetId} ORDER BY id FOR UPDATE`;
  }

  /** FOR UPDATE also blocks concurrent inserts of rows that reference this sheet. */
  private async lockSheet(tx: Prisma.TransactionClient, sheetId: string) {
    await tx.$queryRaw`SELECT 1 FROM "DailySheet" WHERE id = ${sheetId} FOR UPDATE`;
  }

  private blocked(code: string, blockers: string[]) {
    return new UnprocessableEntityException({ code, message: blockers.join(' '), blockers });
  }

  /** Runs after commit: a cache failure must not report a committed change as failed. */
  private async invalidate(vendorId: string, date: Date, customerIds: string[], deposits: boolean) {
    try {
      await Promise.all([
        this.cache.invalidateDailyDashboard(vendorId, date.toISOString().slice(0, 10)),
        this.cache.invalidateOverview(vendorId),
        this.cache.invalidateAnalytics(vendorId),
        ...customerIds.map((id) => this.cache.invalidateCustomerWallets(vendorId, id)),
        ...(deposits || customerIds.length
          ? [this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS)]
          : []),
      ]);
    } catch (e) {
      this.logger.warn(`Cache invalidation failed after a sheet change: ${(e as Error).message}`);
    }
  }
}
