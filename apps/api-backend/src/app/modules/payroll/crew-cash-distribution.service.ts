import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '@water-supply-crm/database';
import { QUEUE_NAMES, JOB_NAMES } from '@water-supply-crm/queue';
import {
  CrewCashAuditAction,
  CrewCashCategory,
  CrewCashDistribution,
  LedgerEntryStatus,
  Prisma,
  StaffLedgerCategory,
  UserRole,
} from '@prisma/client';
import type { AuthUser } from '@water-supply-crm/types';
import { assertCanViewEmployeeCrewCash } from '../../common/helpers/crew-cash-view-scope.util';
import { resolveSheetTripId } from '../../common/helpers/sheet-trip.util';
import { PermissionService } from '../authz/permission.service';
import { PayrollApprovalGateService } from './payroll-approval-gate.service';
import { StaffLedgerService } from './staff-ledger.service';
import { resolveSheetLedgerDate } from './sheet-ledger-date.util';
import { VanCashLedgerService } from '../van-cash-ledger/van-cash-ledger.service';
import { resolveSheetCash, SHEET_CASH_RELOAD_INCLUDE } from '../daily-sheet/sheet-cash.util';
import { assertCrewCashDailyLimit, getCrewCashDailyStatus } from './crew-cash-daily-limit.util';
import { CrewCashDailyLimitQueryDto } from './dto/crew-cash-daily-limit-query.dto';
import { CreateCrewCashDistributionDto } from './dto/create-crew-cash-distribution.dto';
import { UpdateCrewCashDistributionDto } from './dto/update-crew-cash-distribution.dto';
import { ApproveCrewCashDistributionDto } from './dto/approve-crew-cash-distribution.dto';
import { RemoveCrewCashDistributionDto } from './dto/remove-crew-cash-distribution.dto';
import { CorrectCrewCashDistributionDto } from './dto/correct-crew-cash-distribution.dto';
import { assertOwnedStorageKey, assertOwnedStorageKeys } from '../../common/storage/storage-key.util';

function versionMismatch(expected: number, received: number): ConflictException {
  return new ConflictException(`Version mismatch: expected ${expected}, received ${received}. Reload and retry.`);
}

/** Window inside which a repeat (same sheet+employee+category+amount) is flagged, never blocked (doc §14). */
const DUPLICATE_WINDOW_MS = 5 * 60 * 1000;

/**
 * `PayrollApprovalRule.categoryKey` convention for this module — reuses the
 * existing gate/table (no schema change) keyed by a prefixed string so Crew
 * Cash thresholds never collide with StaffLedgerCategory keys.
 */
function approvalCategoryKey(category: CrewCashCategory): string {
  return `CREW_CASH_${category}`;
}

/**
 * Crew Cash Distribution — a Daily-Sheet-scoped, mutable-while-open record
 * of cash the recording Salesman/Driver/Staff hands out to crew members
 * (meals, tea, operational/emergency cash), extending Payroll per
 * docs/features/crew-operational-cash-distribution.md. Mirrors `Expense`'s
 * mutability (free edit/delete while the sheet is open) but additionally
 * keeps its own per-entity audit trail (§10) and a snapshot approval flag
 * (§6) the way `StaffLedgerEntry` does.
 *
 * Sync into the Payroll Ledger (§6) happens three ways: in bulk via
 * `syncSheetToLedger`, composed into `DailySheetService.closeSheet()`'s own
 * transaction so a sheet can never end up closed with its Crew Cash rows
 * only partially synced; per-row inside `approve()`, for the case where an
 * entry is approved AFTER its sheet already closed (the bulk sweep at close
 * time skips anything still pending approval, so that one row would
 * otherwise be stranded unsynced until some other event happened to it); and
 * via the nightly `syncStaleSheets()` sweep, which unblocks Payroll for a
 * sheet that is stuck open (e.g. driver never resolves every PENDING
 * delivery item) without waiting for — or forcing — an actual close. A sheet
 * closing is a reconciliation-completeness statement (bottles/cash/empties
 * balance); Payroll getting paid on time is a separate concern and must not
 * be held hostage by the former. `syncStaleSheets()` never touches
 * `isClosed` — the sheet stays open and visibly incomplete on the daily
 * sheet list; only its already-approved/no-approval-needed Crew Cash rows
 * get moved into the ledger once their calendar day has fully passed.
 */
@Injectable()
export class CrewCashDistributionService implements OnModuleInit {
  private readonly logger = new Logger(CrewCashDistributionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly approvalGate: PayrollApprovalGateService,
    private readonly permissions: PermissionService,
    private readonly staffLedger: StaffLedgerService,
    @InjectQueue(QUEUE_NAMES.CREW_CASH_SYNC)
    private readonly crewCashSyncQueue: Queue,
    private readonly vanCashLedger: VanCashLedgerService,
  ) {}

  private static readonly STALE_SYNC_CRON = '30 0 * * *'; // 00:30 AM, after daily-sheet auto-gen (00:05) + fleet sweep (00:15)
  private static readonly STALE_SYNC_TZ = 'Asia/Karachi';
  private static readonly STALE_SYNC_JOB_ID = 'crew-cash-stale-sync';

  async onModuleInit() {
    try {
      await this.crewCashSyncQueue.upsertJobScheduler(
        CrewCashDistributionService.STALE_SYNC_JOB_ID,
        { pattern: CrewCashDistributionService.STALE_SYNC_CRON, tz: CrewCashDistributionService.STALE_SYNC_TZ },
        { name: JOB_NAMES.SYNC_STALE_CREW_CASH, opts: { removeOnComplete: 30, removeOnFail: 20 } },
      );
      this.logger.log(
        `Stale crew-cash sync scheduled (${CrewCashDistributionService.STALE_SYNC_CRON} ${CrewCashDistributionService.STALE_SYNC_TZ})`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to schedule stale crew-cash sync: ${(err as Error)?.message ?? String(err)}`,
        (err as Error)?.stack,
      );
    }
  }

  /**
   * Nightly sweep: syncs Crew Cash rows into the Payroll Ledger for sheets
   * whose calendar day has fully passed but that are still open (see class
   * doc comment). Scoped to `date < startOfToday` so a sheet from today —
   * which may still be mid-trip — is never touched; only genuinely stale
   * sheets are swept. `isClosed` is deliberately left alone here.
   *
   * There is no human actor for an automated sweep, but the audit trail
   * (`CrewCashDistributionAuditLog.actorId`) requires a real `User` FK. The
   * sheet's own driver is used — the same default identity already relied on
   * elsewhere for a sheet's crew (`isTodaysCrewMember`) — rather than
   * inventing a synthetic system user.
   */
  async syncStaleSheets(): Promise<{ sheetsSynced: number; sheetsFailed: number; rowsSynced: number }> {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const staleSheets = await this.prisma.dailySheet.findMany({
      where: {
        isClosed: false,
        date: { lt: startOfToday },
        crewCashDistributions: { some: { syncedAt: null } },
      },
      select: { id: true, vendorId: true, driverId: true },
    });

    let sheetsSynced = 0;
    let sheetsFailed = 0;
    let rowsSynced = 0;

    for (const sheet of staleSheets) {
      try {
        const result = await this.prisma.$transaction((tx) =>
          this.syncSheetToLedger(tx, sheet.vendorId, sheet.id, sheet.driverId, UserRole.DRIVER),
        );
        rowsSynced += result.synced;
        sheetsSynced++;
      } catch (err) {
        sheetsFailed++;
        this.logger.error(`Stale crew-cash sync failed for sheet ${sheet.id}`, (err as Error)?.stack);
      }
    }

    this.logger.log(
      `Stale crew-cash sync complete: ${sheetsSynced}/${staleSheets.length} sheet(s) processed, ${rowsSynced} row(s) synced into the Payroll Ledger${sheetsFailed > 0 ? `, ${sheetsFailed} failed` : ''}`,
    );

    return { sheetsSynced, sheetsFailed, rowsSynced };
  }

  /**
   * Van Cash Ledger hook #2 for Crew Cash (Cash Ledger P0) — a sheet's Crew
   * Cash rows feed straight into `resolveSheetCash(...).cashExpected` (the
   * "cash the driver should hand in" figure: shouldHandIn - expenses - crew
   * cash), so any post-close change to a row's amount moves it. Mirrors
   * `ExpenseService.syncVanCashLedgerForClosedSheet`: reloads the sheet INSIDE
   * the caller's own transaction (so it sees the just-applied row change and
   * the bumped `postCloseCrewCashCorrectionCount` marker that makes
   * `resolveSheetCash` recompute live) and hands the fresh figure to
   * `VanCashLedgerService.handlePostCloseCorrection`, which no-ops on a zero
   * delta. An OPEN sheet (a row can sync early via `syncStaleSheets`) has no
   * handover chain and a meaningless frozen `cashExpected`, so it is skipped.
   */
  private async syncVanCashLedgerForClosedSheet(tx: Prisma.TransactionClient, vendorId: string, dailySheetId: string) {
    const sheet = await tx.dailySheet.findUnique({
      where: { id: dailySheetId },
      include: SHEET_CASH_RELOAD_INCLUDE,
    });
    if (!sheet || !sheet.isClosed) return;
    const resolved = resolveSheetCash(sheet as unknown as Record<string, unknown>);
    await this.vanCashLedger.handlePostCloseCorrection(tx, vendorId, dailySheetId, resolved.cashExpected);
  }

  /**
   * An UNSYNCED row (still awaiting approval) on an ALREADY-CLOSED sheet can
   * still be edited/deleted through `update()`/`remove()` — its amount is part
   * of the sheet's live crew-cash total even though it never synced. When that
   * happens the frozen close-time cash columns go stale exactly like a
   * post-close correction, so bump the same marker and sync the Cash Ledger
   * handover. No-op on an open sheet (the normal, pre-close flow).
   */
  private async syncClosedSheetAfterUnsyncedChange(
    tx: Prisma.TransactionClient,
    vendorId: string,
    dailySheetId: string,
  ) {
    const sheet = await tx.dailySheet.findUnique({ where: { id: dailySheetId }, select: { isClosed: true } });
    if (!sheet?.isClosed) return;

    await tx.dailySheet.update({
      where: { id: dailySheetId },
      data: { postCloseCrewCashCorrectionCount: { increment: 1 } },
    });
    await this.syncVanCashLedgerForClosedSheet(tx, vendorId, dailySheetId);
  }

  /**
   * Creates a Crew Cash Distribution row. `employeeId` may be ANY active user of
   * this vendor, not just the sheet's confirmed crew (owner request 2026-10-01 —
   * cash is often handed to someone who isn't on the van that day). `date` is
   * always the sheet's own date (§4: "not editable"). `distributedById`/
   * `createdById` are both the caller — the person filling the form is, by
   * definition, both the custodian who recorded the entry (§2) and its creator for
   * edit/delete purposes.
   *
   * CLOSED sheet (owner request 2026-10-01 — same as `ExpenseService.createClosed`):
   * allowed for `daily_sheets:edit_closed_expense` holders with a mandatory
   * `reason`. The row is synced into the Payroll Ledger immediately (unless it is
   * waiting on approval, in which case `approve()` syncs it later), the
   * `postCloseCrewCashCorrectionCount` marker is bumped so the sheet switches to a
   * live cash recompute, and the Cash Ledger handover chain is corrected in the
   * same transaction — the frozen close-time `cashExpected` is never rewritten.
   */
  async create(user: AuthUser, dailySheetId: string, dto: CreateCrewCashDistributionDto) {
    assertOwnedStorageKeys(dto.photoKeys, ['delivery-photos', 'fleet-photos', 'damage-photos'], user.vendorId, 'photoKeys');
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: dailySheetId, vendorId: user.vendorId },
      select: { id: true, date: true, isClosed: true, driverId: true },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found.');

    const closedReason = dto.reason?.trim() ?? '';
    if (sheet.isClosed) {
      if (closedReason.length < 3) {
        throw new BadRequestException('A reason is required to add Crew Cash to a closed daily sheet.');
      }
      const canEditClosed = await this.permissions.can(user.userId, 'daily_sheets:edit_closed_expense');
      if (!canEditClosed) {
        throw new ForbiddenException('You do not have permission to add Crew Cash to a closed daily sheet.');
      }
    }

    const employee = await this.prisma.user.findFirst({
      where: { id: dto.employeeId, vendorId: user.vendorId, isActive: true },
      select: { id: true },
    });
    if (!employee) {
      throw new BadRequestException('The selected employee was not found or is inactive.');
    }

    // Vendor daily per-employee crew cash cap (off by default) — counts sheet-linked + standalone rows.
    await assertCrewCashDailyLimit(this.prisma, {
      vendorId: user.vendorId,
      employeeId: dto.employeeId,
      day: sheet.date,
      amount: dto.amount,
    });

    // Trip feature: same trip attribution ExpenseService uses — inferred
    // server-side, never an API param. Open sheet → the active trip; closed
    // sheet (no active trip) → its last-ended trip, like ExpenseService.createClosed.
    // This only tells the UI/PDF WHICH trip's numbers to reduce (whether the row
    // is deducted from the hand-in at all is `paidFromCash`, default true).
    const dailySheetLoadId = await resolveSheetTripId(this.prisma, dailySheetId);

    return this.prisma.$transaction(async (tx) => {
      // Approval-gate check and duplicate-detection both live inside the
      // transaction, alongside the write they inform — same placement
      // discipline as StaffLedgerService.create's own gate check.
      const [requiresApproval, duplicateCount] = await Promise.all([
        this.approvalGate.requiresApproval(user.vendorId, approvalCategoryKey(dto.category), dto.amount),
        tx.crewCashDistribution.count({
          where: {
            vendorId: user.vendorId,
            dailySheetId,
            employeeId: dto.employeeId,
            category: dto.category,
            amount: dto.amount,
            createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
          },
        }),
      ]);

      const entry = await tx.crewCashDistribution.create({
        data: {
          vendorId: user.vendorId,
          dailySheetId,
          distributedById: user.userId,
          employeeId: dto.employeeId,
          category: dto.category,
          amount: dto.amount,
          notes: dto.notes ?? null,
          photoKeys: dto.photoKeys ?? [],
          paidFromCash: dto.paidFromCash ?? true,
          date: sheet.date,
          requiresApproval,
          createdById: user.userId,
          dailySheetLoadId,
        },
      });

      await tx.crewCashDistributionAuditLog.create({
        data: {
          crewCashDistributionId: entry.id,
          actorId: user.userId,
          actorRole: user.role,
          action: CrewCashAuditAction.CREATED,
          reason: sheet.isClosed ? closedReason : null,
          afterJson: {
            employeeId: entry.employeeId,
            category: entry.category,
            amount: entry.amount,
            paidFromCash: entry.paidFromCash,
            requiresApproval: entry.requiresApproval,
            ...(sheet.isClosed && { addedAfterClose: true }),
          },
        },
      });

      let result: CrewCashDistribution = entry;
      if (sheet.isClosed) {
        // A row waiting on approval stays unsynced (approve() syncs it); any
        // other row goes straight into the Payroll Ledger now — the sheet-close
        // sweep that normally does this already ran.
        if (!requiresApproval) {
          result = await this.syncOneRow(tx, user.vendorId, entry, user.userId, user.role, {
            effectiveDate: await resolveSheetLedgerDate(tx, user.vendorId, sheet.date),
          });
        }
        await this.syncClosedSheetAfterUnsyncedChange(tx, user.vendorId, dailySheetId);
      }

      // Flag-not-block (§14): a legitimate second cup of tea is never
      // prevented — the caller just gets a heads-up in the response.
      return { ...result, possibleDuplicate: duplicateCount > 0 };
    });
  }

  /**
   * Edits a pre-sync entry. Only `category`/`amount`/`notes`/`photoKeys` are
   * mutable — never the identity fields. Allowed for the entry's own creator
   * even without `crew_cash:edit`, OR for any `crew_cash:edit` holder —
   * creator-check first, permission-check as fallback, matching
   * `StaffLedgerService.voidEntry`'s exact "creator OR permission"
   * precedent. Re-evaluates the approval gate when category or amount
   * changed (a typo that crosses the threshold must re-flag); if the entry
   * was already approved, that approval is revoked on such a change too — it
   * certified the OLD values, not whatever the row now says, regardless of
   * which way the fresh gate evaluation lands.
   */
  async update(user: AuthUser, id: string, dto: UpdateCrewCashDistributionDto) {
    assertOwnedStorageKeys(dto.photoKeys, ['delivery-photos', 'fleet-photos', 'damage-photos'], user.vendorId, 'photoKeys');
    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.crewCashDistribution.findFirst({ where: { id, vendorId: user.vendorId } });
      if (!entry) throw new NotFoundException('Crew Cash Distribution entry not found.');

      if (entry.syncedAt !== null) {
        throw new BadRequestException(
          'This entry has already synced into the Payroll Ledger and can no longer be edited directly.',
        );
      }

      if (entry.createdById !== user.userId) {
        const canEdit = await this.permissions.can(user.userId, 'crew_cash:edit');
        if (!canEdit) {
          throw new ForbiddenException('You may only edit a Crew Cash Distribution entry you created yourself.');
        }
      }

      const categoryChanged = dto.category !== undefined && dto.category !== entry.category;
      const amountChanged = dto.amount !== undefined && dto.amount !== entry.amount;
      const paymentChanged = dto.paidFromCash !== undefined && dto.paidFromCash !== entry.paidFromCash;

      // Only a RAISED amount can breach the daily cap; lowering must always stay possible.
      if (dto.amount !== undefined && dto.amount > entry.amount) {
        await assertCrewCashDailyLimit(this.prisma, {
          vendorId: user.vendorId,
          employeeId: entry.employeeId,
          day: entry.date,
          amount: dto.amount,
          excludeDistributionId: entry.id,
        });
      }

      let requiresApprovalUpdate: boolean | undefined;
      let clearApproval = false;
      if (categoryChanged || amountChanged) {
        const newCategory = dto.category ?? entry.category;
        const newAmount = dto.amount ?? entry.amount;
        requiresApprovalUpdate = await this.approvalGate.requiresApproval(
          user.vendorId,
          approvalCategoryKey(newCategory),
          newAmount,
        );
        if (entry.approvedAt !== null) clearApproval = true;
      }

      const claim = await tx.crewCashDistribution.updateMany({
        where: { id, vendorId: user.vendorId, version: dto.version },
        data: {
          ...(dto.category !== undefined && { category: dto.category }),
          ...(dto.amount !== undefined && { amount: dto.amount }),
          ...(dto.paidFromCash !== undefined && { paidFromCash: dto.paidFromCash }),
          ...(dto.notes !== undefined && { notes: dto.notes }),
          ...(dto.photoKeys !== undefined && { photoKeys: dto.photoKeys }),
          ...(requiresApprovalUpdate !== undefined && { requiresApproval: requiresApprovalUpdate }),
          ...(clearApproval && { approvedAt: null, approvedById: null }),
          version: { increment: 1 },
        },
      });
      if (claim.count === 0) {
        throw versionMismatch(entry.version, dto.version);
      }

      const updated = await tx.crewCashDistribution.findUniqueOrThrow({ where: { id } });

      await tx.crewCashDistributionAuditLog.create({
        data: {
          crewCashDistributionId: id,
          actorId: user.userId,
          actorRole: user.role,
          action: CrewCashAuditAction.EDITED,
          beforeJson: {
            category: entry.category,
            amount: entry.amount,
            paidFromCash: entry.paidFromCash,
            notes: entry.notes,
            photoKeys: entry.photoKeys,
            requiresApproval: entry.requiresApproval,
          },
          afterJson: {
            category: updated.category,
            amount: updated.amount,
            paidFromCash: updated.paidFromCash,
            notes: updated.notes,
            photoKeys: updated.photoKeys,
            requiresApproval: updated.requiresApproval,
          },
        },
      });

      // An amount change on a still-unsynced row of an already-closed sheet
      // (row was pending approval at close) changes the sheet's live cash
      // figure — keep the Cash Ledger handover in step. Category-only edits
      // don't move cash; flipping cash/bank does.
      if (amountChanged || paymentChanged) {
        await this.syncClosedSheetAfterUnsyncedChange(tx, user.vendorId, entry.dailySheetId);
      }

      return updated;
    });
  }

  /**
   * Deletes a pre-sync entry — hard delete, matching `Expense`'s convention
   * (nothing downstream depends on a row that hasn't synced yet). Same
   * "creator OR permission" authorization as `update`.
   *
   * `CrewCashDistributionAuditLog.crewCashDistributionId` is nullable with
   * `ON DELETE SET NULL` (migration
   * `20260806205508_crew_cash_audit_log_nullable_fk`) — the DELETED audit row
   * is written to this entity's own audit table exactly like CREATED/
   * EDITED/APPROVED, in the same transaction, before the row is gone. When
   * the hard delete then runs, the database itself sets
   * `crewCashDistributionId` to `null` on every audit row that referenced
   * this entity (including the DELETED row just written and every prior
   * CREATED/EDITED/APPROVED row) — the data survives, only the FK link is
   * cleared, so no manual cleanup or diversion to a different audit table is
   * needed.
   */
  async remove(user: AuthUser, id: string, dto?: RemoveCrewCashDistributionDto) {
    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.crewCashDistribution.findFirst({ where: { id, vendorId: user.vendorId } });
      if (!entry) throw new NotFoundException('Crew Cash Distribution entry not found.');

      // A synced row (every row of a closed sheet that wasn't waiting on approval)
      // can't be hard-deleted on its own — its Payroll Ledger twin must be undone
      // in the same transaction. Owner request 2026-10-01: closed-sheet crew cash
      // must be deletable, so this routes to the ledger-safe path below.
      if (entry.syncedAt !== null) {
        return this.removeSynced(tx, user, entry, dto);
      }

      if (entry.createdById !== user.userId) {
        const canDelete = await this.permissions.can(user.userId, 'crew_cash:delete');
        if (!canDelete) {
          throw new ForbiddenException('You may only delete a Crew Cash Distribution entry you created yourself.');
        }
      }

      // Audit row is written FIRST, referencing the still-live id — the FK
      // requires the parent to exist at insert time. If the guarded delete
      // below finds the row already synced and throws, this whole $transaction
      // rolls back (including this insert), so no orphaned/incorrect DELETED
      // row is ever left behind for a delete that didn't actually happen.
      await tx.crewCashDistributionAuditLog.create({
        data: {
          crewCashDistributionId: id,
          actorId: user.userId,
          actorRole: user.role,
          action: CrewCashAuditAction.DELETED,
          reason: dto?.reason ?? null,
          beforeJson: {
            dailySheetId: entry.dailySheetId,
            distributedById: entry.distributedById,
            employeeId: entry.employeeId,
            category: entry.category,
            amount: entry.amount,
            notes: entry.notes,
            photoKeys: entry.photoKeys,
            requiresApproval: entry.requiresApproval,
            approvedById: entry.approvedById,
            approvedAt: entry.approvedAt,
          },
        },
      });

      // Atomic compare-and-delete: the earlier findFirst() above is a read,
      // not a lock — a concurrent sheet-close sync could set syncedAt between
      // that read and this delete. Scoping the delete itself to syncedAt: null
      // closes that race instead of trusting the earlier read to still be true.
      const result = await tx.crewCashDistribution.deleteMany({
        where: { id, vendorId: user.vendorId, syncedAt: null },
      });
      if (result.count === 0) {
        throw new BadRequestException(
          'This entry has already synced into the Payroll Ledger and can no longer be deleted directly.',
        );
      }

      // Deleting an unsynced (pending-approval) row from an already-closed
      // sheet drops it out of the live crew-cash total — same handover sync
      // as an amount edit (see `syncClosedSheetAfterUnsyncedChange`).
      await this.syncClosedSheetAfterUnsyncedChange(tx, user.vendorId, entry.dailySheetId);

      return { deleted: true };
    });
  }

  /**
   * Deletes an already-SYNCED Crew Cash row (closed-sheet delete). Same
   * ledger-safe shape as `correctSyncedEntry`: the linked `StaffLedgerEntry` is
   * voided when payroll hasn't consumed it yet, or reversed (a REVERSAL entry
   * dated today, flowing into the open period) when it was already rolled into a
   * locked period — never silently edited. The CrewCash row is then hard-deleted
   * (its audit rows survive via ON DELETE SET NULL, like the unsynced delete), the
   * `postCloseCrewCashCorrectionCount` marker is bumped and the Cash Ledger
   * handover chain is corrected, all in the caller's single transaction.
   *
   * Authorization: the creator exception does NOT apply here — undoing a ledger
   * entry payroll may already have used needs `daily_sheets:edit_closed_expense`
   * (the same cohort as editing a closed sheet's expenses) or `payroll:ledger_void`.
   * A reason is mandatory.
   */
  private async removeSynced(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    entry: CrewCashDistribution,
    dto?: RemoveCrewCashDistributionDto,
  ) {
    const reason = dto?.reason?.trim() ?? '';
    if (reason.length < 3) {
      throw new BadRequestException('A reason is required to delete a Crew Cash entry that has already synced.');
    }

    const allowed =
      (await this.permissions.can(user.userId, 'daily_sheets:edit_closed_expense')) ||
      (await this.permissions.can(user.userId, 'payroll:ledger_void'));
    if (!allowed) {
      throw new ForbiddenException('You do not have permission to delete a Crew Cash entry that has already synced.');
    }

    if (entry.syncedLedgerEntryId === null) {
      throw new ConflictException('This entry is marked synced but has no linked ledger entry — contact support.');
    }
    const ledgerEntry = await tx.staffLedgerEntry.findFirst({
      where: { id: entry.syncedLedgerEntryId, vendorId: user.vendorId },
    });
    if (!ledgerEntry) throw new NotFoundException('The linked Payroll Ledger entry was not found.');

    // Audit row first, referencing the still-live id (FK requires the parent to
    // exist at insert time) — rolls back with everything else on any failure below.
    await tx.crewCashDistributionAuditLog.create({
      data: {
        crewCashDistributionId: entry.id,
        actorId: user.userId,
        actorRole: user.role,
        action: CrewCashAuditAction.DELETED,
        reason,
        beforeJson: {
          dailySheetId: entry.dailySheetId,
          distributedById: entry.distributedById,
          employeeId: entry.employeeId,
          category: entry.category,
          amount: entry.amount,
          notes: entry.notes,
          photoKeys: entry.photoKeys,
          requiresApproval: entry.requiresApproval,
          approvedById: entry.approvedById,
          approvedAt: entry.approvedAt,
          syncedLedgerEntryId: entry.syncedLedgerEntryId,
          ledgerEntryPayrollEntryId: ledgerEntry.payrollEntryId,
        },
      },
    });

    // A ledger entry that is no longer POSTED (already voided by some other path)
    // has nothing left to undo; otherwise void it, or reverse it if payroll locked it.
    if (ledgerEntry.status === LedgerEntryStatus.POSTED) {
      if (ledgerEntry.payrollEntryId === null) {
        await this.staffLedger.voidEntryTx(
          tx,
          user,
          ledgerEntry.id,
          { version: ledgerEntry.version, reason },
          { skipCreatorCheck: true },
        );
      } else {
        await this.staffLedger.reverseTx(tx, user, ledgerEntry.id, { version: ledgerEntry.version, reason });
      }
    }

    // Atomic compare-and-delete: scoped to the ledger entry we just undid, so a
    // concurrent correction that repointed the row at a fresh entry makes this a
    // no-op (and rolls the whole transaction back) instead of orphaning that entry.
    const result = await tx.crewCashDistribution.deleteMany({
      where: { id: entry.id, vendorId: user.vendorId, syncedLedgerEntryId: entry.syncedLedgerEntryId },
    });
    if (result.count === 0) {
      throw new ConflictException('This entry was modified while you were deleting it. Reload and retry.');
    }

    await this.syncClosedSheetAfterUnsyncedChange(tx, user.vendorId, entry.dailySheetId);

    return { deleted: true };
  }

  /**
   * Approves a PENDING (requiresApproval && unapproved) entry. Atomic CAS
   * like every other mutation here. If the entry's sheet already closed by
   * the time approval lands (the close-time sweep skips unapproved rows),
   * this immediately syncs just this one row instead of leaving it stranded
   * — see the class doc comment.
   */
  async approve(user: AuthUser, id: string, dto: ApproveCrewCashDistributionDto) {
    return this.prisma.$transaction(async (tx) => {
      const entry = await tx.crewCashDistribution.findFirst({ where: { id, vendorId: user.vendorId } });
      if (!entry) throw new NotFoundException('Crew Cash Distribution entry not found.');

      if (!entry.requiresApproval || entry.approvedAt !== null) {
        throw new BadRequestException('Only entries that require approval and are not yet approved can be approved.');
      }

      const claim = await tx.crewCashDistribution.updateMany({
        where: { id, vendorId: user.vendorId, version: dto.version },
        data: { approvedById: user.userId, approvedAt: new Date(), version: { increment: 1 } },
      });
      if (claim.count === 0) {
        throw versionMismatch(entry.version, dto.version);
      }

      let updated = await tx.crewCashDistribution.findUniqueOrThrow({ where: { id } });

      await tx.crewCashDistributionAuditLog.create({
        data: {
          crewCashDistributionId: id,
          actorId: user.userId,
          actorRole: user.role,
          action: CrewCashAuditAction.APPROVED,
          beforeJson: { approvedAt: null, approvedById: null },
          afterJson: { approvedById: updated.approvedById, approvedAt: updated.approvedAt },
        },
      });

      const sheet = await tx.dailySheet.findUnique({
        where: { id: updated.dailySheetId },
        select: { isClosed: true },
      });
      if (sheet?.isClosed) {
        updated = await this.syncOneRow(tx, user.vendorId, updated, user.userId, user.role);
      }

      return updated;
    });
  }

  /**
   * Sweeps every not-yet-synced Crew Cash row on a sheet into the Payroll
   * Ledger. Takes an ALREADY-OPEN transaction client — composes into
   * `DailySheetService.closeSheet()`'s own transaction rather than opening
   * its own, so the `isClosed` flip and the sync can never partially commit
   * relative to each other. Rows still awaiting approval are left alone —
   * they sync individually the moment they're approved (see `approve`).
   */
  async syncSheetToLedger(
    tx: Prisma.TransactionClient,
    vendorId: string,
    dailySheetId: string,
    actorId: string,
    actorRole: UserRole,
  ): Promise<{ synced: number; skippedPendingApproval: number }> {
    const rows = await tx.crewCashDistribution.findMany({
      where: { vendorId, dailySheetId, syncedAt: null },
    });

    let synced = 0;
    let skippedPendingApproval = 0;

    for (const row of rows) {
      if (row.requiresApproval && row.approvedAt === null) {
        skippedPendingApproval++;
        continue;
      }

      // Redundant with the `syncedAt: null` filter above (a row can't have
      // syncedLedgerEntryId set while syncedAt is still null in this
      // service's own write path) — kept anyway as cheap defense-in-depth
      // against ever creating a second Ledger Entry for the same row.
      if (row.syncedLedgerEntryId !== null) {
        continue;
      }

      await this.syncOneRow(tx, vendorId, row, actorId, actorRole);
      synced++;
    }

    return { synced, skippedPendingApproval };
  }

  /**
   * Creates the one `StaffLedgerEntry` a Crew Cash row syncs into (a debit —
   * negative amount, mirroring the source row's positive magnitude), marks
   * the row synced, and writes the SYNCED audit log — the shared core used
   * by both `syncSheetToLedger` (bulk, at close) and `approve` (single row,
   * post-close approval). `status: POSTED` deliberately bypasses
   * `PayrollApprovalGateService` — Crew Cash already ran its own upstream
   * approval gate before this row was ever eligible to sync, so re-running
   * the ledger's own gate here would double-gate the same money.
   */
  private async syncOneRow(
    tx: Prisma.TransactionClient,
    vendorId: string,
    row: CrewCashDistribution,
    actorId: string,
    actorRole: UserRole,
    opts?: { effectiveDate?: Date },
  ): Promise<CrewCashDistribution> {
    const effectiveDate = opts?.effectiveDate ?? row.date;
    const redated = effectiveDate.getTime() !== row.date.getTime();
    const ledgerEntry = await tx.staffLedgerEntry.create({
      data: {
        vendorId,
        userId: row.employeeId,
        category: StaffLedgerCategory.CREW_CASH,
        amount: -row.amount,
        effectiveDate,
        description: `Crew Cash — ${row.category}${row.notes ? `: ${row.notes}` : ''}${redated ? ` (sheet of ${row.date.toISOString().slice(0, 10)})` : ''}`,
        status: LedgerEntryStatus.POSTED,
        createdById: actorId,
      },
    });

    const synced = await tx.crewCashDistribution.update({
      where: { id: row.id },
      data: { syncedAt: new Date(), syncedLedgerEntryId: ledgerEntry.id },
    });

    await tx.crewCashDistributionAuditLog.create({
      data: {
        crewCashDistributionId: row.id,
        actorId,
        actorRole,
        action: CrewCashAuditAction.SYNCED,
        afterJson: { syncedLedgerEntryId: ledgerEntry.id, syncedAt: synced.syncedAt },
      },
    });

    return synced;
  }

  /**
   * Post-sync correction (doc §9) for an already-synced Crew Cash
   * Distribution row.
   *
   * The ledger side is a reverse-then-replace: the ORIGINAL `StaffLedgerEntry`
   * is voided/reversed/corrected and a fresh entry carries the corrected
   * numbers. The CrewCash row's OWN `category`/`amount`/`employeeId` are then
   * rewritten to match, and `syncedLedgerEntryId` is repointed to the fresh
   * entry — so the sheet shows the truth and the row can never disagree with
   * its ledger entry. `DailySheet.postCloseCrewCashCorrectionCount` is bumped
   * (the frozen close-time cash columns are deliberately left alone, exactly
   * like Expense post-close corrections — the divergence banner / hybrid
   * rollups surface the drift off that marker). Full history stays in the
   * linked entry's reversal/correction chain plus this method's audit log row.
   *
   * `StaffLedgerService.correct()` hardcodes the fresh corrected entry's
   * `userId` to the original entry's `userId` — it structurally cannot
   * reassign an entry to a different employee (see its own doc comment), so
   * "wrong amount/category" and "wrong employee" are two different
   * compositions of the same three Phase 1 primitives, further split by
   * whether the linked entry is still pre-lock (`payrollEntryId === null`,
   * `correct`/`reverse` both reject that) or already rolled into a locked
   * payroll period:
   *   - not yet locked            → `voidEntryTx` the original + `createTx` a
   *     fresh replacement (right employee/category/amount either way).
   *   - locked, same employee     → `correctTx` (its native mechanic).
   *   - locked, different employee → `reverseTx` the original (stays
   *     attributed to whoever it mistakenly charged — that's correct, see
   *     doc §9) + a SEPARATE `createTx` for the right employee.
   *
   * All three branches run inside ONE transaction — `voidEntryTx`/
   * `reverseTx`/`correctTx`/`createTx` are the tx-parameterized cores added
   * to `StaffLedgerService` for exactly this composition (see its `createTx`
   * doc comment): calling the public `voidEntry`/`reverse`/`correct`/
   * `create` methods instead would each open their OWN separate
   * `$transaction`, so a failure between two of them (e.g. voided-but-
   * no-replacement-created) would be a real partial-application bug, not
   * just a style preference.
   */
  async correctSyncedEntry(user: AuthUser, id: string, dto: CorrectCrewCashDistributionDto) {
    if (dto.newEmployeeId === undefined && dto.newCategory === undefined && dto.newAmount === undefined) {
      throw new BadRequestException(
        'At least one of newEmployeeId, newCategory, or newAmount must be provided — a correction that changes nothing is not a correction.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const row = await tx.crewCashDistribution.findFirst({ where: { id, vendorId: user.vendorId } });
      if (!row) throw new NotFoundException('Crew Cash Distribution entry not found.');

      if (row.syncedLedgerEntryId === null) {
        throw new BadRequestException(
          'This entry has not yet synced into the Payroll Ledger — use update()/remove() for pre-sync corrections instead.',
        );
      }

      const ledgerEntry = await tx.staffLedgerEntry.findUniqueOrThrow({ where: { id: row.syncedLedgerEntryId } });

      const isReassignment = dto.newEmployeeId !== undefined && dto.newEmployeeId !== row.employeeId;
      const targetEmployeeId = dto.newEmployeeId ?? row.employeeId;
      const targetCategory = dto.newCategory ?? row.category;
      const targetAmount = dto.newAmount ?? row.amount;

      // Daily cap: re-check when the amount rises or the entry moves to another employee.
      if (isReassignment || targetAmount > row.amount) {
        await assertCrewCashDailyLimit(this.prisma, {
          vendorId: user.vendorId,
          employeeId: targetEmployeeId,
          day: row.date,
          amount: targetAmount,
          excludeDistributionId: row.id,
        });
      }

      if (isReassignment) {
        const targetEmployee = await tx.user.findFirst({
          where: { id: targetEmployeeId, vendorId: user.vendorId },
          select: { id: true },
        });
        if (!targetEmployee) throw new NotFoundException('The reassignment target employee was not found.');
      }

      const beforeJson = {
        syncedLedgerEntryId: ledgerEntry.id,
        employeeId: row.employeeId,
        category: row.category,
        amount: row.amount,
        ledgerEntryStatus: ledgerEntry.status,
        ledgerEntryPayrollEntryId: ledgerEntry.payrollEntryId,
      };

      let action: CrewCashAuditAction;
      let afterJson: Prisma.InputJsonValue;
      // The StaffLedgerEntry that now carries the corrected numbers — the row's
      // `syncedLedgerEntryId` is repointed to it below so the CrewCash row and
      // its ledger entry can never disagree on amount/employee/category.
      let newLedgerEntryId: string;

      if (ledgerEntry.payrollEntryId === null) {
        // Not yet locked — correct()/reverse() both REQUIRE payrollEntryId
        // !== null and would reject here (see their own doc comments);
        // voidEntry() is the primitive actually scoped to this window.
        await this.staffLedger.voidEntryTx(tx, user, ledgerEntry.id, {
          version: ledgerEntry.version,
          reason: dto.reason,
        });
        const fresh = await this.createFreshLedgerEntry(tx, user, row, targetEmployeeId, targetCategory, targetAmount, dto.reason);
        newLedgerEntryId = fresh.id;

        action = CrewCashAuditAction.CORRECTED;
        afterJson = {
          voidedLedgerEntryId: ledgerEntry.id,
          freshLedgerEntryId: fresh.id,
          employeeId: targetEmployeeId,
          category: targetCategory,
          amount: targetAmount,
        };
      } else if (!isReassignment) {
        // Locked, same employee — StaffLedgerService.correct()'s native
        // mechanic (reversal + fresh CORRECTION entry, both attributed to
        // `original.userId` — fine here since the employee is unchanged).
        const { correction } = await this.staffLedger.correctTx(tx, user, ledgerEntry.id, {
          version: ledgerEntry.version,
          reason: dto.reason,
          correctedAmount: -targetAmount,
        });
        newLedgerEntryId = correction.id;

        action = CrewCashAuditAction.CORRECTED;
        afterJson = {
          correctionLedgerEntryId: correction.id,
          employeeId: targetEmployeeId,
          category: targetCategory,
          amount: targetAmount,
        };
      } else {
        // Locked, wrong employee — correct() cannot reassign userId, so this
        // is reverse() against the original mistaken entry (stays attributed
        // to whoever it mistakenly charged, per doc §9) followed by a
        // SEPARATE fresh entry for the right employee.
        await this.staffLedger.reverseTx(tx, user, ledgerEntry.id, {
          version: ledgerEntry.version,
          reason: dto.reason,
        });
        const fresh = await this.createFreshLedgerEntry(tx, user, row, targetEmployeeId, targetCategory, targetAmount, dto.reason);
        newLedgerEntryId = fresh.id;

        action = CrewCashAuditAction.REVERSED;
        afterJson = {
          reversedLedgerEntryId: ledgerEntry.id,
          freshLedgerEntryId: fresh.id,
          employeeId: targetEmployeeId,
          category: targetCategory,
          amount: targetAmount,
        };
      }

      // Post-close correction (owner request 2026-09-09): unlike the pure
      // ledger-level correction this used to be, the CrewCash row itself is now
      // updated so the Daily Sheet shows the corrected values, and it is
      // repointed at the fresh ledger entry so row <-> ledger stay in lockstep.
      // The frozen close-time DailySheet.cashExpected / cashCollected columns
      // are still NOT rewritten (same accepted divergence as Expense
      // corrections); the postCloseCrewCashCorrectionCount marker below lets the
      // divergence banner + hybrid cash rollups surface the drift.
      await tx.crewCashDistribution.update({
        where: { id: row.id },
        data: {
          employeeId: targetEmployeeId,
          category: targetCategory,
          amount: targetAmount,
          syncedLedgerEntryId: newLedgerEntryId,
          version: { increment: 1 },
        },
      });

      await tx.dailySheet.update({
        where: { id: row.dailySheetId },
        data: { postCloseCrewCashCorrectionCount: { increment: 1 } },
      });

      // Cash Ledger P0: the sheet's handover chain must follow the corrected
      // crew-cash total. Runs AFTER the row rewrite + marker bump above so the
      // in-tx reload sees the new amounts and recomputes live. Always called
      // (even for an employee/category-only correction) — the ledger no-ops on
      // a zero delta.
      await this.syncVanCashLedgerForClosedSheet(tx, user.vendorId, row.dailySheetId);

      await tx.crewCashDistributionAuditLog.create({
        data: {
          crewCashDistributionId: row.id,
          actorId: user.userId,
          actorRole: user.role,
          action,
          reason: dto.reason,
          beforeJson,
          afterJson: { ...(afterJson as Record<string, unknown>), rowSyncedLedgerEntryId: newLedgerEntryId },
        },
      });

      return tx.crewCashDistribution.findUniqueOrThrow({ where: { id: row.id } });
    });
  }

  /**
   * Builds the fresh replacement `StaffLedgerEntry` shared by
   * `correctSyncedEntry`'s not-yet-locked branch (after `voidEntryTx`) and
   * its locked+wrong-employee branch (after `reverseTx`) — same debit shape
   * `syncOneRow` uses for the original sync, re-dated to "now" (this is a
   * correction happening later, not a backdated re-sync). Goes through
   * `StaffLedgerService.createTx` (not a raw `tx.staffLedgerEntry.create`
   * like `syncOneRow`), so — unlike the original sync, which deliberately
   * bypasses the ledger's own approval gate — a correction that pushes the
   * new amount over threshold is still gated like any other manually-created
   * ledger entry.
   */
  private async createFreshLedgerEntry(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    row: CrewCashDistribution,
    employeeId: string,
    category: CrewCashCategory,
    amount: number,
    reason: string,
  ) {
    return this.staffLedger.createTx(tx, user, {
      userId: employeeId,
      category: StaffLedgerCategory.CREW_CASH,
      amount: -amount,
      effectiveDate: new Date().toISOString(),
      description: `Crew Cash correction (was ${row.category} ${row.amount} for ${row.employeeId}) — ${category}: ${reason}`,
    });
  }

  /** Cap + recorded-so-far for one employee/day. `excludeEntryId` may be a sheet-linked row (edit mode). */
  async getDailyLimitStatus(user: AuthUser, query: CrewCashDailyLimitQueryDto) {
    let day: Date | string = query.date ?? new Date();
    if (query.dailySheetId) {
      const sheet = await this.prisma.dailySheet.findFirst({
        where: { id: query.dailySheetId, vendorId: user.vendorId },
        select: { date: true },
      });
      if (!sheet) throw new NotFoundException('Daily sheet not found.');
      day = sheet.date;
    }
    const { limit, recorded } = await getCrewCashDailyStatus(this.prisma, {
      vendorId: user.vendorId,
      employeeId: query.employeeId,
      day,
      excludeDistributionId: query.excludeEntryId,
      excludeStandaloneId: query.excludeEntryId,
    });
    return { limit, recorded, remaining: limit === null ? null : Math.max(0, limit - recorded) };
  }

  /** All Crew Cash Distribution rows for one sheet — tenancy-scoped, no dedicated permission (see rbac-permission-catalog.md §28). */
  async listForSheet(user: AuthUser, dailySheetId: string) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: dailySheetId, vendorId: user.vendorId },
      select: { id: true },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found.');

    return this.prisma.crewCashDistribution.findMany({
      where: { vendorId: user.vendorId, dailySheetId },
      // Names are resolved server-side now that the recipient can be any employee,
      // not just a member of this sheet's crew the frontend already knows about.
      include: {
        employee: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** An employee's full Crew Cash Distribution history — self-view-only unless `crew_cash:view_all`. */
  async listForEmployee(user: AuthUser, employeeId: string) {
    await assertCanViewEmployeeCrewCash(this.permissions, user, employeeId);

    const employee = await this.prisma.user.findFirst({
      where: { id: employeeId, vendorId: user.vendorId },
      select: { id: true },
    });
    if (!employee) throw new NotFoundException('Employee not found.');

    return this.prisma.crewCashDistribution.findMany({
      where: { vendorId: user.vendorId, employeeId },
      orderBy: { createdAt: 'desc' },
    });
  }
}
