import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
  ForbiddenException,
  Logger,
  OnModuleInit,
  Inject,
  forwardRef,
  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '@water-supply-crm/database';
import { QUEUE_NAMES, JOB_NAMES, NOTIFICATION_EVENTS } from '@water-supply-crm/queue';
import { DeliveryStatus, PaymentType, TransactionType, NotificationType, NotificationChannel, Prisma, CrewRole, UserRole, DailySheetKind, DeliveryChannel, MoveReason } from '@prisma/client';
import { randomUUID } from 'crypto';
import { GenerateSheetsDto } from './dto/generate-sheets.dto';
import { SubmitDeliveryDto } from './dto/submit-delivery.dto';
import { LoadOutDto } from './dto/load-out.dto';
import { CheckInDto } from './dto/check-in.dto';
import { SwapDriverDto } from './dto/swap-driver.dto';
import { CreateLoadDto } from './dto/create-load.dto';
import { CheckinLoadDto } from './dto/checkin-load.dto';
import { CorrectClosedTripDto } from './dto/correct-closed-trip.dto';
import { DailySheetQueryDto } from './dto/daily-sheet-query.dto';
import { LedgerService } from '../transaction/ledger.service';
import { AuditService } from '../audit/audit.service';
import { FcmService } from '../fcm/fcm.service';
import { DeliveryIssueService } from '../delivery-issue/delivery-issue.service';
import { NotificationService } from '../notifications/notification.service';
import { InAppNotificationService } from '../notifications/in-app-notification.service';
import { InsertOrderItemDto, SequenceMode } from './dto/insert-order-item.dto';
import { AddAdhocItemDto } from './dto/add-adhoc-item.dto';
import { AddCorrectionItemDto } from './dto/add-correction-item.dto';
import { RecordWalkInDeliveryDto } from './dto/record-walk-in-delivery.dto';
import { MoveDeliveryItemsDto } from './dto/move-delivery-items.dto';
import { ReassignRemainingDto } from './dto/reassign-remaining.dto';
import { VoidDeliveryDto } from './dto/void-delivery.dto';
import { CorrectDeliveryDto } from './dto/correct-delivery.dto';
import { paginate } from '../../common/helpers/paginate';
import { vendorDateString } from '../../common/helpers/date.util';
import {
  validateSupportCrew,
  validateDriverAssignment,
  resolveEffectiveDriverId,
  resolveEffectiveSalesmanId,
  splitSalesmanFromCrew,
  validateSalesmanAssignment,
} from '../../common/helpers/crew-validation';
import { CacheInvalidationService } from '@water-supply-crm/caching';
import type { AuthUser, SheetAuditLogEntry } from '@water-supply-crm/types';
import { PermissionService } from '../authz/permission.service';
import {
  auditActionMeta,
  collectAuditBlobIds,
  extractReason,
  humanizeAuditBlob,
  type AuditBlobNameMaps,
} from './daily-sheet-audit-log.util';
import { UnlockEditDto } from './dto/unlock-edit.dto';
import { StorageService } from '../../common/storage/storage.service';
import { WarehouseService } from '../warehouse/warehouse.service';
import { DeliveryReceiptPdfService, receiptDeliveryAmount } from '../whatsapp/delivery-receipt-pdf.service';
import type { DocBranding } from '../../common/pdf/doc-branding';
import { packPdfZip } from '../../common/pdf/pack-pdf-zip';
import type { ReceiptPrintData } from '@water-supply-crm/types';
import { CloudTemplateNames } from '../whatsapp/templates/cloud-template-names';
import { NotificationSettingsService } from '../notifications/notification-settings.service';
import { CollectionPolicyService } from '../collection-policy/collection-policy.service';
import { evaluateCollectionPolicy, evaluateCashCollectionPolicy } from '../../common/helpers/collection-policy.util';
import { CrewCashDistributionService } from '../payroll/crew-cash-distribution.service';
import { StaffAttendanceService } from '../payroll/staff-attendance.service';
import { VehicleCheckService } from '../fleet/vehicle-check.service';
import { SheetDiscrepancyCaseService } from '../sheet-discrepancy-case/sheet-discrepancy-case.service';
import { VanCashLedgerService } from '../van-cash-ledger/van-cash-ledger.service';
import { CustomerDepositsService } from '../customer-deposits/customer-deposits.service';
import { signedDepositAmount } from '../customer-deposits/deposit-posting.util';
import {
  buildReconciliation as buildReconciliationPure,
  isSheetModifiedAfterClose,
  resolveSheetCash,
  sheetDepositCash,
  dailySheetItemModifiedOrWhere,
  SHEET_CASH_RELOAD_INCLUDE,
} from './sheet-cash.util';
import { assertOwnedStorageKey, assertOwnedStorageKeys } from '../../common/storage/storage-key.util';
import { assertTaxAllowed, formatPaidAmount } from '../transaction/tax-deduction.util';

const AUTO_GENERATE_CRON = '5 0 * * *'; // 00:05 AM, evaluated in AUTO_GENERATE_TZ
const AUTO_GENERATE_TZ = 'Asia/Karachi';
const AUTO_GENERATE_JOB_ID = 'daily-sheet-auto-generation';

// What reconcileTripAfterDeliveryChange() hands back to its caller so the
// existing closed-trip-correction audit row can be written after the txn.
type TripReconcileResult = {
  loadId: string;
  before: { returnedFilled: number; collectedEmpty: number };
  after: { returnedFilled: number; collectedEmpty: number };
};

@Injectable()
export class DailySheetService implements OnModuleInit {
  private readonly logger = new Logger(DailySheetService.name);

  constructor(
    private prisma: PrismaService,
    private ledger: LedgerService,
    private audit: AuditService,
    private fcm: FcmService,
    // Circular DI with DeliveryIssueService (see daily-sheet.module.ts) —
    // forwardRef needed on this injection since DeliveryIssueService's own
    // constructor injects DailySheetService back (Phase 2/3 reuse of
    // moveDeliveryItems()).
    @Inject(forwardRef(() => DeliveryIssueService))
    private deliveryIssue: DeliveryIssueService,
    private cache: CacheInvalidationService,
    private notifications: NotificationService,
    private inAppNotifications: InAppNotificationService,
    private storage: StorageService,
    private warehouse: WarehouseService,
    private deliveryReceiptPdf: DeliveryReceiptPdfService,
    private notifSettings: NotificationSettingsService,
    private collectionPolicy: CollectionPolicyService,
    private crewCashDistribution: CrewCashDistributionService,
    private staffAttendance: StaffAttendanceService,
    private vehicleCheck: VehicleCheckService,
    private discrepancyCases: SheetDiscrepancyCaseService,
    private vanCashLedger: VanCashLedgerService,
    private customerDeposits: CustomerDepositsService,
    @InjectQueue(QUEUE_NAMES.DAILY_SHEET_GENERATION)
    private sheetQueue: Queue,
    // Global AuthzModule provides this in the app; @Optional() only keeps
    // unit-test modules that don't register it constructible.
    @Optional() private permissions?: PermissionService,
  ) {}

  /**
   * Edit-lock bypass is permission-based, not role-based: a holder of
   * `daily_sheets:manage_edit_locks` may re-submit a locked delivery/trip
   * directly; everyone else needs an active staff-granted unlock window.
   */
  private async canBypassEditLock(user: AuthUser): Promise<boolean> {
    return (await this.permissions?.can(user.userId, 'daily_sheets:manage_edit_locks')) ?? false;
  }

  async onModuleInit() {
    try {
      await this.scheduleAutoGeneration();
    } catch (err) {
      this.logger.error(
        `Failed to schedule daily sheet auto-generation: ${(err as Error)?.message ?? String(err)}`,
        (err as Error)?.stack,
      );
    }
  }

  private async scheduleAutoGeneration() {
    // Clean up the legacy repeatable job (registered via add() + jobId in older
    // builds). Its cron pattern was frozen at first registration and never
    // updated on redeploy, so it must be removed before the scheduler takes over.
    const legacy = await this.sheetQueue.getRepeatableJobs();
    for (const j of legacy) {
      if (j.id === AUTO_GENERATE_JOB_ID && j.key !== AUTO_GENERATE_JOB_ID) {
        await this.sheetQueue.removeRepeatableByKey(j.key);
        this.logger.warn(
          `Removed legacy auto-generation repeatable job (key=${j.key}, pattern=${j.pattern}, tz=${j.tz ?? 'server-local'})`,
        );
      }
    }

    // upsertJobScheduler is idempotent and updates the pattern/tz if they
    // changed since the last deploy — unlike add({ repeat }) which is
    // first-write-wins.
    const nextJob = await this.sheetQueue.upsertJobScheduler(
      AUTO_GENERATE_JOB_ID,
      { pattern: AUTO_GENERATE_CRON, tz: AUTO_GENERATE_TZ },
      {
        name: JOB_NAMES.AUTO_GENERATE_DAILY_SHEETS,
        opts: { removeOnComplete: 30, removeOnFail: 20 },
      },
    );
    const nextRun = nextJob
      ? new Date(nextJob.timestamp + (nextJob.delay ?? 0)).toISOString()
      : 'unknown';
    this.logger.log(
      `Daily sheet auto-generation scheduled (${AUTO_GENERATE_CRON} ${AUTO_GENERATE_TZ}) — next run at ${nextRun}`,
    );
  }

  async generate(vendorId: string, dto: GenerateSheetsDto) {
    const job = await this.sheetQueue.add(JOB_NAMES.GENERATE_SHEETS, {
      vendorId,
      date: dto.date,
      vanIds: dto.vanIds,
    });
    return { jobId: job.id, status: 'queued' };
  }

  async getGenerationStatus(jobId: string) {
    const job = await this.sheetQueue.getJob(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found`);
    }
    const state = await job.getState();
    return {
      jobId: job.id,
      status: state,
      progress: job.progress,
      result: state === 'completed' ? job.returnvalue : undefined,
      failedReason: state === 'failed' ? job.failedReason : undefined,
    };
  }

  /**
   * Get-or-create a van's sheet for a given date. Used both by a standalone
   * caller (e.g. the customer-move feature, which needs a destination sheet
   * that may not exist yet) — never by the bulk generation processor's hot
   * loop, which already has the van/product/orders in scope and calls
   * `createSheetForVan` directly to avoid redundant per-van queries.
   */
  async ensureSheetForVanDate(
    db: Prisma.TransactionClient | PrismaService,
    vendorId: string,
    vanId: string,
    date: string,
  ): Promise<{ sheet: { id: string; isClosed: boolean }; createdNewSheet: boolean }> {
    const targetDate = new Date(date);
    const startOfDay = new Date(targetDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDate);
    endOfDay.setHours(23, 59, 59, 999);

    const existing = await db.dailySheet.findFirst({
      where: { vendorId, vanId, date: { gte: startOfDay, lt: endOfDay } },
    });
    if (existing) {
      return { sheet: existing, createdNewSheet: false };
    }

    const dayOfWeek = targetDate.getDay();

    const van = await db.van.findFirst({
      where: { id: vanId, vendorId },
      include: {
        routes: { where: { vendorId }, orderBy: { createdAt: 'asc' }, take: 1, select: { id: true } },
        defaultCrew: {
          where: { user: { isActive: true } },
          select: { userId: true, role: true },
        },
        deliverySchedules: {
          where: { dayOfWeek, customer: { isActive: true } },
          select: { customerId: true, routeSequence: true },
          orderBy: [{ routeSequence: 'asc' }, { customer: { name: 'asc' } }],
        },
      },
    });
    if (!van) {
      throw new NotFoundException('Van not found');
    }
    if (!resolveEffectiveDriverId(van)) {
      throw new ConflictException(
        'Destination van has no default salesman or default driver assigned — cannot create a sheet',
      );
    }

    const defaultProduct = await db.product.findFirst({ where: { vendorId, isActive: true } });
    if (!defaultProduct) {
      throw new ConflictException('No active product is configured for this vendor — cannot create a sheet');
    }

    const plannedOrders = await db.customerOrder.findMany({
      where: {
        vendorId,
        status: 'APPROVED',
        dispatchStatus: 'PLANNED',
        dispatchMode: 'QUEUE_FOR_GENERATION',
        targetDate: { gte: startOfDay, lte: endOfDay },
        OR: [{ dispatchVanId: van.id }, { dispatchVanId: null }],
      },
    });

    const { sheet } = await this.createSheetForVan(
      db,
      vendorId,
      van,
      targetDate,
      dayOfWeek,
      defaultProduct,
      plannedOrders,
    );
    return { sheet, createdNewSheet: true };
  }

  /**
   * The customer visit order the van's driver actually followed on its most
   * recent prior run — preferring the same weekday, since route membership is
   * per-weekday — returned as a `customerId -> rank` map (rank 0 = visited
   * first). Empty when the van has no prior sheet. Feeds `createSheetForVan`
   * so a freshly generated sheet is pre-sorted into the real-world route order
   * the driver settled into, instead of the static hand-set `routeSequence`
   * (Next-Day Tasks #10).
   *
   * Ordering key is `recordedAt ?? deliveredAt` — the same "Sheet Order" the
   * dashboard shows (vendor-dashboard `utils/sort-items.ts`). `recordedAt` is
   * stamped on the first move off PENDING for EVERY terminal status, so a
   * failed / rescheduled visit still contributes its true position on the
   * route. Stops never actioned (still PENDING) have neither timestamp and
   * fall back to their stored `sequence`, trailing the visited ones. CANCELLED
   * items (pull-forward artifacts, never really on the route) are ignored.
   */
  private async getLearnedCustomerOrder(
    db: Prisma.TransactionClient | PrismaService,
    vendorId: string,
    vanId: string,
    dayOfWeek: number,
    targetDate: Date,
  ): Promise<Map<string, number>> {
    const startOfDay = new Date(targetDate);
    startOfDay.setHours(0, 0, 0, 0);

    const recentSheets = await db.dailySheet.findMany({
      where: { vendorId, vanId, date: { lt: startOfDay } },
      orderBy: { date: 'desc' },
      take: 8,
      select: { id: true, date: true },
    });
    if (recentSheets.length === 0) return new Map();

    // Prefer the last sheet on the same weekday (its customer set overlaps
    // today's the most); fall back to the single most recent run otherwise.
    const sourceSheet =
      recentSheets.find((s) => s.date.getDay() === dayOfWeek) ?? recentSheets[0];

    const items = await db.dailySheetItem.findMany({
      where: { dailySheetId: sourceSheet.id, status: { not: 'CANCELLED' } },
      select: { customerId: true, sequence: true, recordedAt: true, deliveredAt: true },
    });
    if (items.length === 0) return new Map();

    const ts = (i: { recordedAt: Date | null; deliveredAt: Date | null }): number | null => {
      const t = i.recordedAt ?? i.deliveredAt;
      return t ? t.getTime() : null;
    };

    const ordered = [...items].sort((a, b) => {
      const ta = ts(a);
      const tb = ts(b);
      if (ta != null && tb != null) return ta - tb;
      if (ta != null) return -1;
      if (tb != null) return 1;
      return a.sequence - b.sequence;
    });

    const rank = new Map<string, number>();
    for (const i of ordered) {
      if (!rank.has(i.customerId)) rank.set(i.customerId, rank.size);
    }
    return rank;
  }

  /**
   * Builds and creates a single van's sheet for a date: regular schedule
   * items, rescheduled-item pull-forward (auto-cancelling anything older
   * than 60 days), and eligible on-demand orders. Extracted verbatim from
   * `DailySheetProcessor.generateForVendor`'s per-van loop body so the
   * nightly/manual generation path and the one-off `ensureSheetForVanDate`
   * caller share identical sheet-creation behavior. `plannedOrders` is
   * filtered internally to this van (or unassigned); the caller is
   * responsible for removing any orders this call consumed from a
   * vendor-wide pool shared across multiple vans (see the processor).
   */
  async createSheetForVan(
    db: Prisma.TransactionClient | PrismaService,
    vendorId: string,
    van: {
      id: string;
      defaultDriverId: string | null;
      defaultSalesmanId?: string | null;
      routes: { id: string }[];
      defaultCrew: { userId: string; role: CrewRole }[];
      deliverySchedules: { customerId: string; routeSequence: number | null }[];
    },
    targetDate: Date,
    dayOfWeek: number,
    defaultProduct: { id: string },
    plannedOrders: { id: string; customerId: string; productId: string; dispatchVanId: string | null }[],
  ): Promise<{
    sheet: { id: string; isClosed: boolean };
    eligibleOnDemandOrderIds: string[];
    alreadyInsertedOnDemandOrderIds: string[];
  }> {
    const startOfDay = new Date(targetDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDate);
    endOfDay.setHours(23, 59, 59, 999);

    const schedules = van.deliverySchedules;
    const routeId = van.routes[0]?.id ?? null;

    // Fetch any RESCHEDULED items from previous sheets for customers on this van's schedule
    const customerIds = schedules.map((s) => s.customerId);
    const cutoffDate = new Date(targetDate);
    cutoffDate.setDate(cutoffDate.getDate() - 60);

    const rescheduledItems = await db.dailySheetItem.findMany({
      where: {
        status: 'RESCHEDULED',
        customerId: { in: customerIds },
        dailySheet: { vendorId, date: { gte: cutoffDate, lt: targetDate } },
      },
      select: { id: true, customerId: true, productId: true },
    });

    // Auto-cancel RESCHEDULED items older than 60 days for these customers
    await db.dailySheetItem.updateMany({
      where: {
        status: 'RESCHEDULED',
        customerId: { in: customerIds },
        dailySheet: { vendorId, date: { lt: cutoffDate } },
      },
      data: { status: 'CANCELLED' },
    });

    // Build unique set of rescheduled customerIds to avoid duplicates
    const rescheduledCustomerIds = new Set(rescheduledItems.map((i) => i.customerId));

    // Regular scheduled customers (exclude those already covered by rescheduled)
    const regularSchedules = schedules.filter((s) => !rescheduledCustomerIds.has(s.customerId));

    // On-demand orders assigned to this van (or unassigned)
    const vanOnDemandOrders = plannedOrders.filter(
      (o) => o.dispatchVanId === van.id || o.dispatchVanId === null,
    );

    // Idempotency: skip orders already inserted into any sheet for this vendor+date
    const alreadyInsertedOrderIds = new Set<string>();
    if (vanOnDemandOrders.length > 0) {
      const existingItems = await db.dailySheetItem.findMany({
        where: {
          sourceOrderId: { in: vanOnDemandOrders.map((o) => o.id) },
          dailySheet: { vendorId, date: { gte: startOfDay, lte: endOfDay } },
        },
        select: { sourceOrderId: true },
      });
      existingItems.forEach((i) => {
        if (i.sourceOrderId) alreadyInsertedOrderIds.add(i.sourceOrderId);
      });
    }

    const eligibleOnDemandOrders = vanOnDemandOrders.filter(
      (o) => !alreadyInsertedOrderIds.has(o.id),
    );

    // Reorder the regular schedule to mirror the sequence the driver actually
    // followed on this van's last run (Next-Day Tasks #10). The hand-set
    // per-customer `routeSequence` is only the starting point; once a real
    // sheet exists, its recorded delivery timeline predicts tomorrow's route
    // better than the static plan. Customers with no history (new to the
    // route, or skipped last time) keep their `routeSequence`/name order and
    // trail the learned ones. Falls back to the old behavior verbatim when the
    // van has never run.
    const learnedOrder = await this.getLearnedCustomerOrder(db, vendorId, van.id, dayOfWeek, targetDate);
    const useLearnedOrder = learnedOrder.size > 0;
    const orderedRegularSchedules = useLearnedOrder
      ? regularSchedules
          .map((s, i) => ({ s, i, rank: learnedOrder.get(s.customerId) ?? Number.MAX_SAFE_INTEGER }))
          .sort((a, b) => a.rank - b.rank || a.i - b.i)
          .map((x) => x.s)
      : regularSchedules;

    const baseCount = regularSchedules.length + rescheduledItems.length;
    const allItems = [
      ...orderedRegularSchedules.map((s, index) => ({
        customerId: s.customerId,
        sequence: useLearnedOrder ? index + 1 : (s.routeSequence ?? index + 1),
        productId: defaultProduct.id,
        deliveryType: 'SCHEDULED' as const,
      })),
      ...rescheduledItems.map((item, index) => ({
        customerId: item.customerId,
        sequence: regularSchedules.length + index + 1,
        productId: item.productId,
        deliveryType: 'SCHEDULED' as const,
        carriedFromItemId: item.id,
      })),
      ...eligibleOnDemandOrders.map((order, index) => ({
        customerId: order.customerId,
        productId: order.productId,
        sequence: baseCount + index + 1,
        deliveryType: 'ON_DEMAND' as const,
        sourceOrderId: order.id,
      })),
    ];

    // Who drives today: the van's default salesman takes priority over its
    // default driver (owner decision — see resolveEffectiveDriverId). The
    // caller (processor / ensureSheetForVanDate) already guarantees one of
    // the two is set before calling createSheetForVan.
    const driverId = resolveEffectiveDriverId(van) as string;

    // The sheet's salesman is stored explicitly (never inferred in the UI): the
    // van's default-crew salesman, else its default salesman, else the driver.
    const salesmanId = resolveEffectiveSalesmanId(van, driverId);

    // Snapshot the van's default loaders onto the sheet (the salesman lives on
    // the sheet row itself). The crew must be explicitly confirmed
    // (crewConfirmed=false) before trips start.
    const crewSnapshot = van.defaultCrew.filter(
      (c) => c.role !== CrewRole.SALESMAN && c.userId !== driverId && c.userId !== salesmanId,
    );

    const sheet = await db.dailySheet.create({
      data: {
        vendorId,
        routeId,
        vanId: van.id,
        driverId,
        salesmanId,
        date: targetDate,
        items: { create: allItems },
        crew: {
          create: crewSnapshot.map((c) => ({ userId: c.userId, role: c.role })),
        },
      },
    });

    // Mark old RESCHEDULED items as CANCELLED (moved to new sheet)
    if (rescheduledItems.length > 0) {
      await db.dailySheetItem.updateMany({
        where: { id: { in: rescheduledItems.map((i) => i.id) } },
        data: { status: 'CANCELLED' },
      });
    }

    // Update on-demand orders to INSERTED_IN_SHEET
    if (eligibleOnDemandOrders.length > 0) {
      await db.customerOrder.updateMany({
        where: { id: { in: eligibleOnDemandOrders.map((o) => o.id) } },
        data: { dispatchStatus: 'INSERTED_IN_SHEET', dispatchedAt: new Date() },
      });
    }

    return {
      sheet,
      eligibleOnDemandOrderIds: eligibleOnDemandOrders.map((o) => o.id),
      alreadyInsertedOnDemandOrderIds: Array.from(alreadyInsertedOrderIds),
    };
  }

  async submitDelivery(user: AuthUser, itemId: string, dto: SubmitDeliveryDto) {
    if (dto.photoKey) assertOwnedStorageKey(dto.photoKey, ['delivery-photos'], user.vendorId, 'photoKey');
    const vendorId = user.vendorId;
    const item = await this.prisma.dailySheetItem.findUnique({
      where: { id: itemId },
      include: {
        customer: { select: { name: true, customerCode: true, phoneNumber: true, paymentType: true, isBillingExempt: true, deductsIncomeTax: true, financialBalance: true, customPrices: { select: { productId: true, customPrice: true } } } },
        product: { select: { name: true, basePrice: true } },
        dailySheet: { select: { vendorId: true, date: true, isClosed: true, vendor: { select: { name: true, depositsEnabled: true } }, van: { select: { plateNumber: true } } } },
      },
    });

    if (!item || item.dailySheet.vendorId !== vendorId) {
      throw new NotFoundException('Sheet item not found');
    }

    // A voided item is struck from the operational record — no resubmit, no edit.
    this.assertItemNotVoided(item);

    // A closed sheet is immutable via the normal delivery flow. Retroactive
    // changes go through Correction Entry (addCorrectionItem) or a reopen; a
    // recorded stop is removed via the dedicated void action.
    if (item.dailySheet.isClosed) {
      throw new ConflictException(
        'This sheet is closed. Use Correction Entry to add a missed delivery, or reopen the sheet.',
      );
    }

    // VOIDED is a state, not a submittable outcome — it has its own action,
    // permission, ledger reversal and audit entry. Block it here so a client
    // can't reach it through the generic status enum.
    if ((dto.status as string) === 'VOIDED') {
      throw new BadRequestException('Use the void action to void a delivery');
    }

    const TERMINAL_STATUSES: string[] = ['COMPLETED', 'EMPTY_ONLY', 'NOT_AVAILABLE', 'CANCELLED'];
    if (TERMINAL_STATUSES.includes(item.status) && !dto.forceResubmit) {
      throw new ConflictException(
        `Delivery already recorded as ${item.status}. Set forceResubmit=true to override.`
      );
    }
    // Force-resubmit needs an active unlock window unless the caller holds daily_sheets:manage_edit_locks
    if (dto.forceResubmit && TERMINAL_STATUSES.includes(item.status) && !(await this.canBypassEditLock(user))) {
      const hasActiveUnlock = item.editUnlockExpiresAt && item.editUnlockExpiresAt > new Date();
      if (!hasActiveUnlock) {
        throw new ForbiddenException('Edit not permitted. Ask staff to unlock this delivery first.');
      }
    }
    if (dto.forceResubmit && TERMINAL_STATUSES.includes(item.status)) {
      await this.audit.log({
        vendorId,
        userId: user.userId,
        userName: user.name,
        action: 'DELIVERY_EDIT_OVERRIDE',
        entity: 'DailySheetItem',
        entityId: itemId,
        changes: {
          before: { status: item.status, filledDropped: item.filledDropped, emptyReceived: item.emptyReceived, filledReceived: item.filledReceived },
          after: { status: dto.status, filledDropped: dto.filledDropped, emptyReceived: dto.emptyReceived, filledReceived: dto.filledReceived },
        },
      });
    }

    // Block delivery while instruction messages (requiresAck) anywhere in this
    // CUSTOMER's conversation are unacknowledged — scoped by customer, not by
    // this single delivery item. Conversation is per-customer (not per-item),
    // and delivery for a weekly/infrequent-schedule customer is often a brand
    // new DailySheetItem each time an instruction was raised against a prior
    // one; the gate must therefore follow the customer across sheets, not stay
    // pinned to the item the instruction happened to be posted against. Casual
    // conversation replies do NOT block (Communication Center §9); pre-existing
    // notes were backfilled requiresAck=true.
    const unacknowledgedCount = await this.prisma.conversationMessage.count({
      where: {
        requiresAck: true,
        acknowledgedAt: null,
        deletedAt: null,
        conversation: { customerId: item.customerId },
      },
    });
    if (unacknowledgedCount > 0) {
      throw new BadRequestException(
        `This customer has ${unacknowledgedCount} unacknowledged instruction message(s). Acknowledge them in Communications before recording this delivery.`,
      );
    }

    // Income tax withheld by the customer. Omitted keeps what this stop already
    // recorded; it counts towards the collection policies like cash does.
    const taxDeducted = dto.taxDeducted ?? item.taxDeducted ?? 0;
    if (taxDeducted > (item.taxDeducted ?? 0)) assertTaxAllowed(item.customer, taxDeducted);

    // Monthly Customer Collection Policy — minimum-collection gate. Runs before
    // any transaction/ledger write and never alters how cash is applied once
    // accepted (docs/features/monthly-customer-collection-policy.md §6.3).
    if (item.customer.paymentType === PaymentType.MONTHLY && !item.customer.isBillingExempt) {
      const policy = await this.collectionPolicy.getPolicy(vendorId);
      if (policy.enabled) {
        const { prevMonthOutstanding, currentMonthPaid } = await this.getRemainingPrevOutstanding(
          vendorId,
          item.customerId,
          item.customer.financialBalance,
          item.dailySheet.date,
        );
        // Back out this item's own previously saved cash (resubmit correctness).
        // Safe unconditionally: a first-time submission's saved cashCollected is 0.
        const remainingPreviousOutstanding = Math.max(
          prevMonthOutstanding - (currentMonthPaid - item.cashCollected - (item.taxDeducted ?? 0)),
          0,
        );
        const policyResult = evaluateCollectionPolicy(policy, {
          paymentType: item.customer.paymentType,
          isBillingExempt: item.customer.isBillingExempt,
          remainingPreviousOutstanding,
          cashCollected: dto.cashCollected + taxDeducted,
        });

        if (policyResult.applies && !policyResult.satisfied) {
          throw new UnprocessableEntityException({
            code: 'COLLECTION_POLICY_VIOLATION',
            message:
              "Cash collected does not satisfy the vendor's minimum collection policy for the previous month's outstanding balance.",
            ...policyResult,
          });
        }
        if (policyResult.reason === 'ZERO_CASH') {
          await this.audit.log({
            vendorId,
            userId: user.userId,
            userName: user.name,
            action: 'COLLECTION_POLICY_ZERO_CASH',
            entity: 'DailySheetItem',
            entityId: itemId,
            changes: { after: policyResult },
          });
        }
      }
    }

    // Auto-detect EMPTY_ONLY: if submitted as COMPLETED with 0 filledDropped, it's an empty-only pickup.
    // Hoisted above the Cash Collection Policy gate (below) so both the gate and the
    // transaction share one definition — docs/features/cash-customer-collection-policy.md §9.2
    // step 3. Behavior-neutral: neither value depends on the active-trip check.
    const resolvedStatus =
      dto.status === DeliveryStatus.COMPLETED && dto.filledDropped === 0
        ? DeliveryStatus.EMPTY_ONLY
        : dto.status;

    // Van stock gate — filledDropped can never exceed what's actually on the van
    // for this product: everything loaded across today's trips, plus filledReceived
    // picked back up from OTHER customers on this sheet, minus what's already been
    // delivered to other customers. DailySheetItem carries no per-trip attribution
    // (see checkinLoad's returnedFilled check above for the same constraint), so
    // this is scoped to the whole sheet/product rather than a single trip — that
    // still correctly rejects delivering more than was ever loaded across the day.
    // Legacy loads with a null productId (recorded before per-product loads existed)
    // count toward every product's pool so old sheets aren't falsely blocked.
    const isPostingDelivery = resolvedStatus === DeliveryStatus.COMPLETED || resolvedStatus === DeliveryStatus.EMPTY_ONLY;
    if (isPostingDelivery && dto.filledDropped > 0) {
      const [loadedAgg, othersAgg] = await Promise.all([
        this.prisma.dailySheetLoad.aggregate({
          where: { dailySheetId: item.dailySheetId, OR: [{ productId: item.productId }, { productId: null }] },
          _sum: { loadedFilled: true },
        }),
        this.prisma.dailySheetItem.aggregate({
          where: {
            dailySheetId: item.dailySheetId,
            productId: item.productId,
            id: { not: itemId },
            status: { in: [DeliveryStatus.COMPLETED, DeliveryStatus.EMPTY_ONLY] },
          },
          _sum: { filledDropped: true, filledReceived: true },
        }),
      ]);
      const totalLoaded = loadedAgg._sum.loadedFilled ?? 0;
      const othersDropped = othersAgg._sum.filledDropped ?? 0;
      const othersReceived = othersAgg._sum.filledReceived ?? 0;
      const availableStock = Math.max(totalLoaded + othersReceived - othersDropped, 0);
      if (dto.filledDropped > availableStock) {
        throw new UnprocessableEntityException({
          code: 'STOCK_EXCEEDED',
          message: `Cannot deliver ${dto.filledDropped} bottles — only ${availableStock} left on the van for this product (loaded ${totalLoaded}, already delivered ${othersDropped} to other customers today).`,
          availableStock,
          totalLoaded,
          requestedFilledDropped: dto.filledDropped,
        });
      }
    }

    const customPrice = item.customer.customPrices.find(
      (p) => p.productId === item.productId,
    );
    const price = item.customer.isBillingExempt
      ? 0
      : (customPrice ? customPrice.customPrice : item.product.basePrice);

    // Cash Customer Collection Policy — proportional-settlement credit gate. Runs
    // before any transaction/ledger write and never alters how cash is applied
    // once accepted (docs/features/cash-customer-collection-policy.md §9.2).
    if (item.customer.paymentType === PaymentType.CASH && !item.customer.isBillingExempt) {
      const cashPolicy = await this.collectionPolicy.getCashPolicy(vendorId);
      if (cashPolicy.enabled) {
        const isPostingStatus =
          resolvedStatus === DeliveryStatus.COMPLETED || resolvedStatus === DeliveryStatus.EMPTY_ONLY;
        // Net of any filled bottles taken back — credited at the same rate, so
        // the actual charge (and thus required collection) is lower.
        const chargeAmount = isPostingStatus ? (dto.filledDropped - (dto.filledReceived ?? 0)) * price : 0;
        const priorLedgerEffect = await this.getPriorLedgerEffect(itemId);
        const currentBalance = item.customer.financialBalance - priorLedgerEffect;

        const cashPolicyResult = evaluateCashCollectionPolicy(cashPolicy, {
          paymentType: item.customer.paymentType,
          isBillingExempt: item.customer.isBillingExempt,
          currentBalance,
          chargeAmount,
          cashCollected: dto.cashCollected + taxDeducted,
        });

        if (cashPolicyResult.applies && !cashPolicyResult.satisfied) {
          throw new UnprocessableEntityException({
            code: 'CASH_COLLECTION_POLICY_VIOLATION',
            message:
              "Cash collected does not satisfy the vendor's collection policy for this customer's current balance.",
            ...cashPolicyResult,
          });
        }
      }
    }

    const activeLoad = await this.prisma.dailySheetLoad.findFirst({
      where: { dailySheetId: item.dailySheetId, endedAt: null },
    });
    if (!activeLoad) {
      throw new BadRequestException('No active trip. Start a trip before recording deliveries.');
    }

    // Resolve the delivery push master-switch BEFORE the transaction so the
    // gate check never adds I/O inside the interactive transaction.
    const deliveryPushEnabled = await this.notifSettings.isEnabled(
      vendorId,
      NotificationType.DELIVERY_RECEIPT,
      NotificationChannel.PUSH,
    );

    const result = await this.prisma.$transaction(async (tx) => {
      let updatedWallet: { balance: number } | null = null;
      let updatedCustomer: { financialBalance: number } | null = null;

      // Serialise against a concurrent voidDelivery / correctClosedDelivery on
      // this same item (mirrors correctClosedDelivery). Every guard above ran
      // against a pre-transaction read; without this lock + re-read a void that
      // commits in between would be silently undone by the writes below (its
      // ledger reversal lost, the item resurrected out of VOIDED).
      // DailySheetItem.id is a text column — bound as a tagged-template param.
      await tx.$queryRaw`SELECT 1 FROM "DailySheetItem" WHERE id = ${itemId} FOR UPDATE`;
      const fresh = await tx.dailySheetItem.findUnique({
        where: { id: itemId },
        select: { status: true, voidedAt: true },
      });
      if (!fresh || fresh.status === DeliveryStatus.VOIDED || fresh.voidedAt) {
        throw new ConflictException(
          'This delivery has been voided and cannot be modified',
        );
      }

      const updatedItem = await tx.dailySheetItem.update({
        where: { id: itemId },
        data: {
          status: resolvedStatus,
          filledDropped: dto.filledDropped,
          emptyReceived: dto.emptyReceived,
          filledReceived: dto.filledReceived,
          cashCollected: dto.cashCollected,
          taxDeducted:
            resolvedStatus === DeliveryStatus.COMPLETED || resolvedStatus === DeliveryStatus.EMPTY_ONLY
              ? taxDeducted
              : 0,
          reason: dto.reason,
          failureCategory: dto.failureCategory,
          photoKey: dto.photoKey,
          pricePerBottle: price,
          depositCashCollected: dto.depositCashCollected ?? 0,
          depositBottlesCollected: dto.depositBottlesCollected ?? 0,
          depositBottlesReturned: dto.depositBottlesReturned ?? 0,
          depositProductId: dto.depositProductId ?? null,
          ...(resolvedStatus === DeliveryStatus.COMPLETED || resolvedStatus === DeliveryStatus.EMPTY_ONLY
            ? { deliveredAt: new Date() }
            : { deliveredAt: null }),
          // Route-timeline anchor — stamped only on the first transition off
          // PENDING (any terminal status, incl. NOT_AVAILABLE/RESCHEDULED which
          // never get a deliveredAt), never rewritten on later edits/resubmits.
          // The queue sorts on COALESCE(deliveredAt, recordedAt).
          ...(item.status === DeliveryStatus.PENDING ? { recordedAt: new Date() } : {}),
          ...(dto.forceResubmit ? { editUnlockedBy: null, editUnlockExpiresAt: null, editRequestedAt: null } : {}),
          // Same trigger as the DELIVERY_EDIT_OVERRIDE audit log entry above —
          // a genuine re-record of an already-terminal item, not a first-time submit.
          ...(dto.forceResubmit && TERMINAL_STATUSES.includes(item.status)
            ? { editCount: { increment: 1 }, lastEditedAt: new Date() }
            // First-time recording only — stamp the trip this delivery happened
            // under. Left untouched on an edit/forceResubmit of an already-terminal
            // item so it stays attributed to whichever trip it was originally
            // recorded in (activeLoad here may be a LATER trip than that one).
            : { dailySheetLoadId: activeLoad.id }),
        },
      });

      // Leaving a ledger-bearing state (COMPLETED / EMPTY_ONLY) for one that
      // carries no ledger effect (NOT_AVAILABLE / RESCHEDULED / CANCELLED /
      // PENDING): the posted DELIVERY/PAYMENT rows and their financialBalance +
      // bottle-wallet effects must be reversed, or they are silently orphaned
      // on the customer's ledger. Uses the exact same all-zero idempotent-repost
      // + leftover-row cleanup that voidDelivery relies on — no new ledger logic.
      // Keyed off `fresh.status` (the row locked + re-read above), not the
      // pre-transaction read, so the reversal decision can't be raced.
      const wasLedgerBearing =
        fresh.status === DeliveryStatus.COMPLETED ||
        fresh.status === DeliveryStatus.EMPTY_ONLY;
      const nowLedgerBearing =
        resolvedStatus === DeliveryStatus.COMPLETED ||
        resolvedStatus === DeliveryStatus.EMPTY_ONLY;
      if (wasLedgerBearing && !nowLedgerBearing) {
        const ledgerRowCount = await tx.transaction.count({
          where: { dailySheetItemId: itemId, type: TransactionType.DELIVERY },
        });
        if (ledgerRowCount > 0) {
          await this.ledger.recordDelivery(
            {
              vendorId,
              customerId: item.customerId,
              productId: item.productId,
              dailySheetId: item.dailySheetId,
              dailySheetItemId: itemId,
              filledDropped: 0,
              emptyReceived: 0,
              filledReceived: 0,
              cashCollected: 0,
              taxDeducted: 0,
              pricePerBottle: item.pricePerBottle,
              ...(item.isCorrection ? { occurredAt: item.dailySheet.date } : {}),
            },
            tx,
          );
          // applyIdempotentRepost leaves one zero-value DELIVERY row keyed to the
          // item (and deletes the PAYMENT row) — drop the leftover, same as
          // voidDelivery, so nothing shows for a delivery that was un-recorded.
          await tx.transaction.deleteMany({
            where: { dailySheetItemId: itemId, type: TransactionType.DELIVERY },
          });
        }
      }

      if (
        resolvedStatus === DeliveryStatus.COMPLETED ||
        resolvedStatus === DeliveryStatus.EMPTY_ONLY
      ) {
        await this.ledger.recordDelivery({
          vendorId,
          customerId: item.customerId,
          productId: item.productId,
          dailySheetId: item.dailySheetId,
          dailySheetItemId: itemId,
          filledDropped: dto.filledDropped,
          emptyReceived: dto.emptyReceived,
          filledReceived: dto.filledReceived,
          cashCollected: dto.cashCollected,
          taxDeducted,
          pricePerBottle: price,
          // A correction entry's ledger rows stay dated to the sheet, even when
          // edited later — mirrors addCorrectionItem. Normal deliveries keep
          // "now" (same day as the open sheet anyway).
          ...(item.isCorrection ? { occurredAt: item.dailySheet.date } : {}),
        }, tx);

        // Read via `tx`, not `this.prisma` — ledger.recordDelivery() just wrote the
        // new balances on this same transaction's connection; a read through the
        // outer client (a different Postgres session) can't see an uncommitted
        // write, so it would silently return the PRE-delivery balance instead
        // (this was a real bug: bottleBalanceAfter/financialBalanceAfter snapshots
        // — and the receipt PDF's "Total Outstanding Balance" — always showed the
        // customer's balance from before this delivery, not after).
        updatedWallet = await tx.bottleWallet.findUnique({
          where: { customerId_productId: { customerId: item.customerId, productId: item.productId } },
          select: { balance: true },
        });

        updatedCustomer = await tx.customer.findUnique({
          where: { id: item.customerId },
          select: { financialBalance: true },
        });

        await tx.dailySheetItem.update({
          where: { id: itemId },
          data: {
            bottleBalanceAfter: updatedWallet?.balance ?? null,
            financialBalanceAfter: updatedCustomer?.financialBalance ?? null,
          },
        });
      }

      // Customer Deposits (owner-requested 2026-09-29) — sync this item's up-to-3
      // deposit slots to the current dto, entirely separate from the
      // financialBalance/BottleWallet math above. Gated on the vendor's
      // depositsEnabled flag (read alongside `item` at the top, zero extra
      // queries) so vendors who don't use deposits pay no cost on this hot path.
      // Unconditional on resolvedStatus, unlike the ledger block above — a
      // resubmit that leaves COMPLETED/EMPTY_ONLY must still zero out (not
      // orphan) any deposit collected under the earlier submission, and a
      // deposit can legitimately be collected even on a failed-delivery stop.
      if (item.dailySheet.vendor.depositsEnabled) {
        await this.customerDeposits.syncDeliveryEntriesTx(tx, user, {
          customerId: item.customerId,
          dailySheetItemId: itemId,
          effectiveDate: new Date(),
          cashCollected: dto.depositCashCollected ?? 0,
          bottlesCollected: dto.depositBottlesCollected ?? 0,
          bottlesReturned: dto.depositBottlesReturned ?? 0,
          bottleProductId: dto.depositProductId,
        });
      }

      if (resolvedStatus !== 'PENDING') {
        await this.audit.log({
          vendorId,
          userId: user.userId,
          userName: user.name,
          action: 'DELIVERY_SUBMIT',
          entity: 'DailySheetItem',
          entityId: itemId,
          changes: { after: { status: resolvedStatus, filledDropped: dto.filledDropped, emptyReceived: dto.emptyReceived, cashCollected: dto.cashCollected, taxDeducted } },
        });
      }

      // FCM: notify customer on completed delivery (fire-and-forget)
      if (resolvedStatus === DeliveryStatus.COMPLETED || resolvedStatus === DeliveryStatus.EMPTY_ONLY) {
        if (deliveryPushEnabled) {
          this.fcm.sendToCustomer(
            item.customerId,
            'Delivery Completed',
            `${dto.filledDropped} bottle(s) delivered. Empty received: ${dto.emptyReceived}.`,
            { type: 'DELIVERY', itemId },
          ).catch((e: Error) => this.logger.warn(`FCM delivery-complete failed for item ${itemId}: ${e.message}`));
        }

        // WhatsApp PDF receipt: only when bottles were actually dropped (not empty-only pickups)
        if (resolvedStatus === DeliveryStatus.COMPLETED && item.customer.phoneNumber) {
          // Keyed off the item having ALREADY been a completed delivery, not off
          // whatsappSentAt: that stamp is only written by the queue worker after a
          // successful send, so a quick re-edit (worker hasn't stamped yet) or a
          // failed/rate-limited previous send left it null and the edit wrongly
          // went out as a plain `delivery_receipt`.
          const isCorrection = !!dto.forceResubmit && item.status === DeliveryStatus.COMPLETED;
          // Reset whatsappSentAt so processor stamps it fresh after sending
          if (isCorrection) {
            // Must go through `tx`: this transaction already holds a row lock on
            // the item (FOR UPDATE + update above), so a write via the outer client
            // (another connection) would block on it until the tx timed out (P2028).
            await tx.dailySheetItem.update({ where: { id: itemId }, data: { whatsappSentAt: null } });
          }
          const now = new Date();
          const previousMonthOutstanding =
            item.customer.paymentType === PaymentType.MONTHLY
              ? await this.getPreviousMonthOutstanding(
                  tx,
                  vendorId,
                  item.customerId,
                  updatedCustomer?.financialBalance ?? 0,
                  item.dailySheet.date,
                )
              : undefined;
          const depositHeld = await this.getDepositHeldForReceipt(tx, vendorId, item.customerId);
          const receiptData = {
            customerName: item.customer.name,
            customerCode: item.customer.customerCode,
            productName: item.product.name,
            van: item.dailySheet.van?.plateNumber,
            filledDropped: dto.filledDropped,
            emptyReceived: dto.emptyReceived ?? 0,
            filledReceived: dto.filledReceived ?? 0,
            cashCollected: dto.cashCollected ?? 0,
            ...(taxDeducted > 0 ? { taxDeducted } : {}),
            pricePerBottle: price,
            financialBalanceAfter: updatedCustomer?.financialBalance ?? 0,
            bottleBalanceAfter: updatedWallet?.balance ?? 0,
            deliveryDate: item.dailySheet.date.toISOString().slice(0, 10),
            deliveryTime: now.toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi' }),
            vendorName: item.dailySheet.vendor?.name ?? 'Water Supply',
            previousMonthOutstanding,
            ...depositHeld,
          };
          // On a correction, the Meta-approved `delivery_corrected` template (DOCUMENT
          // header) carries the corrected receipt PDF itself — one message instead of
          // the normal `delivery_receipt`. {{1}} name · {{2}} delivered qty ·
          // {{3}} cash collected · {{4}} empty received · {{5}} customer code · {{6}} date.
          this.notifications.queueWhatsAppPdf(
            item.customer.phoneNumber,
            receiptData,
            { entityType: 'DELIVERY_ITEM', entityId: itemId, vendorId, type: NotificationType.DELIVERY_RECEIPT, recipientType: 'CUSTOMER', recipientId: item.customerId },
            isCorrection
              ? {
                  name: CloudTemplateNames.DELIVERY_CORRECTED,
                  bodyParams: [
                    item.customer.name,
                    String(dto.filledDropped ?? 0),
                    formatPaidAmount(dto.cashCollected ?? 0, taxDeducted),
                    String(dto.emptyReceived ?? 0),
                    item.customer.customerCode,
                    receiptData.deliveryDate,
                  ],
                }
              : undefined,
          ).catch((e: Error) => this.logger.warn(`WhatsApp PDF delivery-${isCorrection ? 'correction' : 'complete'} failed for item ${itemId}: ${e.message}`));
        }
      }

      // Auto-create delivery issue for failed/rescheduled deliveries
      const failureStatuses: DeliveryStatus[] = [
        DeliveryStatus.NOT_AVAILABLE,
        DeliveryStatus.RESCHEDULED,
      ];
      if (failureStatuses.includes(resolvedStatus)) {
        this.deliveryIssue.createForItem(vendorId, itemId).catch((e: Error) =>
          this.logger.warn(`Auto-issue creation failed for item ${itemId}: ${e.message}`),
        );
      }

      // Delivery Issues Phase 5 — close the loop the other way: if THIS item
      // (same id, possibly after a Plan/Bulk-Schedule move to a new sheet)
      // now completes successfully, auto-resolve any still-open issue tied to
      // it. autoResolveOnSuccess() is a single indexed no-op lookup when no
      // issue exists for this item, so ordinary completed deliveries that
      // never had an issue are entirely unaffected.
      if (resolvedStatus === DeliveryStatus.COMPLETED || resolvedStatus === DeliveryStatus.EMPTY_ONLY) {
        this.deliveryIssue.autoResolveOnSuccess(vendorId, itemId, user.userId).catch((e: Error) =>
          this.logger.warn(`Auto-resolve issue failed for item ${itemId}: ${e.message}`),
        );
      }

      // FCM: notify customer on any delivery failure (fire-and-forget).
      // Gated with the delivery push flow so the vendor's master switch applies.
      if (
        deliveryPushEnabled &&
        (resolvedStatus === DeliveryStatus.NOT_AVAILABLE ||
          resolvedStatus === DeliveryStatus.RESCHEDULED ||
          resolvedStatus === DeliveryStatus.CANCELLED)
      ) {
        const failureBody = dto.reason
          ? `Your delivery could not be completed. Reason: ${dto.reason}`
          : 'Your delivery could not be completed. Please contact support.';
        this.fcm
          .sendToCustomer(
            item.customerId,
            'Delivery Unsuccessful 🚫',
            failureBody,
            { type: NOTIFICATION_EVENTS.DELIVERY_FAILED, itemId },
          )
          .catch((e: Error) => this.logger.warn(`FCM delivery-failed notification failed for item ${itemId}: ${e.message}`));
      }

      // WhatsApp: "unable to deliver" notice to the customer, with the driver's
      // photo evidence attached as the template's header image when one was
      // captured. CANCELLED excluded on purpose — that status means the stop was
      // dropped from the plan entirely, not attempted-and-failed.
      if (failureStatuses.includes(resolvedStatus) && item.customer.phoneNumber) {
        this.notifications
          .queueWhatsAppDeliveryFailure(
            item.customer.phoneNumber,
            {
              customerName: item.customer.name,
              customerCode: item.customer.customerCode,
              reasonText: this.resolveDeliveryFailureReasonText(dto.failureCategory, dto.reason),
              photoKey: dto.photoKey ?? null,
            },
            {
              entityType: 'DELIVERY_ITEM',
              entityId: itemId,
              vendorId,
              type: NotificationType.DELIVERY_FAILED,
              recipientType: 'CUSTOMER',
              recipientId: item.customerId,
            },
          )
          .catch((e: Error) => this.logger.warn(`WhatsApp delivery-failure notice failed for item ${itemId}: ${e.message}`));
      }

      return updatedItem;
    });

    const sheetDate = item.dailySheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
    ]);

    return result;
  }

  /**
   * Shared immutability guard — a voided item is struck from the operational
   * record and must not be re-recorded, edit-unlocked or edit-requested. Called
   * BEFORE the terminal-status logic in each entrypoint (the terminal-status
   * list is an allow-list in unlockDeliveryEdit but a block-list in
   * submitDelivery, so VOIDED can't just be folded into it).
   */
  private assertItemNotVoided(item: { status: string; voidedAt: Date | null }): void {
    if (item.status === 'VOIDED' || item.voidedAt) {
      throw new ConflictException('This delivery has been voided and cannot be modified');
    }
  }

  /**
   * Void a recorded stop — strike it from the operational record.
   *
   * Voidable statuses: COMPLETED, EMPTY_ONLY, NOT_AVAILABLE, RESCHEDULED,
   * CANCELLED. PENDING is rejected (nothing has happened yet). Only
   * COMPLETED/EMPTY_ONLY carry a ledger effect, so the reversal (an all-zero
   * idempotent repost that deletes the PAYMENT row and re-inflates the wallet +
   * financialBalance) runs only for those two; the other three are an
   * operational hide with an audit entry and no ledger call.
   *
   * Allowed on a closed sheet for holders of daily_sheets:void_delivery
   * (analogous to Correction Entry). On a closed sheet — or for a correction
   * item on an open sheet — the reversing ledger rows are dated to the sheet's
   * date (mirrors submitDelivery / addCorrectionItem).
   */
  async voidDelivery(user: AuthUser, itemId: string, dto: VoidDeliveryDto) {
    const vendorId = user.vendorId;

    const item = await this.prisma.dailySheetItem.findUnique({
      where: { id: itemId },
      include: {
        dailySheet: { select: { vendorId: true, isClosed: true, date: true, vendor: { select: { depositsEnabled: true } } } },
        customer: { select: { id: true } },
        product: { select: { id: true } },
      },
    });

    if (!item || item.dailySheet.vendorId !== vendorId) {
      throw new NotFoundException('Sheet item not found');
    }

    if (item.status === 'VOIDED' || item.voidedAt) {
      throw new ConflictException('This delivery is already voided');
    }

    if (item.status === 'PENDING') {
      throw new BadRequestException(
        'A pending delivery has not happened yet — mark it not available or reschedule instead of voiding',
      );
    }

    const VOIDABLE_STATUSES = ['COMPLETED', 'EMPTY_ONLY', 'NOT_AVAILABLE', 'RESCHEDULED', 'CANCELLED'];
    if (!VOIDABLE_STATUSES.includes(item.status)) {
      throw new BadRequestException(`A delivery in status ${item.status} cannot be voided`);
    }

    const originalStatus = item.status;
    const hasLedgerEffect = item.status === 'COMPLETED' || item.status === 'EMPTY_ONLY';
    // Closed sheet, or a correction item on an open sheet → reversing rows keep
    // the sheet's business date; a normal open-sheet void posts "now".
    const backdate = item.dailySheet.isClosed || item.isCorrection;

    const voidedAt = new Date();

    let tripReconcile: TripReconcileResult | null = null;

    const result = await this.prisma.$transaction(async (tx) => {
      // Atomic conditional claim — flip the row to VOIDED only while it is still
      // un-voided. Two concurrent voids race HERE: exactly one updateMany
      // matches a row; the blocked second txn re-evaluates this WHERE after the
      // first commits, matches 0 rows, and we throw a clean ConflictException
      // with no second ledger touch. Replaces the old plain findUnique re-read
      // (no row lock → both callers could read COMPLETED and both reverse the
      // ledger, double-reversing wallet + financialBalance).
      const claimed = await tx.dailySheetItem.updateMany({
        where: { id: itemId, voidedAt: null, status: { not: DeliveryStatus.VOIDED } },
        data: {
          status: DeliveryStatus.VOIDED,
          voidedAt,
          voidedById: user.userId,
          voidReason: dto.voidReason,
          voidNote: dto.voidNote ?? null,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException('This delivery is already voided');
      }

      // hasLedgerEffect is derived from the OUTER read's status
      // (COMPLETED / EMPTY_ONLY), never from a post-flip read — the row now
      // says VOIDED. A throw anywhere below rolls the whole $transaction back,
      // status flip included — that is intentional.
      if (hasLedgerEffect) {
        // Only reverse if a DELIVERY ledger row actually exists. A legacy /
        // unlinked item (ledger-bearing status but no DELIVERY txn) would make
        // recordDelivery throw a confusing raw "Cannot collect 0…" 400 — skip
        // the ledger entirely; the item is already voided by the claim above.
        const ledgerRowCount = await tx.transaction.count({
          where: { dailySheetItemId: itemId, type: TransactionType.DELIVERY },
        });

        if (ledgerRowCount > 0) {
          const priceRow = await tx.dailySheetItem.findUnique({
            where: { id: itemId },
            select: { pricePerBottle: true },
          });

          try {
            await this.ledger.recordDelivery(
              {
                vendorId,
                customerId: item.customerId,
                productId: item.productId,
                dailySheetId: item.dailySheetId,
                dailySheetItemId: itemId,
                filledDropped: 0,
                emptyReceived: 0,
                filledReceived: 0,
                cashCollected: 0,
                taxDeducted: 0,
                pricePerBottle: priceRow?.pricePerBottle ?? 0,
                // forwarded for parity with submitDelivery / addCorrectionItem;
                // the recreated zero row is deleted below, so this has no
                // persisted effect today.
                ...(backdate ? { occurredAt: item.dailySheet.date } : {}),
              },
              tx,
            );
          } catch (e) {
            if (e instanceof BadRequestException && /negative/i.test((e as Error).message)) {
              throw new UnprocessableEntityException({
                code: 'VOID_WOULD_MAKE_WALLET_NEGATIVE',
                message: 'Resolve this customer’s bottle balance before voiding this delivery.',
              });
            }
            throw e;
          }

          // applyIdempotentRepost leaves one zero-value DELIVERY row keyed to
          // the item (and deletes the PAYMENT row). Drop the leftover so nothing
          // shows on the customer statement / portal for a delivery that "never
          // happened".
          await tx.transaction.deleteMany({
            where: { dailySheetItemId: itemId, type: TransactionType.DELIVERY },
          });
        } else {
          this.logger.warn(
            `voidDelivery: item ${itemId} had a ledger-bearing status (${originalStatus}) ` +
              'but no DELIVERY transaction row — voided without a ledger reversal.',
          );
        }
      }

      // Void fields were already written by the atomic claim above; just return
      // the current row (this method returned a bare item with no includes).

      // Customer Deposits (owner-requested 2026-09-29) — a voided stop "never
      // happened", so any deposit collected/returned on it is cleaned up too
      // (all-zero sync = remove whatever entries this item posted). Same gate
      // and no-op-if-nothing-to-do behavior as submitDelivery's own sync call.
      if (item.dailySheet.vendor.depositsEnabled) {
        await this.customerDeposits.syncDeliveryEntriesTx(tx, user, {
          customerId: item.customerId,
          dailySheetItemId: itemId,
          effectiveDate: voidedAt,
          cashCollected: 0,
          bottlesCollected: 0,
          bottlesReturned: 0,
        });
      }

      // Auto-reconcile the affected trip's physical counts — a voided delivery's
      // figures go to zero, so shift the trip counts by the offsetting delta
      // (reuses the manual Post-Close Trip Correction path). No-ops on an open
      // sheet or an unattributed / product-mismatched item.
      tripReconcile = await this.reconcileTripAfterDeliveryChange(tx, {
        vendorId,
        sheetId: item.dailySheetId,
        isClosed: item.dailySheet.isClosed,
        dailySheetLoadId: item.dailySheetLoadId,
        itemProductId: item.productId,
        old: {
          filledDropped: item.filledDropped,
          emptyReceived: item.emptyReceived,
          filledReceived: item.filledReceived,
        },
        next: { filledDropped: 0, emptyReceived: 0, filledReceived: 0 },
      });

      // Van Cash Ledger hook #2 — only meaningful on a closed sheet (an open
      // sheet has no handover yet; createHandoverForClosedSheet runs at close
      // time).
      if (item.dailySheet.isClosed) {
        await this.syncVanCashLedgerForClosedSheet(tx, vendorId, item.dailySheetId);
      }

      return tx.dailySheetItem.findUnique({ where: { id: itemId } });
    });

    await this.audit.log({
      vendorId,
      userId: user.userId,
      userName: user.name,
      action: 'DELIVERY_VOIDED',
      entity: 'DailySheetItem',
      entityId: itemId,
      changes: {
        before: {
          status: originalStatus,
          filledDropped: item.filledDropped,
          emptyReceived: item.emptyReceived,
          filledReceived: item.filledReceived,
          cashCollected: item.cashCollected,
          taxDeducted: item.taxDeducted,
        },
        after: {
          status: 'VOIDED',
          voidReason: dto.voidReason,
          voidNote: dto.voidNote ?? null,
        },
      },
    });

    if (tripReconcile) {
      await this.audit.log({
        vendorId,
        userId: user.userId,
        userName: user.name,
        action: 'CLOSED_TRIP_CHECKIN_CORRECTED',
        entity: 'DailySheetLoad',
        entityId: tripReconcile.loadId,
        changes: {
          before: tripReconcile.before,
          after: {
            ...tripReconcile.after,
            correctionNote: `Auto-reconciled from closed-sheet delivery void on item ${itemId}`,
          },
        },
      });
    }

    const sheetDate = item.dailySheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
    ]);

    return result;
  }

  /**
   * Edit Closed-Sheet Delivery — directly amend the figures of an
   * already-recorded COMPLETED / EMPTY_ONLY delivery on a CLOSED sheet, keeping
   * it a single delivery row. Sits alongside Void Delivery (remove), Add Missed
   * Delivery (addCorrectionItem) and Post-Close Trip Correction; the previous
   * only path — void + re-add — split one delivery into two rows.
   *
   * The whole balance/wallet engine is ledger.recordDelivery() called with an
   * item that ALREADY has ledger rows: it posts a signed DELTA (adjusts
   * BottleWallet + Customer.financialBalance, deletes+recreates the txn rows).
   * No new ledger code.
   *
   * Skips the collection-policy / van-stock / unacknowledged-notes gates — this
   * is a historical correction, exactly like addCorrectionItem.
   *
   * ACCEPTED DIVERGENCE (same as voidDelivery / correctClosedTrip): does NOT
   * touch the frozen close-time `DailySheet.cashExpected`/`cashCollected` and
   * does NOT re-run buildReconciliation / createCasesForSheet — any close-time
   * discrepancy cases stay exactly as they were (the "modified after close"
   * banner + hybrid list/rollup recompute, see sheet-cash.util.ts, surface the
   * live figure instead of rewriting that frozen snapshot). The office-facing
   * Van Cash Ledger handover is a separate figure and IS kept live — see
   * syncVanCashLedgerForClosedSheet below.
   */
  async correctClosedDelivery(user: AuthUser, itemId: string, dto: CorrectDeliveryDto) {
    const vendorId = user.vendorId;

    const item = await this.prisma.dailySheetItem.findUnique({
      where: { id: itemId },
      include: {
        dailySheet: { select: { vendorId: true, isClosed: true, date: true } },
        customer: { select: { id: true, isBillingExempt: true, deductsIncomeTax: true } },
        product: { select: { id: true } },
      },
    });

    if (!item || item.dailySheet.vendorId !== vendorId) {
      throw new NotFoundException('Sheet item not found');
    }
    if (!item.dailySheet.isClosed) {
      throw new ConflictException('This sheet is not closed. Use the normal delivery edit.');
    }
    if (item.status === DeliveryStatus.VOIDED) {
      throw new ConflictException('This delivery is voided and cannot be corrected.');
    }
    if (
      item.status !== DeliveryStatus.COMPLETED &&
      item.status !== DeliveryStatus.EMPTY_ONLY
    ) {
      throw new BadRequestException('Only a completed delivery can be corrected.');
    }

    // Keep the existing per-bottle price unless an override is explicitly given —
    // never silently re-resolve from custom price / base price on an edit.
    const price = dto.priceOverride ?? item.pricePerBottle;

    // Mirror submitDelivery's EMPTY_ONLY auto-detect: a correction down to 0
    // filled becomes EMPTY_ONLY, and a correction back up to >0 becomes COMPLETED.
    const resolvedStatus =
      dto.filledDropped === 0 ? DeliveryStatus.EMPTY_ONLY : DeliveryStatus.COMPLETED;

    const taxDeducted = dto.taxDeducted ?? item.taxDeducted ?? 0;
    if (taxDeducted > (item.taxDeducted ?? 0)) assertTaxAllowed(item.customer, taxDeducted);

    let tripReconcile: TripReconcileResult | null = null;

    const result = await this.prisma.$transaction(async (tx) => {
      // Row lock FIRST (learned from the trip-correction review) — serialise
      // concurrent corrections of the same item so the in-txn re-read below
      // sees the prior corrector's COMMITTED row, never a stale snapshot.
      // DailySheetItem.id is a text column — bound as a tagged-template param.
      await tx.$queryRaw`SELECT 1 FROM "DailySheetItem" WHERE id = ${itemId} FOR UPDATE`;

      const fresh = await tx.dailySheetItem.findUnique({
        where: { id: itemId },
        select: { status: true, voidedAt: true },
      });
      if (
        !fresh ||
        fresh.voidedAt ||
        fresh.status === DeliveryStatus.VOIDED ||
        (fresh.status !== DeliveryStatus.COMPLETED && fresh.status !== DeliveryStatus.EMPTY_ONLY)
      ) {
        throw new ConflictException('This delivery is no longer in a correctable state.');
      }

      try {
        await this.ledger.recordDelivery(
          {
            vendorId,
            customerId: item.customerId,
            productId: item.productId,
            dailySheetId: item.dailySheetId,
            dailySheetItemId: itemId,
            filledDropped: dto.filledDropped,
            emptyReceived: dto.emptyReceived,
            filledReceived: dto.filledReceived,
            cashCollected: dto.cashCollected,
            taxDeducted,
            pricePerBottle: price,
            // Post the adjusted rows on the original delivery day, like
            // addCorrectionItem — statement / analytics / portal stay on that date.
            occurredAt: item.dailySheet.date,
          },
          tx,
        );
      } catch (e) {
        if (e instanceof BadRequestException && /negative/i.test((e as Error).message)) {
          throw new UnprocessableEntityException({
            code: 'CLOSED_DELIVERY_CORRECTION_WALLET_NEGATIVE',
            message:
              'This correction would make the customer’s bottle wallet negative. Resolve the bottle balance first.',
          });
        }
        throw e;
      }

      // Read via `tx`, not `this.prisma` — the ledger just wrote the new balances
      // on this same connection; the outer client can't see the uncommitted
      // write (same tx-visibility fix as submitDelivery / addCorrectionItem).
      const updatedWallet = await tx.bottleWallet.findUnique({
        where: { customerId_productId: { customerId: item.customerId, productId: item.productId } },
        select: { balance: true },
      });
      const updatedCustomer = await tx.customer.findUnique({
        where: { id: item.customerId },
        select: { financialBalance: true },
      });

      const updatedItem = await tx.dailySheetItem.update({
        where: { id: itemId },
        data: {
          filledDropped: dto.filledDropped,
          emptyReceived: dto.emptyReceived,
          filledReceived: dto.filledReceived,
          cashCollected: dto.cashCollected,
          taxDeducted,
          pricePerBottle: price,
          status: resolvedStatus,
          isCorrection: true,
          correctionNote: dto.correctionNote,
          correctionAddedAt: new Date(),
          editCount: { increment: 1 },
          lastEditedAt: new Date(),
          bottleBalanceAfter: updatedWallet?.balance ?? null,
          financialBalanceAfter: updatedCustomer?.financialBalance ?? null,
        },
      });

      // Auto-reconcile the affected trip's physical counts so a bottle
      // discrepancy caused purely by this correction is closed (reuses the
      // manual Post-Close Trip Correction delta path). No-ops unless the item
      // is attributed to a product-matching trip on this closed sheet.
      tripReconcile = await this.reconcileTripAfterDeliveryChange(tx, {
        vendorId,
        sheetId: item.dailySheetId,
        isClosed: item.dailySheet.isClosed,
        dailySheetLoadId: item.dailySheetLoadId,
        itemProductId: item.productId,
        old: {
          filledDropped: item.filledDropped,
          emptyReceived: item.emptyReceived,
          filledReceived: item.filledReceived,
        },
        next: {
          filledDropped: dto.filledDropped,
          emptyReceived: dto.emptyReceived,
          filledReceived: dto.filledReceived,
        },
      });

      // Van Cash Ledger hook #2 — this delivery correction just moved
      // recordDelivery's cash effect; keep the office's pending/approved
      // handover in sync with it (see syncVanCashLedgerForClosedSheet).
      await this.syncVanCashLedgerForClosedSheet(tx, vendorId, item.dailySheetId);

      return updatedItem;
    });

    await this.audit.log({
      vendorId,
      userId: user.userId,
      userName: user.name,
      action: 'CLOSED_DELIVERY_CORRECTED',
      entity: 'DailySheetItem',
      entityId: itemId,
      changes: {
        before: {
          filledDropped: item.filledDropped,
          emptyReceived: item.emptyReceived,
          filledReceived: item.filledReceived,
          cashCollected: item.cashCollected,
          taxDeducted: item.taxDeducted,
          pricePerBottle: item.pricePerBottle,
        },
        after: {
          filledDropped: dto.filledDropped,
          emptyReceived: dto.emptyReceived,
          filledReceived: dto.filledReceived,
          cashCollected: dto.cashCollected,
          taxDeducted,
          pricePerBottle: price,
          correctionNote: dto.correctionNote,
        },
      },
    });

    if (tripReconcile) {
      await this.audit.log({
        vendorId,
        userId: user.userId,
        userName: user.name,
        action: 'CLOSED_TRIP_CHECKIN_CORRECTED',
        entity: 'DailySheetLoad',
        entityId: tripReconcile.loadId,
        changes: {
          before: tripReconcile.before,
          after: {
            ...tripReconcile.after,
            correctionNote: `Auto-reconciled from closed-sheet delivery correction on item ${itemId}`,
          },
        },
      });
    }

    const sheetDate = item.dailySheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
    ]);

    return result;
  }

  async unlockDeliveryEdit(user: AuthUser, itemId: string, dto: UnlockEditDto) {
    const item = await this.prisma.dailySheetItem.findUnique({
      where: { id: itemId },
      include: { dailySheet: { select: { vendorId: true } } },
    });

    if (!item || item.dailySheet.vendorId !== user.vendorId) {
      throw new NotFoundException('Sheet item not found');
    }

    this.assertItemNotVoided(item);

    const TERMINAL_STATUSES = ['COMPLETED', 'EMPTY_ONLY', 'NOT_AVAILABLE', 'CANCELLED'];
    if (!TERMINAL_STATUSES.includes(item.status)) {
      throw new BadRequestException('Item is not in a terminal status');
    }

    const windowMinutes = dto.windowMinutes ?? 30;
    const expiresAt = new Date(Date.now() + windowMinutes * 60 * 1000);

    const updated = await this.prisma.dailySheetItem.update({
      where: { id: itemId },
      data: {
        editUnlockedBy: user.userId,
        editUnlockExpiresAt: expiresAt,
        editRequestedAt: null,
      },
    });

    await this.audit.log({
      vendorId: user.vendorId,
      userId: user.userId,
      userName: user.name,
      action: 'DELIVERY_EDIT_UNLOCK',
      entity: 'DailySheetItem',
      entityId: itemId,
      changes: {
        after: {
          unlockedBy: user.userId,
          windowMinutes,
          expiresAt: expiresAt.toISOString(),
        },
      },
    });

    return updated;
  }

  async requestDeliveryEdit(user: AuthUser, itemId: string) {
    const item = await this.prisma.dailySheetItem.findUnique({
      where: { id: itemId },
      include: {
        dailySheet: { select: { id: true, vendorId: true, salesmanId: true, date: true } },
        customer: { select: { name: true } },
      },
    });

    if (!item || item.dailySheet.vendorId !== user.vendorId) {
      throw new NotFoundException('Sheet item not found');
    }

    if (item.dailySheet.salesmanId !== user.userId) {
      throw new ForbiddenException('Only the assigned salesman can request an edit');
    }

    this.assertItemNotVoided(item);

    const TERMINAL_STATUSES = ['COMPLETED', 'EMPTY_ONLY', 'NOT_AVAILABLE', 'CANCELLED'];
    if (!TERMINAL_STATUSES.includes(item.status)) {
      throw new BadRequestException('Item is not in a terminal status');
    }

    const updated = await this.prisma.dailySheetItem.update({
      where: { id: itemId },
      data: { editRequestedAt: new Date() },
    });

    // Notify all VENDOR_ADMIN and STAFF users for this vendor
    const sheetId = item.dailySheet.id;
    const customerName = item.customer?.name ?? 'Customer';
    const salesmanName = user.name ?? 'Salesman';
    const dateStr = new Date(item.dailySheet.date).toLocaleDateString('en-PK', {
      day: 'numeric', month: 'short',
    });

    const adminUsers = await this.prisma.user.findMany({
      where: { vendorId: user.vendorId, role: { in: ['VENDOR_ADMIN', 'STAFF'] }, isActive: true },
      select: { id: true },
    });

    await Promise.all(
      adminUsers.map(async (admin) => {
        await this.inAppNotifications.create({
          userId: admin.id,
          vendorId: user.vendorId,
          type: 'DELIVERY_EDIT_REQUESTED',
          title: `Edit Request — ${customerName}`,
          message: `${salesmanName} requests to edit delivery #${item.sequence} for ${customerName} (${dateStr}).`,
          entityId: sheetId,
        });
        await this.notifications.queueFcm(
          admin.id,
          `Edit Request — ${customerName}`,
          `${salesmanName} wants to edit delivery #${item.sequence} for ${customerName} (${dateStr}).`,
          { type: 'DELIVERY_EDIT_REQUESTED', sheetId },
        );
      }),
    );

    return updated;
  }

  /**
   * Per-item edit history — reuses the generic AuditLog rows already written
   * by submitDelivery (DELIVERY_SUBMIT on every record, DELIVERY_EDIT_OVERRIDE
   * with before/after on a re-record, DELIVERY_EDIT_UNLOCK when staff grants
   * an edit window). No dedicated audit table — the entity/entityId-scoped
   * generic log already captures "first recorded X, then edited to Y" exactly;
   * this just filters it to one item and returns it oldest-first for a
   * natural timeline read (AuditService.findAll defaults to newest-first for
   * its own paginated list view).
   */
  async getItemHistory(vendorId: string, itemId: string) {
    const item = await this.prisma.dailySheetItem.findFirst({
      where: { id: itemId, dailySheet: { vendorId } },
      select: { id: true },
    });
    if (!item) {
      throw new NotFoundException('Sheet item not found');
    }

    const logs = await this.audit.findAll(vendorId, {
      entity: 'DailySheetItem',
      entityId: itemId,
      limit: 50,
    });

    return [...logs.data].reverse();
  }

  /**
   * Complete A-to-Z activity history for ONE Daily Sheet — the union of every
   * audit source already captured elsewhere, normalized into one time-sorted
   * list. No new logging: reads generic `AuditLog` (sheet / items / trips /
   * expenses / message acks), `CrewCashDistributionAuditLog`,
   * `SheetDiscrepancyCaseAuditLog`, `DamageCaseAuditLog`, `DeliveryItemMoveLog`,
   * and synthesizes entries for vehicle checks (which have no log table).
   */
  async getSheetAuditLog(vendorId: string, sheetId: string): Promise<SheetAuditLogEntry[]> {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      select: {
        id: true,
        crewConfirmedById: true,
        closureRequestedById: true,
        closureApprovedById: true,
        closureRejectedById: true,
        items: { select: { id: true, sequence: true, customer: { select: { name: true, customerCode: true } } } },
        loads: { select: { id: true, tripNumber: true } },
        expenses: { select: { id: true, description: true, category: true } },
        // Every advance, VOIDED included — voided rows are kept (soft delete), so their audit trail stays reachable.
        sheetAdvances: { select: { id: true } },
        vehicleDailyChecks: {
          select: {
            id: true, checkType: true, odometerReading: true, originalOdometerReading: true,
            recordedById: true, recordedAt: true,
            odometerEditedById: true, odometerEditedAt: true, odometerEditReason: true,
            criticalOverrideById: true, criticalOverrideAt: true, criticalOverrideNote: true,
          },
        },
      },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');

    const itemIds = sheet.items.map((i) => i.id);
    const loadIds = sheet.loads.map((l) => l.id);
    const expenseIds = sheet.expenses.map((e) => e.id);
    const advanceIds = sheet.sheetAdvances.map((a) => a.id);
    const itemLabelById = new Map(
      sheet.items.map((i) => [
        i.id,
        i.customer ? `${i.customer.name}${i.customer.customerCode ? ` (${i.customer.customerCode})` : ''}` : `Stop #${i.sequence}`,
      ]),
    );
    const tripLabelById = new Map(sheet.loads.map((l) => [l.id, `Trip ${l.tripNumber}`]));
    const expenseLabelById = new Map(sheet.expenses.map((e) => [e.id, e.description || e.category]));

    const messages = itemIds.length
      ? await this.prisma.conversationMessage.findMany({
          where: { dailySheetItemId: { in: itemIds } },
          select: { id: true, dailySheetItemId: true },
        })
      : [];
    const messageItemById = new Map(messages.map((m) => [m.id, m.dailySheetItemId]));
    const messageIds = messages.map((m) => m.id);

    const [auditRows, crewCashRows, discrepancyRows, damageRows, moveRows] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: {
          vendorId,
          OR: [
            { entity: 'DailySheet', entityId: sheetId },
            { entity: 'DailySheetItem', entityId: { in: itemIds } },
            { entity: 'DailySheetLoad', entityId: { in: loadIds } },
            { entity: 'Expense', entityId: { in: expenseIds } },
            { entity: 'SheetAdvance', entityId: { in: advanceIds } },
            // hard-deleted closed-sheet expenses no longer have a live row to key off
            { entity: 'Expense', changes: { path: ['before', 'dailySheetId'], equals: sheetId } },
            { entity: 'Expense', changes: { path: ['after', 'dailySheetId'], equals: sheetId } },
            { entity: 'ConversationMessage', entityId: { in: messageIds } },
          ],
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.crewCashDistributionAuditLog.findMany({
        where: { crewCashDistribution: { dailySheetId: sheetId } },
        include: { actor: { select: { id: true, name: true, role: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.sheetDiscrepancyCaseAuditLog.findMany({
        where: { discrepancyCase: { dailySheetId: sheetId } },
        orderBy: { createdAt: 'asc' },
      }),
      itemIds.length
        ? this.prisma.damageCaseAuditLog.findMany({
            where: { damageCase: { dailySheetItemId: { in: itemIds } } },
            orderBy: { createdAt: 'asc' },
          })
        : Promise.resolve([]),
      this.prisma.deliveryItemMoveLog.findMany({
        where: { OR: [{ fromSheetId: sheetId }, { toSheetId: sheetId }] },
        include: {
          movedBy: { select: { id: true, name: true, role: true } },
          customer: { select: { name: true, customerCode: true } },
        },
        orderBy: { movedAt: 'asc' },
      }),
    ]);

    // ── actor resolution (one query for every id gathered above) ──
    const actorIds = new Set<string>();
    for (const r of auditRows) if (r.userId) actorIds.add(r.userId);
    for (const r of discrepancyRows) actorIds.add(r.actorId);
    for (const r of damageRows) actorIds.add(r.actorId);
    for (const id of [sheet.crewConfirmedById, sheet.closureRequestedById, sheet.closureApprovedById, sheet.closureRejectedById]) {
      if (id) actorIds.add(id);
    }
    for (const c of sheet.vehicleDailyChecks) {
      for (const id of [c.recordedById, c.odometerEditedById, c.criticalOverrideById]) if (id) actorIds.add(id);
    }

    // ── entity ids referenced *inside* the before/after blobs (driver, van,
    // customer, product, crew members) — resolved to names so the timeline
    // never shows a raw uuid. ──
    const blobVanIds = new Set<string>();
    const blobCustomerIds = new Set<string>();
    const blobProductIds = new Set<string>();
    const harvestBlob = (blob: unknown) => {
      const { userIds, vanIds, customerIds, productIds } = collectAuditBlobIds(blob);
      userIds.forEach((id) => actorIds.add(id));
      vanIds.forEach((id) => blobVanIds.add(id));
      customerIds.forEach((id) => blobCustomerIds.add(id));
      productIds.forEach((id) => blobProductIds.add(id));
    };
    for (const r of auditRows) {
      const c = (r.changes ?? null) as { before?: unknown; after?: unknown } | null;
      harvestBlob(c?.before);
      harvestBlob(c?.after);
    }
    for (const r of crewCashRows) {
      harvestBlob(r.beforeJson);
      harvestBlob(r.afterJson);
    }
    for (const r of discrepancyRows) harvestBlob(r.payload);
    for (const r of damageRows) harvestBlob(r.payload);

    const [users, blobVans, blobCustomers, blobProducts] = await Promise.all([
      actorIds.size
        ? this.prisma.user.findMany({ where: { id: { in: [...actorIds] } }, select: { id: true, name: true, role: true } })
        : Promise.resolve([]),
      blobVanIds.size
        ? this.prisma.van.findMany({ where: { id: { in: [...blobVanIds] } }, select: { id: true, plateNumber: true } })
        : Promise.resolve([]),
      blobCustomerIds.size
        ? this.prisma.customer.findMany({ where: { id: { in: [...blobCustomerIds] } }, select: { id: true, name: true, customerCode: true } })
        : Promise.resolve([]),
      blobProductIds.size
        ? this.prisma.product.findMany({ where: { id: { in: [...blobProductIds] } }, select: { id: true, name: true } })
        : Promise.resolve([]),
    ]);
    const userById = new Map(users.map((u) => [u.id, u]));

    const nameMaps: AuditBlobNameMaps = {
      user: new Map(users.map((u) => [u.id, u.name])),
      van: new Map(blobVans.map((v) => [v.id, v.plateNumber])),
      customer: new Map(
        blobCustomers.map((c) => [c.id, c.customerCode ? `${c.name} (${c.customerCode})` : c.name]),
      ),
      product: new Map(blobProducts.map((p) => [p.id, p.name])),
    };
    const humanize = (blob: Record<string, unknown> | null | undefined) =>
      humanizeAuditBlob((blob ?? null) as Record<string, unknown> | null, nameMaps);

    // Direct-close / crew-confirm AuditLog rows carry no userId — recover the
    // actor from the sheet's own *ById columns by action type.
    const sheetActionActorId: Record<string, string | null> = {
      CLOSE: null, // no closedById column exists
      REQUEST_CLOSE: sheet.closureRequestedById ?? null,
      APPROVE_CLOSE: sheet.closureApprovedById ?? null,
      REJECT_CLOSE: sheet.closureRejectedById ?? null,
      CONFIRM_CREW: sheet.crewConfirmedById ?? null,
    };

    const entries: SheetAuditLogEntry[] = [];

    for (const r of auditRows) {
      const meta = auditActionMeta('AUDIT_LOG', r.action);
      const changes = (r.changes ?? null) as { before?: Record<string, unknown>; after?: Record<string, unknown> } | null;
      let entityId: string | null = r.entityId ?? null;
      let entityLabel: string | null = null;
      if (r.entity === 'DailySheetItem' && entityId) entityLabel = itemLabelById.get(entityId) ?? null;
      else if (r.entity === 'DailySheetLoad' && entityId) entityLabel = tripLabelById.get(entityId) ?? null;
      else if (r.entity === 'Expense' && entityId) entityLabel = expenseLabelById.get(entityId) ?? null;
      else if (r.entity === 'ConversationMessage' && entityId) {
        const linkedItemId = messageItemById.get(entityId);
        entityLabel = linkedItemId ? itemLabelById.get(linkedItemId) ?? null : null;
        entityId = linkedItemId ?? entityId;
      }
      const fallbackActorId = sheetActionActorId[r.action] ?? null;
      const resolvedActorId = r.userId ?? fallbackActorId;
      const resolvedUser = resolvedActorId ? userById.get(resolvedActorId) : undefined;
      entries.push({
        id: r.id,
        at: r.createdAt.toISOString(),
        source: 'AUDIT_LOG',
        action: r.action,
        actionLabel: meta.label,
        category: meta.category,
        entity: meta.entity,
        entityId,
        entityLabel,
        actorId: resolvedActorId ?? null,
        actorName: resolvedUser?.name ?? r.userName ?? null,
        actorRole: resolvedUser?.role ?? null,
        before: humanize(changes?.before),
        after: humanize(changes?.after),
        reason: extractReason(changes),
      });
    }

    for (const r of crewCashRows) {
      const meta = auditActionMeta('CREW_CASH', r.action);
      entries.push({
        id: r.id,
        at: r.createdAt.toISOString(),
        source: 'CREW_CASH',
        action: r.action,
        actionLabel: meta.label,
        category: meta.category,
        entity: meta.entity,
        entityId: r.crewCashDistributionId ?? null,
        entityLabel: null,
        actorId: r.actorId,
        actorName: r.actor?.name ?? null,
        actorRole: r.actorRole ?? null,
        before: humanize(r.beforeJson as Record<string, unknown> | null),
        after: humanize(r.afterJson as Record<string, unknown> | null),
        reason: r.reason ?? extractReason(r.afterJson) ?? null,
      });
    }

    for (const r of discrepancyRows) {
      const meta = auditActionMeta('DISCREPANCY_CASE', r.action);
      const u = userById.get(r.actorId);
      entries.push({
        id: r.id,
        at: r.createdAt.toISOString(),
        source: 'DISCREPANCY_CASE',
        action: r.action,
        actionLabel: meta.label,
        category: meta.category,
        entity: meta.entity,
        entityId: r.discrepancyCaseId,
        entityLabel: null,
        actorId: r.actorId,
        actorName: u?.name ?? null,
        actorRole: r.actorRole ?? u?.role ?? null,
        before: null,
        after: humanize(r.payload as Record<string, unknown> | null),
        reason: extractReason(r.payload),
      });
    }

    for (const r of damageRows) {
      const meta = auditActionMeta('DAMAGE_CASE', r.action);
      const u = userById.get(r.actorId);
      entries.push({
        id: r.id,
        at: r.createdAt.toISOString(),
        source: 'DAMAGE_CASE',
        action: r.action,
        actionLabel: meta.label,
        category: meta.category,
        entity: meta.entity,
        entityId: r.damageCaseId,
        entityLabel: null,
        actorId: r.actorId,
        actorName: u?.name ?? null,
        actorRole: r.actorRole ?? u?.role ?? null,
        before: null,
        after: humanize(r.payload as Record<string, unknown> | null),
        reason: extractReason(r.payload),
      });
    }

    for (const r of moveRows) {
      const movedOut = r.fromSheetId === sheetId;
      const meta = auditActionMeta('MOVE_LOG', movedOut ? 'DELIVERY_MOVED_OUT' : 'DELIVERY_MOVED_IN');
      const cust = r.customer ? `${r.customer.name}${r.customer.customerCode ? ` (${r.customer.customerCode})` : ''}` : null;
      entries.push({
        id: r.id,
        at: r.movedAt.toISOString(),
        source: 'MOVE_LOG',
        action: movedOut ? 'DELIVERY_MOVED_OUT' : 'DELIVERY_MOVED_IN',
        actionLabel: meta.label,
        category: meta.category,
        entity: meta.entity,
        entityId: r.itemId,
        entityLabel: cust,
        actorId: r.movedById,
        actorName: r.movedBy?.name ?? null,
        actorRole: r.movedBy?.role ?? null,
        before: { sheetId: r.fromSheetId },
        after: { sheetId: r.toSheetId },
        reason: null,
      });
    }

    // ── synthesized vehicle-check entries (no audit table for these) ──
    for (const c of sheet.vehicleDailyChecks) {
      const label = c.checkType === 'START' ? 'Start-of-day check' : 'End-of-day check';
      entries.push({
        id: `vdc-rec-${c.id}`,
        at: c.recordedAt.toISOString(),
        source: 'VEHICLE_CHECK',
        action: 'VEHICLE_CHECK_RECORDED',
        actionLabel: `${auditActionMeta('VEHICLE_CHECK', 'VEHICLE_CHECK_RECORDED').label} — ${label}`,
        category: 'CREATE',
        entity: 'Vehicle Check',
        entityId: c.id,
        entityLabel: label,
        actorId: c.recordedById,
        actorName: userById.get(c.recordedById)?.name ?? null,
        actorRole: userById.get(c.recordedById)?.role ?? null,
        before: null,
        after: { checkType: c.checkType, odometerReading: c.odometerReading },
        reason: null,
      });
      if (c.odometerEditedAt) {
        entries.push({
          id: `vdc-odo-${c.id}`,
          at: c.odometerEditedAt.toISOString(),
          source: 'VEHICLE_CHECK',
          action: 'VEHICLE_ODOMETER_CORRECTED',
          actionLabel: auditActionMeta('VEHICLE_CHECK', 'VEHICLE_ODOMETER_CORRECTED').label,
          category: 'CORRECTION',
          entity: 'Vehicle Check',
          entityId: c.id,
          entityLabel: label,
          actorId: c.odometerEditedById ?? null,
          actorName: c.odometerEditedById ? userById.get(c.odometerEditedById)?.name ?? null : null,
          actorRole: c.odometerEditedById ? userById.get(c.odometerEditedById)?.role ?? null : null,
          before: { odometerReading: c.originalOdometerReading },
          after: { odometerReading: c.odometerReading },
          reason: c.odometerEditReason ?? null,
        });
      }
      if (c.criticalOverrideAt) {
        entries.push({
          id: `vdc-crit-${c.id}`,
          at: c.criticalOverrideAt.toISOString(),
          source: 'VEHICLE_CHECK',
          action: 'VEHICLE_CRITICAL_OVERRIDE',
          actionLabel: auditActionMeta('VEHICLE_CHECK', 'VEHICLE_CRITICAL_OVERRIDE').label,
          category: 'OTHER',
          entity: 'Vehicle Check',
          entityId: c.id,
          entityLabel: label,
          actorId: c.criticalOverrideById ?? null,
          actorName: c.criticalOverrideById ? userById.get(c.criticalOverrideById)?.name ?? null : null,
          actorRole: c.criticalOverrideById ? userById.get(c.criticalOverrideById)?.role ?? null : null,
          before: null,
          after: null,
          reason: c.criticalOverrideNote ?? null,
        });
      }
    }

    return entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }

  async findAllPaginated(vendorId: string, query: DailySheetQueryDto) {
    const { page = 1, limit = 20, date, dateFrom, dateTo, routeId, driverId, vanId, isClosed, sortDir = 'desc', kind } = query;

    const where: any = { vendorId };

    // Walk-in / Self-Pickup Delivery — synthetic WALK_IN sheets are hidden from
    // the main list unless explicitly asked for (kind=WALK_IN) or opted-in to
    // both (kind=ALL).
    if (kind === 'WALK_IN') where.kind = DailySheetKind.WALK_IN;
    else if (kind !== 'ALL') where.kind = DailySheetKind.ROUTE;

    if (date) {
      const d = new Date(date);
      const next = new Date(d);
      next.setDate(d.getDate() + 1);
      where.date = { gte: d, lt: next };
    } else {
      if (dateFrom) where.date = { ...where.date, gte: new Date(dateFrom) };
      if (dateTo) {
        const endOfDay = new Date(dateTo);
        endOfDay.setHours(23, 59, 59, 999);
        where.date = { ...where.date, lte: endOfDay };
      }
    }

    if (routeId) where.routeId = routeId;
    // `driverId` means "sheets this person touched" — matches either the assigned
    // driver or a supporting-crew member (DRIVER/SALESMAN/LOADER are one
    // interchangeable field-staff pool, see crew-validation.ts's FIELD_STAFF_ROLES;
    // a SALESMAN who is the sheet's salesman but not its driverId must still see
    // their own sheets in "my sheets" views like use-daily-sheets.ts /
    // DriverHome's today's-sheet query, both of which send this same param).
    if (driverId) where.OR = [{ driverId }, { salesmanId: driverId }, { crew: { some: { userId: driverId } } }];
    if (vanId) where.vanId = vanId;
    if (isClosed !== undefined) where.isClosed = isClosed;

    const [sheets, total] = await Promise.all([
      this.prisma.dailySheet.findMany({
        where,
        include: {
          route: { select: { id: true, name: true } },
          van: { select: { id: true, plateNumber: true } },
          driver: { select: { id: true, name: true } },
          salesman: { select: { id: true, name: true } },
          crew: {
            include: { user: { select: { id: true, name: true, role: true } } },
          },
          items: {
            select: {
              status: true,
              deliveryType: true,
              deliveryIssue: { select: { id: true, status: true } },
              // post-close-modified detection + light cash recompute (below)
              cashCollected: true,
              voidedAt: true,
              isCorrection: true,
              correctionAddedAt: true,
            },
          },
          loads: { select: { endedAt: true, editCount: true } },
        },
        orderBy: { date: sortDir },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.dailySheet.count({ where }),
    ]);

    const data = sheets.map(({ items, loads, ...sheet }) => {
      const issueCount = items.filter((i) => i.deliveryIssue !== null).length;
      const onDemandCount = items.filter((i) => i.deliveryType === 'ON_DEMAND').length;
      const itemCounts = {
        pending: items.filter((i) => i.status === 'PENDING').length,
        completed: items.filter((i) => i.status === 'COMPLETED' || i.status === 'EMPTY_ONLY').length,
        issues: items.filter((i) => ['NOT_AVAILABLE', 'RESCHEDULED', 'CANCELLED'].includes(i.status)).length,
        voided: items.filter((i) => i.status === 'VOIDED').length,
      };
      const tripState = {
        tripCount: loads.length,
        hasActiveTrip: loads.some((l) => l.endedAt === null),
      };
      // Hybrid cash (docs/features/post-close-divergence-banner.md): on a closed
      // sheet edited after close the frozen `cashCollected` column is stale.
      // Flagged here cheaply; the actual recompute (needs a full reload —
      // expenses/crew-cash included) happens in one batched pass below, after
      // `data` is built, so it only touches the (rare) modified rows on this page.
      const postCloseModified =
        sheet.isClosed &&
        isSheetModifiedAfterClose({
          items,
          loads,
          postCloseExpenseCorrectionCount: sheet.postCloseExpenseCorrectionCount,
          postCloseCrewCashCorrectionCount: sheet.postCloseCrewCashCorrectionCount,
        });
      return {
        ...sheet,
        cashCollected: sheet.cashCollected,
        postCloseModified,
        // Voided items are struck from the operational record — they don't count
        // as "stops" on the sheet.
        _count: { items: items.filter((i) => i.status !== 'VOIDED').length },
        itemCounts,
        tripState,
        issueCount,
        onDemandCount,
      };
    });

    // Modified-after-close sheets: recompute the NET amount owed to office
    // (`resolveSheetCash(...).cashExpected`) rather than a gross re-sum of
    // item.cashCollected. The frozen `cashCollected` column this list shows
    // pre-edit is already NET — closeSheet sets it to the driver's declared
    // handed-in figure, after expenses/crew cash. A gross re-sum here would
    // silently switch the list to a different, larger figure (Σ collected
    // from customers, before expenses) the moment a sheet is edited post-close,
    // even though nothing about "what the driver owes the office" changed
    // except the correction itself.
    const modifiedIds = data.filter((s) => s.postCloseModified).map((s) => s.id);
    if (modifiedIds.length > 0) {
      const fullSheets = await this.prisma.dailySheet.findMany({
        where: { id: { in: modifiedIds }, vendorId },
        include: SHEET_CASH_RELOAD_INCLUDE as any,
      });
      const netById = new Map(fullSheets.map((fs) => [fs.id, resolveSheetCash(fs).cashExpected]));
      for (const row of data) {
        const net = netById.get(row.id);
        if (net !== undefined) row.cashCollected = net;
      }
    }

    return paginate(data, total, page, limit);
  }

  // ── CSV Export ────────────────────────────────────────────────────────

  // Resolves the van list for export: explicit vanIds (validated to belong
  // to the vendor) or, if omitted, every active van for the vendor.
  private async resolveExportVans(vendorId: string, vanIds?: string[]) {
    if (vanIds && vanIds.length > 0) {
      const vans = await this.prisma.van.findMany({
        where: { id: { in: vanIds }, vendorId },
        select: { id: true, plateNumber: true },
      });
      if (vans.length !== vanIds.length) {
        throw new BadRequestException('One or more selected vans were not found');
      }
      return vans;
    }
    return this.prisma.van.findMany({
      where: { vendorId, isActive: true },
      select: { id: true, plateNumber: true },
    });
  }

  async getExportPreview(
    vendorId: string,
    dto: { date: string; vanIds?: string[]; exportType?: 'both' | 'deliveries' | 'payments' },
  ) {
    const exportType = dto.exportType ?? 'both';
    const vans = await this.resolveExportVans(vendorId, dto.vanIds);

    const d = new Date(dto.date);
    const next = new Date(d);
    next.setDate(d.getDate() + 1);

    // "Payments Only" downloads no delivery rows at all (see
    // generateExportCsv) — skip the per-van sheet query entirely rather
    // than compute delivery stats nobody is about to export.
    const perVan = exportType === 'payments'
      ? vans.map((van) => ({
          vanId: van.id, plateNumber: van.plateNumber,
          completed: 0, pending: 0, cancelled: 0,
          filledDropped: 0, emptyReceived: 0, cashCollected: 0,
        }))
      : await Promise.all(
      vans.map(async (van) => {
        const sheet = await this.prisma.dailySheet.findFirst({
          where: { vendorId, vanId: van.id, date: { gte: d, lt: next } },
          select: { items: { select: { status: true, filledDropped: true, emptyReceived: true, cashCollected: true } } },
        });

        const items = sheet?.items ?? [];
        const completedItems = items.filter(
          (i) => i.status === DeliveryStatus.COMPLETED || i.status === DeliveryStatus.EMPTY_ONLY,
        );
        const completed = completedItems.length;
        const pending = items.filter((i) => i.status === DeliveryStatus.PENDING).length;
        const cancelledStatuses: string[] = ['CANCELLED', 'NOT_AVAILABLE', 'RESCHEDULED'];
        const cancelled = items.filter((i) => cancelledStatuses.includes(i.status)).length;

        // Bottles/cash — same completed+empty_only scope as generateExportCsv,
        // so this preview's numbers match what actually lands in the CSV.
        const filledDropped = completedItems.reduce((s, i) => s + i.filledDropped, 0);
        const emptyReceived = completedItems.reduce((s, i) => s + i.emptyReceived, 0);
        const cashCollected = completedItems.reduce((s, i) => s + i.cashCollected, 0);

        return { vanId: van.id, plateNumber: van.plateNumber, completed, pending, cancelled, filledDropped, emptyReceived, cashCollected };
      }),
    );

    const totals = perVan.reduce(
      (acc, v) => ({
        completed: acc.completed + v.completed,
        pending: acc.pending + v.pending,
        cancelled: acc.cancelled + v.cancelled,
        filledDropped: acc.filledDropped + v.filledDropped,
        emptyReceived: acc.emptyReceived + v.emptyReceived,
        cashCollected: acc.cashCollected + v.cashCollected,
      }),
      { completed: 0, pending: 0, cancelled: 0, filledDropped: 0, emptyReceived: 0, cashCollected: 0 },
    );

    // Standalone payments (office/walk-in, Record Payment — not tied to any
    // delivery) — same exclusion of delivery-linked PAYMENT rows as
    // generateExportCsv, and NEVER van-scoped (a payment has no van of its
    // own — see generateExportCsv), so this is one vendor+date-wide sum,
    // not part of the per-van breakdown above. "Deliveries Only" downloads
    // no payment rows at all — skip the query.
    let standalonePayments = 0;
    if (exportType !== 'deliveries') {
      const standaloneAgg = await this.prisma.transaction.aggregate({
        where: {
          vendorId,
          type: TransactionType.PAYMENT,
          dailySheetItemId: null,
          createdAt: { gte: d, lt: next },
        },
        _sum: { amount: true },
      });
      standalonePayments = Math.abs(standaloneAgg._sum.amount ?? 0);
    }

    return { perVan, totals: { ...totals, standalonePayments } };
  }

  // Escapes a CSV field: wraps in double-quotes (doubling internal quotes)
  // whenever the value contains a comma or a quote.
  private csvEscape(value: unknown): string {
    const s = value == null ? '' : String(value);
    return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  }

  async generateExportCsv(
    vendorId: string,
    dto: { date: string; vanIds?: string[]; exportType?: 'both' | 'deliveries' | 'payments' },
  ): Promise<string> {
    const exportType = dto.exportType ?? 'both';
    const vans = await this.resolveExportVans(vendorId, dto.vanIds);
    const vanIds = vans.map((v) => v.id);

    const header = 'Code,Customer Name,Type,Bot Balance,Outstanding Amount,Drop,Empty,Filled Received,Amount Received,TranType';
    if (vanIds.length === 0) {
      return header;
    }

    const d = new Date(dto.date);
    const next = new Date(d);
    next.setDate(d.getDate() + 1);

    // ── Delivery rows — unchanged source of truth (DailySheetItem carries
    // sequence, snapshots, route ordering that Transaction does not).
    // Skipped entirely for a "Payments Only" export — no query, no rows. ──
    const items = exportType === 'payments'
      ? []
      : await this.prisma.dailySheetItem.findMany({
          where: {
            status: { in: [DeliveryStatus.COMPLETED, DeliveryStatus.EMPTY_ONLY] },
            dailySheet: { vendorId, vanId: { in: vanIds }, date: { gte: d, lt: next } },
          },
          include: {
            customer: { select: { customerCode: true, name: true } },
          },
          orderBy: { sequence: 'asc' },
        });

    type ExportRow = {
      code: string;
      name: string;
      type: string;
      botBalance: unknown;
      outstanding: unknown;
      drop: number;
      empty: number;
      filledReceived: number;
      cash: number;
      // Last column — 'Payment' only for a standalone (Record Payment) row;
      // blank for every delivery row, including one whose cash includes a
      // merged same-day standalone payment (Type stays blank there too —
      // only TranType marks a row as a payment).
      tranType: string;
    };

    const rows: ExportRow[] = items.map((item) => ({
      code: item.customer.customerCode,
      name: item.customer.name,
      type: '',
      botBalance: item.bottleBalanceAfter,
      outstanding: item.financialBalanceAfter,
      drop: item.filledDropped,
      empty: item.emptyReceived,
      filledReceived: item.filledReceived,
      cash: item.cashCollected,
      tranType: '',
    }));

    // customerId -> row. A customer has at most one DailySheetItem per
    // sheet, so this is a safe 1:1 lookup for the merge step below.
    const rowByCustomerId = new Map<string, ExportRow>();
    items.forEach((item, i) => rowByCustomerId.set(item.customerId, rows[i]));

    // ── Standalone payments — office/walk-in payments not tied to a
    // delivery (Transaction.dailySheetItemId is null). Delivery-linked
    // PAYMENT transactions are excluded: those are already the source of
    // item.cashCollected above and would double-count if included here.
    // Skipped entirely for a "Deliveries Only" export — no query.
    const paymentAgg = exportType === 'deliveries'
      ? []
      : await this.prisma.transaction.groupBy({
          by: ['customerId'],
          where: {
            vendorId,
            type: TransactionType.PAYMENT,
            dailySheetItemId: null,
            customerId: { not: null },
            createdAt: { gte: d, lt: next },
          },
          _sum: { amount: true },
        });

    if (paymentAgg.length > 0) {
      const standaloneAmounts = new Map<string, number>();

      for (const p of paymentAgg) {
        const customerId = p.customerId as string;
        // Stored negative (a payment reduces financialBalance) — CSV shows
        // the positive cash collected, same sign convention as
        // item.cashCollected above.
        const amount = Math.abs(p._sum.amount ?? 0);
        if (amount === 0) continue;

        const existingRow = rowByCustomerId.get(customerId);
        if (existingRow) {
          // Delivery + payment same day: merge onto the existing row —
          // never a second row for a customer already present.
          existingRow.cash += amount;
        } else {
          standaloneAmounts.set(customerId, amount);
        }
      }

      // A standalone payment (office cash, online transfer) has no van of
      // its own — it just adjusts the customer's balance, independent of
      // any delivery route. So it's never filtered by the export's van
      // selection: it shows up whether the export is "All Vans" or a
      // specific van. Only deliveries (the `items` query above) are
      // van-scoped.
      const standaloneCustomerIds = [...standaloneAmounts.keys()];

      if (standaloneCustomerIds.length > 0) {
        const customers = await this.prisma.customer.findMany({
          where: { id: { in: standaloneCustomerIds }, vendorId },
          select: { id: true, customerCode: true, name: true },
        });

        for (const customer of customers) {
          rows.push({
            code: customer.customerCode,
            name: customer.name,
            type: '',
            // No DailySheetItem snapshot exists for a payment-only row.
            // Showing today's live customer/wallet balance here would
            // silently misrepresent the state as of `dto.date` for any
            // date that isn't today, so these are left blank rather than
            // guessed.
            botBalance: '',
            outstanding: '',
            drop: 0,
            empty: 0,
            filledReceived: 0,
            cash: standaloneAmounts.get(customer.id) ?? 0,
            tranType: 'Payment',
          });
        }
      }
    }

    const csvRows = rows.map((row) =>
      [
        row.code,
        row.name,
        row.type,
        row.botBalance,
        row.outstanding,
        row.drop,
        row.empty,
        row.filledReceived,
        row.cash,
        row.tranType,
      ]
        .map((v) => this.csvEscape(v))
        .join(','),
    );

    return [header, ...csvRows].join('\n');
  }

  // Shared with movedOutLogs.item below — the "Moved Out" tab renders moved
  // items through the exact same DeliveryItemsList card as every other tab,
  // so it needs the exact same customer/product shape `items` already gets.
  /** Consumption ratio sample: how many of the customer's most recent
   *  *visits* (COMPLETED / EMPTY_ONLY / NOT_AVAILABLE — any stop the driver
   *  actioned, not just the ones that dropped a filled bottle) to average
   *  filledDropped over. A weekly customer's last 5 visits span ~35 days, so
   *  a stretch where only 2 of those visits actually dropped bottles still
   *  divides the total by 5 — the empty-only / customer-not-home visits drag
   *  the ratio down, which is the point (their bottles sat idle those weeks). */
  private static readonly CONSUMPTION_SAMPLE_SIZE = 5;
  /** Statuses that count as a "visit" for the consumption-ratio denominator. */
  private static readonly CONSUMPTION_VISIT_STATUSES = [
    'COMPLETED',
    'EMPTY_ONLY',
    'NOT_AVAILABLE',
  ] as const;
  /** Hard date floor for the consumption-ratio lookup so a customer with years
   *  of history doesn't drag their whole ledger back; 180 days comfortably
   *  covers 5 weekly visits even with a month of skipped weeks. */
  private static readonly CONSUMPTION_LOOKBACK_DAYS = 180;

  private static readonly ITEM_CUSTOMER_SELECT = {
    id: true, name: true, customerCode: true,
    address: true, floor: true, nearbyLandmark: true,
    deliveryInstructions: true, latitude: true, longitude: true,
    phoneNumber: true, paymentType: true, isBillingExempt: true, deductsIncomeTax: true, financialBalance: true,
    wallets: {
      select: { productId: true, balance: true, product: { select: { name: true } } },
    },
    customPrices: {
      select: { productId: true, customPrice: true },
    },
    // Customer Flags (owner-requested 2026-09-29): so delivery item rows show
    // the same highlight badge as the customer list / Communication Center.
    flags: {
      where: { status: 'OPEN' as const },
      select: { id: true, message: true, category: { select: { id: true, name: true, color: true } } },
      orderBy: { createdAt: 'asc' as const },
    },
  } as const;

  async findOne(vendorId: string, id: string) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id, vendorId },
      include: {
        vendor: { select: { name: true, address: true, logoUrl: true, raastId: true } },
        route: true,
        van: true,
        driver: true,
        salesman: { select: { id: true, name: true } },
        crew: {
          include: { user: { select: { id: true, name: true, role: true } } },
          orderBy: { createdAt: 'asc' },
        },
        crewConfirmedBy: { select: { id: true, name: true } },
        // Soft Close (Amendment R9) — who requested/approved/rejected, for
        // the pending-approval banner + reviewer's audit trail on-screen.
        closureRequestedBy: { select: { id: true, name: true } },
        closureApprovedBy: { select: { id: true, name: true } },
        closureRejectedBy: { select: { id: true, name: true } },
        items: {
          include: {
            customer: { select: DailySheetService.ITEM_CUSTOMER_SELECT },
            product: true,
            // Void Delivery — who struck this stop (voidedAt/voidReason/voidNote
            // are plain scalars, already returned by this `include`). Lets the
            // sheet-detail row show a "Voided by X" badge without an audit-log
            // round-trip, mirroring crewConfirmedBy/closureRequestedBy above.
            voidedBy: { select: { id: true, name: true } },
            // Bottle Problem reports (damage/lost) filed against this delivery —
            // surfaced read-only on the sheet-detail card regardless of open/
            // closed state, so a closed sheet still shows what was reported.
            // Full case workflow (review/charge/waive) stays on the dedicated
            // Damage Reports page; this is just the summary.
            damageCases: {
              select: {
                id: true,
                caseType: true,
                status: true,
                bottleCount: true,
                description: true,
                lossReason: true,
                createdAt: true,
              },
              orderBy: { createdAt: 'desc' },
            },
          },
          // Reflects the ACTUAL order deliveries were recorded in, not the
          // static planned route sequence — mirrors the frontend's
          // sortBySequence() default so the on-screen list and the printed
          // PDF (which renders this array as-is, with no client re-sort)
          // always agree. recordedAt is set on the first transition off PENDING
          // for EVERY terminal status (a failed visit has no deliveredAt but
          // still happened at a point on the route), so ordering on it keeps
          // failed stops interleaved chronologically instead of sinking to the
          // bottom with the never-visited PENDING rows, which have no recordedAt
          // and fall back to the planned sequence.
          orderBy: [
            { recordedAt: { sort: 'asc', nulls: 'last' } },
            { deliveredAt: { sort: 'asc', nulls: 'last' } },
            { sequence: 'asc' },
          ],
        },
        loads: {
          include: {
            product: { select: { id: true, name: true } },
          },
          orderBy: { tripNumber: 'asc' },
        },
        expenses: {
          include: {
            van: { select: { id: true, plateNumber: true } },
            createdBy: { select: { id: true, name: true } },
            // EXTRA_LABOUR rows: who was paid (shown on the row; pre-fills the
            // closed-sheet correction dialog's labourer picker).
            extraLabour: { select: { id: true, name: true } },
            // Lets the Trip Expenses list route Edit to the FuelLog's own
            // form (odometer field lives there, not on Expense) instead of
            // the generic Expense-correction dialog — see
            // fuel-log.service.ts's "no audit ceremony" edit path.
            fuelLog: {
              select: {
                id: true,
                litersFilled: true,
                odometerAtFill: true,
                fuelStation: true,
                vehicle: { select: { id: true, plateNumber: true } },
              },
            },
            // Vehicle Maintenance spawned from this sheet — its edit/delete live in the
            // sheet's Vehicle Maintenance section (keeps record + expense in sync).
            vehicleServiceRecord: { select: { id: true } },
          },
          orderBy: { date: 'desc' },
        },
        // Included so the sheet detail page and the printed PDF can both show
        // the same "Cash Out" picture Expenses already gives — otherwise cash
        // physically handed to crew (which DOES reduce the driver's cash
        // hand-in, see buildReconciliation) would be invisible on the sheet.
        crewCashDistributions: {
          include: {
            employee: { select: { id: true, name: true } },
            distributedBy: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
        // Daily Sheet Advances — ACTIVE rows with the payroll twin's status (drives the
        // "Pending approval" badge). Deducted from cash-to-hand-in like crewCashDistributions.
        sheetAdvances: {
          where: { status: 'ACTIVE' },
          include: {
            employee: { select: { id: true, name: true } },
            createdBy: { select: { id: true, name: true } },
            staffLedgerEntry: { select: { id: true, status: true, payrollEntryId: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
        // Lightweight — lets sheet-detail show an "N Discrepancy Cases Open"
        // banner post-close without a second round-trip to
        // /sheet-discrepancy-cases. Full case detail is fetched on demand
        // from that endpoint when the reviewer clicks through.
        discrepancyCases: {
          select: { id: true, type: true, status: true },
        },
        // Customer Move/Transfer footprint — this sheet as the source ("N
        // moved out of me" banner) and as the destination ("moved in" badge
        // on the item row). van/date come through toSheet/fromSheet rather
        // than being re-fetched, since DailySheet already carries both.
        movedOutLogs: {
          include: {
            customer: { select: { id: true, name: true, customerCode: true } },
            toSheet: { select: { id: true, date: true, van: { select: { id: true, plateNumber: true } } } },
            movedBy: { select: { id: true, name: true } },
            // Full item shape (same as `items` above) — the "Moved Out" tab
            // renders these through the exact same delivery card component
            // as every other tab, not a stripped-down summary.
            item: {
              include: {
                customer: { select: DailySheetService.ITEM_CUSTOMER_SELECT },
                product: true,
              },
            },
          },
          orderBy: { movedAt: 'desc' },
        },
        movedInLogs: {
          include: {
            customer: { select: { id: true, name: true, customerCode: true } },
            fromSheet: { select: { id: true, date: true, van: { select: { id: true, plateNumber: true } } } },
            movedBy: { select: { id: true, name: true } },
          },
          orderBy: { movedAt: 'desc' },
        },
      },
    });
    if (!sheet) {
      throw new NotFoundException('Daily sheet not found');
    }

    // Customer Move/Transfer footprint: movedOutLogs carries `toSheet`,
    // movedInLogs carries `fromSheet` — collapse both onto a single
    // `otherSheet` key (same in-place-mutation idiom as messageCount below)
    // so the frontend never has to branch on which array a row came from.
    (sheet as any).movedOutLogs = (sheet.movedOutLogs as any[]).map((log) => {
      const { toSheet, ...rest } = log;
      return { ...rest, otherSheet: toSheet };
    });
    (sheet as any).movedInLogs = (sheet.movedInLogs as any[]).map((log) => {
      const { fromSheet, ...rest } = log;
      return { ...rest, otherSheet: fromSheet };
    });

    // Communication Center summary (Phase 7): collapse the _count sub-object
    // into two flat numbers and drop the raw shape from the response — same
    // in-place-mutation idiom as lastFilledDropped/consumptionRate30d below.
    // Per-item message count (Conversation is per-customer now — its own
    // messageCount rollup covers the whole running thread, not just this
    // delivery — so this counts ConversationMessage rows tagged to this
    // specific item directly, same relation the requiresAck count above uses).
    const itemMessageCounts = await this.prisma.conversationMessage.groupBy({
      by: ['dailySheetItemId'],
      where: { dailySheetItemId: { in: sheet.items.map((i) => i.id) }, deletedAt: null },
      _count: { id: true },
    });
    const messageCountByItemId = new Map(itemMessageCounts.map((c) => [c.dailySheetItemId, c._count.id]));

    // pendingAckCount, by contrast, MUST follow the customer (matches the
    // submitDelivery gate above it in this file) — an instruction posted
    // against a past item still has to block every future item for the same
    // customer until acknowledged, not just the one it happened to be sent
    // on. Conversation is unique per (vendorId, customerId), so one row per
    // customer here gives the same "pending anywhere in this thread" count
    // the gate uses.
    const customerIds = Array.from(new Set(sheet.items.map((i) => i.customerId)));
    const pendingAckConversations = customerIds.length
      ? await this.prisma.conversation.findMany({
          where: { customerId: { in: customerIds } },
          select: {
            customerId: true,
            _count: {
              select: { messages: { where: { requiresAck: true, acknowledgedAt: null, deletedAt: null } } },
            },
          },
        })
      : [];
    const pendingAckByCustomerId = new Map(
      pendingAckConversations.map((c) => [c.customerId, c._count.messages]),
    );

    // WhatsApp delivery-receipt outcome per item: whatsappSentAt already covers success;
    // this fills in the FAILED/SKIPPED case (Meta rejection or a disabled notification
    // setting) which otherwise leaves the item with no visible signal at all.
    const itemIds = sheet.items.map((i) => i.id);
    const whatsappIssues = itemIds.length
      ? await this.prisma.notificationLog.findMany({
          where: { entityType: 'DELIVERY_ITEM', entityId: { in: itemIds }, channel: 'WHATSAPP', status: { in: ['FAILED', 'SKIPPED'] } },
          orderBy: { createdAt: 'desc' },
          select: { entityId: true, status: true, lastError: true },
        })
      : [];
    const whatsappIssueByItemId = new Map<string, { status: string; error: string | null }>();
    for (const log of whatsappIssues) {
      if (log.entityId && !whatsappIssueByItemId.has(log.entityId)) {
        whatsappIssueByItemId.set(log.entityId, { status: log.status, error: log.lastError });
      }
    }

    for (const it of sheet.items as any[]) {
      it.messageCount = messageCountByItemId.get(it.id) ?? 0;
      it.pendingAckCount = pendingAckByCustomerId.get(it.customerId) ?? 0;

      if (it.whatsappSentAt) {
        it.whatsappStatus = 'SENT';
        it.whatsappError = null;
      } else {
        const issue = whatsappIssueByItemId.get(it.id);
        it.whatsappStatus = issue?.status ?? null;
        it.whatsappError = issue?.error ?? null;
      }
    }

    // Batch-fetch last completed filledDropped for each customer+product pair
    const itemPairs = sheet.items.map((i) => ({
      customerId: i.customerId,
      productId: i.productId,
    }));

    if (itemPairs.length > 0) {
      const lastDeliveries = await this.prisma.dailySheetItem.findMany({
        where: {
          status: { in: ['COMPLETED', 'EMPTY_ONLY'] },
          dailySheetId: { not: sheet.id },
          dailySheet: { vendorId },
          OR: itemPairs.map((p) => ({
            customerId: p.customerId,
            productId: p.productId,
          })),
        },
        orderBy: { updatedAt: 'desc' },
        distinct: ['customerId', 'productId'],
        select: { customerId: true, productId: true, filledDropped: true },
      });

      // Mutate items in-place to add lastFilledDropped (avoids TS return-type widening)
      for (const it of sheet.items as any[]) {
        const last = lastDeliveries.find(
          (ld) => ld.customerId === it.customerId && ld.productId === it.productId,
        );
        it.lastFilledDropped = last?.filledDropped ?? null;
      }

      // Last date bottles were actually delivered to this customer+product — the
      // sheet-header row shows it next to Outstanding / bottle balance so the
      // driver sees recency at a glance. Separate from lastFilledDropped above:
      // that one intentionally includes zero-drop / EMPTY_ONLY stops for the
      // collection-policy math, whereas here we want the last stop that dropped
      // at least one filled bottle. Ordered by deliveredAt (the actual recorded
      // time), current sheet excluded so "last" always means a prior visit.
      const lastFilledDeliveries = await this.prisma.dailySheetItem.findMany({
        where: {
          status: { in: ['COMPLETED', 'EMPTY_ONLY'] },
          filledDropped: { gt: 0 },
          deliveredAt: { not: null },
          dailySheetId: { not: sheet.id },
          dailySheet: { vendorId },
          OR: itemPairs.map((p) => ({
            customerId: p.customerId,
            productId: p.productId,
          })),
        },
        orderBy: { deliveredAt: 'desc' },
        distinct: ['customerId', 'productId'],
        select: { customerId: true, productId: true, deliveredAt: true },
      });
      for (const it of sheet.items as any[]) {
        const last = lastFilledDeliveries.find(
          (ld) => ld.customerId === it.customerId && ld.productId === it.productId,
        );
        it.lastFilledDeliveryAt = last?.deliveredAt ?? null;
      }

      // Consumption ratio — how much of the bottle stock the customer is
      // holding actually gets cycled per visit:
      //     avg bottles dropped per visit ÷ current bottle-wallet balance × 100
      // wallet 10, avg drop 5 → 50% (half their bottles just sit there, locked
      // at the customer). 100% = every bottle they hold turns over each visit
      // (healthy); a low number means bottles are piling up there.
      //
      // The average is taken over the customer's last N *visits* — every stop
      // the driver actioned (COMPLETED / EMPTY_ONLY / NOT_AVAILABLE), not only
      // the ones that dropped a filled bottle. So a weekly customer whose last
      // 5 visits span ~35 days but only twice actually dropped bottles (the
      // rest empty-only, or nobody home) still has the filled total divided by
      // 5 — those idle weeks pull the ratio down, which is exactly the signal.
      // A visit-count sample rather than a fixed calendar window keeps it
      // cadence-independent (weekly → ~35 days, twice-weekly → ~18) with the
      // same number of data points every time.
      const consumptionLookback = new Date(
        Date.now() - DailySheetService.CONSUMPTION_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
      );
      const consumptionRows = await this.prisma.dailySheetItem.findMany({
        where: {
          status: { in: [...DailySheetService.CONSUMPTION_VISIT_STATUSES] },
          dailySheet: { vendorId },
          AND: [
            { OR: itemPairs.map((p) => ({ customerId: p.customerId, productId: p.productId })) },
            // NOT_AVAILABLE rows never get a deliveredAt, so the recency floor
            // (and the sort key below) is COALESCE(deliveredAt, recordedAt) —
            // the same key the rest of the sheet timeline uses.
            {
              OR: [
                { deliveredAt: { gte: consumptionLookback } },
                { AND: [{ deliveredAt: null }, { recordedAt: { gte: consumptionLookback } }] },
              ],
            },
          ],
        },
        select: {
          customerId: true,
          productId: true,
          filledDropped: true,
          deliveredAt: true,
          recordedAt: true,
        },
      });
      // Prisma can't ORDER BY a COALESCE, so sort in JS: newest visit first per
      // customer+product, then average filledDropped over the most recent N.
      const visitTs = (r: { deliveredAt: Date | null; recordedAt: Date | null }) =>
        (r.deliveredAt ?? r.recordedAt)?.getTime() ?? 0;
      const consumptionByKey = new Map<string, typeof consumptionRows>();
      for (const d of consumptionRows) {
        const key = `${d.customerId}:${d.productId}`;
        const arr = consumptionByKey.get(key);
        if (arr) arr.push(d);
        else consumptionByKey.set(key, [d]);
      }
      const dropAgg = new Map<string, { total: number; count: number }>();
      for (const [key, rows] of consumptionByKey.entries()) {
        const recent = rows
          .sort((a, b) => visitTs(b) - visitTs(a))
          .slice(0, DailySheetService.CONSUMPTION_SAMPLE_SIZE);
        dropAgg.set(key, {
          total: recent.reduce((s, r) => s + r.filledDropped, 0),
          count: recent.length,
        });
      }
      for (const it of sheet.items as any[]) {
        if (!it.customer) continue;
        const agg = dropAgg.get(`${it.customerId}:${it.productId}`);
        const wallet =
          it.customer.wallets?.find((w: any) => w.productId === it.productId)?.balance ??
          it.customer.wallets?.[0]?.balance ??
          0;
        if (agg && agg.count > 0 && wallet > 0) {
          const avgDrop = agg.total / agg.count;
          // Capped at 100 — a customer turning stock over faster than they hold
          // it is still just "fully healthy", not >100%.
          it.customer.consumptionRate = Math.min(100, Math.round((avgDrop / wallet) * 100));
        } else {
          it.customer.consumptionRate = null;
        }
        it.customer.consumptionSampleSize = agg?.count ?? 0;
      }

      // Batch prev-month outstanding for MONTHLY customers (single groupBy query)
      const monthlyCustomerIds = [
        ...new Set(
          (sheet.items as any[])
            .filter((it) => it.customer?.paymentType === 'MONTHLY')
            .map((it) => it.customerId as string),
        ),
      ];
      if (monthlyCustomerIds.length > 0) {
        const sheetDate = new Date((sheet as any).date);
        const curMonthStart = new Date(sheetDate.getFullYear(), sheetDate.getMonth(), 1);
        const nextMonthStart = new Date(sheetDate.getFullYear(), sheetDate.getMonth() + 1, 1);
        // Net out payments already made this month against the prior-month balance —
        // same fix as getPreviousMonthOutstanding() below, applied here for the
        // sheet-header card: without this, a customer who clears last month's
        // balance mid-month keeps showing the stale (pre-payment) amount for the
        // rest of the month.
        const [curMonthTxns, curMonthPayments] = await Promise.all([
          this.prisma.transaction.groupBy({
            by: ['customerId'],
            where: {
              customerId: { in: monthlyCustomerIds },
              vendorId,
              createdAt: { gte: curMonthStart },
            },
            _sum: { amount: true },
          }),
          this.prisma.transaction.groupBy({
            by: ['customerId'],
            where: {
              customerId: { in: monthlyCustomerIds },
              vendorId,
              type: 'PAYMENT',
              createdAt: { gte: curMonthStart, lt: nextMonthStart },
            },
            _sum: { amount: true },
          }),
        ]);
        const txnMap = new Map(curMonthTxns.map((t) => [t.customerId, t._sum.amount ?? 0]));
        const paidMap = new Map(
          curMonthPayments.map((t) => [t.customerId, Math.abs(t._sum.amount ?? 0)]),
        );
        for (const it of sheet.items as any[]) {
          if (it.customer?.paymentType === 'MONTHLY') {
            const fromThisMonth = txnMap.get(it.customerId) ?? 0;
            const paidThisMonth = paidMap.get(it.customerId) ?? 0;
            const opening = (it.customer.financialBalance ?? 0) - fromThisMonth;
            it.customer.previousMonthOutstanding = Math.max(0, opening - paidThisMonth);
          }
        }
      }
    }

    // Attach the vendor's Collection Policy config once at the sheet level so
    // drivers can validate Cash Collected without an extra per-item request
    // (docs/features/monthly-customer-collection-policy.md §6.4). Cached read.
    (sheet as any).collectionPolicy = await this.collectionPolicy.getPolicy(vendorId);
    // Cash Collection Policy sibling attachment — needs no per-item batch work at
    // all: financialBalance and lastFilledDropped are already on every item
    // (docs/features/cash-customer-collection-policy.md §9.3). Cached read.
    (sheet as any).cashCollectionPolicy = await this.collectionPolicy.getCashPolicy(vendorId);

    // ── Post-close divergence banner (Option C) ────────────────────────────
    // On a CLOSED sheet, `cashExpected` / `cashCollected` and the
    // SheetDiscrepancyCase rows are frozen snapshots taken at close time. The
    // three sibling retroactive tools (Void Delivery, Edit Closed-Sheet
    // Delivery, Post-Close Trip Correction — plus Add Missed Delivery) all
    // deliberately leave that snapshot untouched (see docs/features/*), so
    // after any of them the live customer ledger and the on-sheet
    // reconciliation summary legitimately disagree. buildReconciliation is a
    // pure in-memory computation over the items/loads/expenses already loaded
    // above — re-running it on the CURRENT data and comparing to the value
    // persisted at close tells us whether a post-close change has moved the
    // numbers, without a single extra DB query. Purely informational; changes
    // no figure. Must never break findOne → any failure degrades to
    // { diverged: false }.
    if (sheet.isClosed && (sheet as any).cashExpected != null) {
      try {
        const liveRecon = this.buildReconciliation(sheet);
        // cashExpected is persisted at close as reconciliation.driver.netToHandIn
        // (see closeSheet / requestClose / approveClose).
        const cashExpectedNow = liveRecon.driver.netToHandIn;
        const cashExpectedAtClose = (sheet as any).cashExpected as number;
        const cashDelta = Math.round((cashExpectedNow - cashExpectedAtClose) * 100) / 100;

        const items = sheet.items as any[];
        const loads = (sheet.loads ?? []) as any[];
        const voidedCount = items.filter((i) => i.voidedAt != null).length;
        const correctionCount = items.filter(
          (i) => i.isCorrection && i.correctionAddedAt != null,
        ).length;
        // editCount > 0 can, in a rare case, count a pre-close in-window trip
        // edit that happened before this sheet was ever closed — accepted minor
        // over-flag (the banner is informational only).
        const tripCorrectCount = loads.filter((l) => (l.editCount ?? 0) > 0).length;
        // Post-Close Expense Correction — the marker column bumped by every
        // edit / void / add on a closed sheet's Expense rows.
        const expenseCorrectCount = (sheet as any).postCloseExpenseCorrectionCount ?? 0;
        // Post-Close Crew Cash / Advance change — same marker, bumped by /crew-cash/:id/correct, closed-sheet
        // crew-cash add/delete and every closed-sheet Daily Sheet advance add/edit/delete.
        const crewCashCorrectCount = (sheet as any).postCloseCrewCashCorrectionCount ?? 0;

        const reasons: string[] = [];
        if (voidedCount) {
          reasons.push(`${voidedCount} deliver${voidedCount > 1 ? 'ies' : 'y'} voided`);
        }
        if (correctionCount) {
          reasons.push(`${correctionCount} delivery correction${correctionCount > 1 ? 's' : ''}`);
        }
        if (tripCorrectCount) {
          reasons.push(
            `${tripCorrectCount} trip check-in correction${tripCorrectCount > 1 ? 's' : ''}`,
          );
        }
        if (expenseCorrectCount) {
          reasons.push(
            `${expenseCorrectCount} expense correction${expenseCorrectCount > 1 ? 's' : ''}`,
          );
        }
        if (crewCashCorrectCount) {
          reasons.push(
            `${crewCashCorrectCount} crew cash / advance change${crewCashCorrectCount > 1 ? 's' : ''}`,
          );
        }

        const diverged = Math.abs(cashDelta) >= 1 || reasons.length > 0;
        (sheet as any).postCloseDivergence = diverged
          ? { diverged: true, cashExpectedAtClose, cashExpectedNow, cashDelta, reasons }
          : { diverged: false };
      } catch (err) {
        this.logger.warn(
          `postCloseDivergence computation failed for sheet ${id}: ${(err as Error).message}`,
        );
        (sheet as any).postCloseDivergence = { diverged: false };
      }
    }

    return sheet;
  }

  /**
   * PDF-only enrichment: the full SheetDiscrepancyCase rows for this sheet
   * (type, reported gap, resolution). findOne()'s own `discrepancyCases`
   * selection is intentionally lightweight ({id,type,status} — see comment
   * there, full detail is meant to be fetched on demand from
   * /sheet-discrepancy-cases when a reviewer clicks through on-screen), so
   * the printed sheet needs its own richer read. Cases only ever exist on
   * closed sheets (SheetDiscrepancyCaseService.createCasesForSheet runs
   * inside closeSheet's transaction), so this is a cheap no-op query on any
   * still-open sheet.
   */
  // Fleet Operations data for the printed sheet PDF (odometer start/end +
  // fuel fills) — fetched on demand here rather than folded into findOne()'s
  // include, same "extra data attached by the controller before generate()"
  // convention as getDiscrepancyCaseDetails above (findOne() is the shared
  // sheet-detail read path; these relations are only ever needed for the PDF).
  async getVehicleLogForSheet(vendorId: string, sheetId: string) {
    const [vehicleDailyChecks, fuelLogs] = await Promise.all([
      this.prisma.vehicleDailyCheck.findMany({
        where: { vendorId, dailySheetId: sheetId },
        include: { vehicle: { select: { id: true, plateNumber: true } } },
        orderBy: { recordedAt: 'asc' },
      }),
      this.prisma.fuelLog.findMany({
        where: { vendorId, dailySheetId: sheetId },
        orderBy: { date: 'asc' },
      }),
    ]);
    return { vehicleDailyChecks, fuelLogs };
  }

  async getDiscrepancyCaseDetails(vendorId: string, sheetId: string) {
    return this.prisma.sheetDiscrepancyCase.findMany({
      where: { vendorId, dailySheetId: sheetId },
      include: {
        resolvedBy: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  async insertItemFromOrder(vendorId: string, sheetId: string, dto: InsertOrderItemDto) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      include: { _count: { select: { items: true } } },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (sheet.isClosed) throw new ConflictException('Cannot insert into a closed sheet');

    const order = await this.prisma.customerOrder.findUnique({ where: { id: dto.orderId } });
    if (!order || order.vendorId !== vendorId) throw new NotFoundException('Order not found');
    if (order.status !== 'APPROVED') {
      throw new BadRequestException('Only APPROVED orders can be inserted into a sheet');
    }

    // Idempotency: check if an item for this order already exists in this sheet
    const existing = await this.prisma.dailySheetItem.findFirst({
      where: { dailySheetId: sheetId, sourceOrderId: dto.orderId },
    });
    if (existing) return existing;

    const sequence =
      dto.sequenceMode === SequenceMode.CUSTOM && dto.sequence
        ? dto.sequence
        : sheet._count.items + 1;

    return this.prisma.$transaction(async (tx) => {
      // Trip feature: attribute the item to whichever trip is currently active
      // on this sheet (null if none — e.g. inserted before any trip started).
      const activeLoad = await tx.dailySheetLoad.findFirst({
        where: { dailySheetId: sheetId, endedAt: null },
      });

      const item = await tx.dailySheetItem.create({
        data: {
          dailySheetId: sheetId,
          customerId: order.customerId,
          productId: order.productId,
          sequence,
          deliveryType: 'ON_DEMAND',
          sourceOrderId: order.id,
          dailySheetLoadId: activeLoad?.id ?? null,
        },
      });

      await tx.customerOrder.update({
        where: { id: order.id },
        data: {
          dispatchStatus: 'INSERTED_IN_SHEET',
          dispatchedAt: new Date(),
        },
      });

      return item;
    });
  }

  async addAdhocItem(user: AuthUser, sheetId: string, dto: AddAdhocItemDto) {
    const vendorId = user.vendorId;

    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      include: { _count: { select: { items: true } } },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (sheet.isClosed) throw new ConflictException('Cannot add ad-hoc delivery to a closed sheet. Use correction entry for closed sheets.');

    const customer = await this.prisma.customer.findFirst({
      where: { id: dto.customerId, vendorId },
      include: { customPrices: { select: { productId: true, customPrice: true } } },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId, vendorId },
    });
    if (!product) throw new NotFoundException('Product not found');

    const customPrice = customer.customPrices.find((p) => p.productId === dto.productId);
    const price =
      dto.priceOverride !== undefined
        ? dto.priceOverride
        : customer.isBillingExempt
          ? 0
          : customPrice
            ? customPrice.customPrice
            : product.basePrice;

    const sequence = sheet._count.items + 1;

    // Leave the delivery pending when the admin only picked a customer and left
    // Drop, Empty, and Cash all blank — the driver still needs to complete it.
    const taxDeducted = dto.taxDeducted ?? 0;
    assertTaxAllowed(customer, taxDeducted);

    const hasDeliveryValues =
      dto.filledDropped > 0 || dto.emptyReceived > 0 || dto.filledReceived > 0 || dto.cashCollected > 0 || taxDeducted > 0;
    const resolvedStatus = hasDeliveryValues ? DeliveryStatus.COMPLETED : DeliveryStatus.PENDING;

    const result = await this.prisma.$transaction(async (tx) => {
      // Trip feature: attribute the item to whichever trip is currently active
      // on this sheet (null if none active yet).
      const activeLoad = await tx.dailySheetLoad.findFirst({
        where: { dailySheetId: sheetId, endedAt: null },
      });

      const item = await tx.dailySheetItem.create({
        data: {
          dailySheetId: sheetId,
          customerId: dto.customerId,
          productId: dto.productId,
          sequence,
          deliveryType: 'ON_DEMAND',
          status: resolvedStatus,
          filledDropped: dto.filledDropped,
          emptyReceived: dto.emptyReceived,
          filledReceived: dto.filledReceived,
          cashCollected: dto.cashCollected,
          taxDeducted,
          pricePerBottle: price,
          deliveredAt: hasDeliveryValues ? new Date() : null,
          // Mirrors deliveredAt here: a values-carrying ad-hoc entry is recorded
          // now, a blank one stays PENDING for the driver (see hasDeliveryValues).
          recordedAt: hasDeliveryValues ? new Date() : null,
          dailySheetLoadId: activeLoad?.id ?? null,
        },
      });

      if (hasDeliveryValues) {
        await this.ledger.recordDelivery({
          vendorId,
          customerId: dto.customerId,
          productId: dto.productId,
          dailySheetId: sheetId,
          dailySheetItemId: item.id,
          filledDropped: dto.filledDropped,
          emptyReceived: dto.emptyReceived,
          filledReceived: dto.filledReceived,
          cashCollected: dto.cashCollected,
          taxDeducted,
          pricePerBottle: price,
        }, tx);
      }

      // Same tx-visibility fix as submitDelivery — read via `tx`, not `this.prisma`.
      const updatedWallet = await tx.bottleWallet.findUnique({
        where: { customerId_productId: { customerId: dto.customerId, productId: dto.productId } },
        select: { balance: true },
      });
      const updatedCustomer = await tx.customer.findUnique({
        where: { id: dto.customerId },
        select: { financialBalance: true },
      });

      return tx.dailySheetItem.update({
        where: { id: item.id },
        data: {
          bottleBalanceAfter: updatedWallet?.balance ?? null,
          financialBalanceAfter: updatedCustomer?.financialBalance ?? null,
        },
      });
    });

    await this.audit.log({
      vendorId,
      action: 'ADHOC_DELIVERY_ADDED',
      entity: 'DailySheetItem',
      entityId: result.id,
      changes: { after: { customerId: dto.customerId, productId: dto.productId, filledDropped: dto.filledDropped } },
    });

    const sheetDate = sheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
    ]);

    return result;
  }

  async addCorrectionItem(user: AuthUser, sheetId: string, dto: AddCorrectionItemDto) {
    const vendorId = user.vendorId;

    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      include: { _count: { select: { items: true } } },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (!sheet.isClosed) throw new ConflictException('Correction entries can only be added to closed sheets. For open sheets, use ad-hoc delivery.');

    const customer = await this.prisma.customer.findFirst({
      where: { id: dto.customerId, vendorId },
      include: { customPrices: { select: { productId: true, customPrice: true } } },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId, vendorId },
    });
    if (!product) throw new NotFoundException('Product not found');

    const customPrice = customer.customPrices.find((p) => p.productId === dto.productId);
    const price =
      dto.priceOverride !== undefined
        ? dto.priceOverride
        : customer.isBillingExempt
          ? 0
          : customPrice
            ? customPrice.customPrice
            : product.basePrice;

    const taxDeducted = dto.taxDeducted ?? 0;
    assertTaxAllowed(customer, taxDeducted);

    const sequence = sheet._count.items + 1;
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      // Trip feature: correction items are only ever added to already-closed
      // sheets, so there is never an active trip to attribute to — this will
      // resolve to null (kept for consistency with the other creation sites).
      const activeLoad = await tx.dailySheetLoad.findFirst({
        where: { dailySheetId: sheetId, endedAt: null },
      });

      const item = await tx.dailySheetItem.create({
        data: {
          dailySheetId: sheetId,
          customerId: dto.customerId,
          productId: dto.productId,
          sequence,
          deliveryType: 'ON_DEMAND',
          status: DeliveryStatus.COMPLETED,
          filledDropped: dto.filledDropped,
          emptyReceived: dto.emptyReceived,
          filledReceived: dto.filledReceived,
          cashCollected: dto.cashCollected,
          taxDeducted,
          pricePerBottle: price,
          deliveredAt: sheet.date,
          // Retroactive entry on a closed sheet — anchor it to that sheet's day
          // so it time-sorts with the rest of that day's queue, same as deliveredAt.
          recordedAt: sheet.date,
          isCorrection: true,
          correctionAddedAt: now,
          correctionNote: dto.correctionNote,
          dailySheetLoadId: activeLoad?.id ?? null,
        },
      });

      await this.ledger.recordDelivery({
        vendorId,
        customerId: dto.customerId,
        productId: dto.productId,
        dailySheetId: sheetId,
        dailySheetItemId: item.id,
        filledDropped: dto.filledDropped,
        emptyReceived: dto.emptyReceived,
        filledReceived: dto.filledReceived,
        cashCollected: dto.cashCollected,
        taxDeducted,
        pricePerBottle: price,
        // Post the ledger entries on the sheet's date, not today, so the missed
        // delivery shows on the day it happened (statement / analytics / portal).
        occurredAt: sheet.date,
      }, tx);

      // Same tx-visibility fix as submitDelivery — read via `tx`, not `this.prisma`.
      const updatedWallet = await tx.bottleWallet.findUnique({
        where: { customerId_productId: { customerId: dto.customerId, productId: dto.productId } },
        select: { balance: true },
      });
      const updatedCustomer = await tx.customer.findUnique({
        where: { id: dto.customerId },
        select: { financialBalance: true },
      });

      const updated = await tx.dailySheetItem.update({
        where: { id: item.id },
        data: {
          bottleBalanceAfter: updatedWallet?.balance ?? null,
          financialBalanceAfter: updatedCustomer?.financialBalance ?? null,
        },
      });

      // Van Cash Ledger hook #2 — this correction entry is always on an
      // already-closed sheet (asserted above); keep the office handover in
      // sync with the cash it just added.
      await this.syncVanCashLedgerForClosedSheet(tx, vendorId, sheetId);

      return updated;
    });

    await this.audit.log({
      vendorId,
      action: 'CORRECTION_ENTRY_ADDED',
      entity: 'DailySheetItem',
      entityId: result.id,
      changes: {
        after: {
          customerId: dto.customerId,
          productId: dto.productId,
          filledDropped: dto.filledDropped,
          correctionNote: dto.correctionNote,
          sheetDate: sheet.date.toISOString().slice(0, 10),
        },
      },
    });

    const sheetDate = sheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
    ]);

    return result;
  }

  // ── Walk-in / Self-Pickup Delivery ──────────────────────────────────────────
  // docs/features/walk-in-delivery.md — a lightweight "Record Delivery" action,
  // parallel to "Record Payment", for a delivery made off the route pipeline
  // (customer self-collected, or it went through another channel). No van /
  // odometer / load-out / trip / crew confirmation: this finds-or-creates the
  // synthetic per-vendor-per-date WALK_IN sheet (owned by per-vendor sentinel
  // van + user) and appends one DailySheetItem, then posts to the ledger exactly
  // like submitDelivery / addAdhocItem.

  private static readonly WALK_IN_VAN_PLATE_PREFIX = 'WALK-IN';

  /**
   * Find-or-create the per-vendor sentinel van + "counter" user that own every
   * WALK_IN daily sheet. Both carry isSystem = true so they stay out of
   * auto-generation, fleet/route pickers, staff lists and per-van/crew analytics.
   */
  private async ensureWalkInInfra(
    vendorId: string,
  ): Promise<{ vanId: string; driverId: string }> {
    const plateNumber = `${DailySheetService.WALK_IN_VAN_PLATE_PREFIX}-${vendorId}`;

    let van = await this.prisma.van.findFirst({
      where: { vendorId, isSystem: true },
      select: { id: true },
    });
    if (!van) {
      van = await this.prisma.van.upsert({
        where: { vendorId_plateNumber: { vendorId, plateNumber } },
        update: { isSystem: true, isActive: true },
        create: { vendorId, plateNumber, isSystem: true, isActive: true },
        select: { id: true },
      });
    }

    let sentinelUser = await this.prisma.user.findFirst({
      where: { vendorId, isSystem: true },
      select: { id: true },
    });
    if (!sentinelUser) {
      sentinelUser = await this.prisma.user.create({
        data: {
          vendorId,
          name: 'Walk-in / Self Pickup',
          role: UserRole.DRIVER,
          isSystem: true,
          isActive: true,
        },
        select: { id: true },
      });
    }

    return { vanId: van.id, driverId: sentinelUser.id };
  }

  /**
   * Find-or-create the WALK_IN sheet for (vendorId, date). One per vendor per
   * calendar date — guaranteed by DailySheet @@unique([vendorId, vanId, date])
   * on the sentinel van. Created crewConfirmed = true (no trip gate).
   */
  private async findOrCreateWalkInSheet(
    tx: Prisma.TransactionClient,
    vendorId: string,
    dateOnly: Date,
    infra: { vanId: string; driverId: string },
  ) {
    const existing = await tx.dailySheet.findUnique({
      where: {
        vendorId_vanId_date: { vendorId, vanId: infra.vanId, date: dateOnly },
      },
    });
    if (existing) return existing;

    return tx.dailySheet.create({
      data: {
        vendorId,
        vanId: infra.vanId,
        driverId: infra.driverId,
        salesmanId: infra.driverId,
        routeId: null,
        date: dateOnly,
        kind: DailySheetKind.WALK_IN,
        crewConfirmed: true,
        crewConfirmedAt: new Date(),
      },
    });
  }

  async recordWalkInDelivery(user: AuthUser, dto: RecordWalkInDeliveryDto) {
    const vendorId = user.vendorId;

    // ── Date: today or earlier, normalised to local midnight ──
    // Compare calendar days via vendorDateString() (Asia/Karachi), NOT
    // setHours(0,0,0,0) on the server's own local clock (UTC in production) —
    // otherwise a delivery dated "today" submitted between midnight and 5am
    // PKT is rejected as a future date, since the server's UTC day is still
    // yesterday.
    const dateOnly = new Date(dto.date);
    if (Number.isNaN(dateOnly.getTime())) {
      throw new BadRequestException('Invalid date');
    }
    dateOnly.setHours(0, 0, 0, 0);
    const dateStr = vendorDateString(dateOnly);
    const todayStr = vendorDateString(new Date());
    if (dateStr > todayStr) {
      throw new BadRequestException('Walk-in delivery date cannot be in the future');
    }
    const isBackDated = dateStr < todayStr;

    const filledDropped = dto.filledDropped;
    const emptyReceived = dto.emptyReceived;
    const filledReceived = dto.filledReceived;
    const cashCollected = dto.cashCollected ?? 0;

    // Cash-only carries no bottle movement — that is a payment, not a delivery.
    if (filledDropped === 0 && emptyReceived === 0 && filledReceived === 0) {
      throw new BadRequestException(
        'Enter at least one of delivered / empty received / filled received. For a cash-only entry use Record Payment.',
      );
    }

    const customer = await this.prisma.customer.findFirst({
      where: { id: dto.customerId, vendorId },
      select: {
        id: true,
        name: true,
        customerCode: true,
        phoneNumber: true,
        paymentType: true,
        isBillingExempt: true,
        deductsIncomeTax: true,
        customPrices: { select: { productId: true, customPrice: true } },
      },
    });
    if (!customer) throw new NotFoundException('Customer not found');
    const taxDeducted = dto.taxDeducted ?? 0;
    assertTaxAllowed(customer, taxDeducted);

    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId, vendorId },
      select: { id: true, name: true, basePrice: true },
    });
    if (!product) throw new NotFoundException('Product not found');

    // Price is the customer's own rate — never taken from the request.
    const customPrice = customer.customPrices.find((p) => p.productId === dto.productId);
    const price = customer.isBillingExempt
      ? 0
      : customPrice
        ? customPrice.customPrice
        : product.basePrice;

    const channel = dto.deliveryChannel ?? DeliveryChannel.OTHER;
    const status =
      filledDropped === 0 ? DeliveryStatus.EMPTY_ONLY : DeliveryStatus.COMPLETED;
    const note = dto.note?.trim() || null;

    const infra = await this.ensureWalkInInfra(vendorId);

    const result = await this.prisma.$transaction(async (tx) => {
      const sheet = await this.findOrCreateWalkInSheet(tx, vendorId, dateOnly, infra);

      // Anchor the ledger + timeline to the delivery's own date whenever it is
      // not "today" (back-dated, or the walk-in sheet was already closed) — the
      // same rule submitDelivery / addCorrectionItem use via `isCorrection`.
      const dateAnchored = isBackDated || sheet.isClosed;
      const stamp = dateAnchored ? dateOnly : new Date();

      const count = await tx.dailySheetItem.count({
        where: { dailySheetId: sheet.id },
      });

      const item = await tx.dailySheetItem.create({
        data: {
          dailySheetId: sheet.id,
          customerId: customer.id,
          productId: product.id,
          sequence: count + 1,
          deliveryType: 'ON_DEMAND',
          deliveryChannel: channel,
          status,
          filledDropped,
          emptyReceived,
          filledReceived,
          cashCollected,
          taxDeducted,
          pricePerBottle: price,
          deliveredAt: stamp,
          recordedAt: stamp,
          reason: note,
          ...(dateAnchored
            ? {
                isCorrection: true,
                correctionAddedAt: new Date(),
                correctionNote:
                  note ??
                  `Walk-in / self-pickup delivery for ${dateOnly
                    .toISOString()
                    .slice(0, 10)}`,
              }
            : {}),
        },
      });

      // A first-ever purchase by a walk-in customer may have no wallet row for
      // this product — ledger.recordDelivery() requires one to exist.
      await tx.bottleWallet.upsert({
        where: {
          customerId_productId: { customerId: customer.id, productId: product.id },
        },
        update: {},
        create: { customerId: customer.id, productId: product.id, balance: 0 },
      });

      await this.ledger.recordDelivery(
        {
          vendorId,
          customerId: customer.id,
          productId: product.id,
          dailySheetId: sheet.id,
          dailySheetItemId: item.id,
          filledDropped,
          emptyReceived,
          filledReceived,
          cashCollected,
          taxDeducted,
          pricePerBottle: price,
          ...(dateAnchored ? { occurredAt: dateOnly } : {}),
        },
        tx,
      );

      // Read via `tx` — ledger.recordDelivery just wrote the new balances on
      // this connection (same fix as submitDelivery / addAdhocItem).
      const updatedWallet = await tx.bottleWallet.findUnique({
        where: {
          customerId_productId: { customerId: customer.id, productId: product.id },
        },
        select: { balance: true },
      });
      const updatedCustomer = await tx.customer.findUnique({
        where: { id: customer.id },
        select: { financialBalance: true },
      });

      const saved = await tx.dailySheetItem.update({
        where: { id: item.id },
        data: {
          bottleBalanceAfter: updatedWallet?.balance ?? null,
          financialBalanceAfter: updatedCustomer?.financialBalance ?? null,
        },
      });

      // Van Cash Ledger hook #2 — a walk-in delivery recorded onto an
      // already-closed walk-in sheet is the same "post-close cash change"
      // case as correctClosedDelivery/addCorrectionItem on a ROUTE sheet.
      if (sheet.isClosed) {
        await this.syncVanCashLedgerForClosedSheet(tx, vendorId, sheet.id);
      }

      return {
        item: saved,
        sheetDate: sheet.date,
        financialBalanceAfter: updatedCustomer?.financialBalance ?? 0,
        bottleBalanceAfter: updatedWallet?.balance ?? 0,
      };
    });

    await this.audit.log({
      vendorId,
      userId: user.userId,
      userName: user.name,
      action: 'WALK_IN_DELIVERY_ADDED',
      entity: 'DailySheetItem',
      entityId: result.item.id,
      changes: {
        after: {
          customerId: customer.id,
          productId: product.id,
          deliveryChannel: channel,
          filledDropped,
          emptyReceived,
          filledReceived,
          cashCollected,
          date: dateOnly.toISOString().slice(0, 10),
        },
      },
    });

    const sheetDateStr = result.sheetDate.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDateStr),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
      this.cache.invalidateCustomerWallets(vendorId, customer.id),
    ]);

    // WhatsApp PDF receipt — same shape submitDelivery sends. Real drops only
    // (not empty-only pickups), and only when a phone number is on file.
    if (
      dto.sendWhatsapp !== false &&
      status === DeliveryStatus.COMPLETED &&
      filledDropped > 0 &&
      customer.phoneNumber
    ) {
      const vendor = await this.prisma.vendor.findUnique({
        where: { id: vendorId },
        select: { name: true },
      });
      const now = new Date();
      const receiptData = {
        customerName: customer.name,
        customerCode: customer.customerCode,
        productName: product.name,
        van: 'Self Pickup',
        filledDropped,
        emptyReceived,
        filledReceived,
        cashCollected,
        pricePerBottle: price,
        financialBalanceAfter: result.financialBalanceAfter,
        bottleBalanceAfter: result.bottleBalanceAfter,
        deliveryDate: sheetDateStr,
        deliveryTime: now.toLocaleTimeString('en-PK', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
          timeZone: 'Asia/Karachi',
        }),
        vendorName: vendor?.name ?? 'Water Supply',
      };
      this.notifications
        .queueWhatsAppPdf(customer.phoneNumber, receiptData, {
          entityType: 'DELIVERY_ITEM',
          entityId: result.item.id,
          vendorId,
          type: NotificationType.DELIVERY_RECEIPT,
          recipientType: 'CUSTOMER',
          recipientId: customer.id,
        })
        .catch((e: Error) =>
          this.logger.warn(
            `WhatsApp PDF walk-in receipt failed for item ${result.item.id}: ${e.message}`,
          ),
        );
    }

    return result.item;
  }

  async createLoad(vendorId: string, sheetId: string, dto: CreateLoadDto) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (sheet.isClosed) throw new ConflictException('Cannot update a closed sheet');
    if (!sheet.crewConfirmed) {
      throw new ConflictException('Crew confirmation is required before starting the trip.');
    }
    // Fleet Operations Phase 1 (docs/features/fleet-operations-vehicle-intelligence.md
    // §6/§10 Rule 6): the only hard block this feature adds — an unacknowledged
    // critical vehicle-check failure. A missing check entirely does NOT block
    // (frontend nudge only), so this is a no-op for sheets with no check recorded.
    await this.vehicleCheck.assertTripStartClear(vendorId, sheetId);

    // Only one active trip at a time
    const activeTrip = await this.prisma.dailySheetLoad.findFirst({
      where: { dailySheetId: sheetId, endedAt: null },
    });
    if (activeTrip) throw new ConflictException('A trip is already in progress — check in first');

    const lastLoad = await this.prisma.dailySheetLoad.findFirst({
      where: { dailySheetId: sheetId },
      orderBy: { tripNumber: 'desc' },
    });
    const tripNumber = (lastLoad?.tripNumber ?? 0) + 1;

    const load = await this.prisma.$transaction(async (tx) => {
      const created = await tx.dailySheetLoad.create({
        data: { dailySheetId: sheetId, tripNumber, loadedFilled: dto.loadedFilled, productId: dto.productId },
      });
      await tx.dailySheet.update({
        where: { id: sheetId },
        data: { filledOutCount: { increment: dto.loadedFilled } },
      });
      if (dto.productId) {
        await this.warehouse.recordLoadOut(vendorId, dto.productId, dto.loadedFilled, sheetId, tx);
      }
      return created;
    });

    return load;
  }

  /**
   * Shared trip check-in EDIT delta logic — extracted verbatim from
   * checkinLoad()'s edit branch so the open-sheet trip-edit path AND the
   * closed-sheet Post-Close Trip Correction path (correctClosedTrip) apply
   * identical mutations and can never diverge.
   *
   * Computes the SIGNED delta of each of the four physical counts against
   * what `load` already holds, writes the new absolute values (+ editCount /
   * lastEditedAt), adjusts the sheet-level filledIn/emptyIn aggregates by the
   * delta, and posts the same signed correction to the warehouse ledger via
   * recordCheckinCorrection. `endedAt` is deliberately NOT written — an edit
   * always targets an already-ended trip and resetting it would corrupt the
   * trip's time window. (checkinLoad's edit branch previously wrote
   * `endedAt: load.endedAt`, a no-op self-write — behavior is unchanged.)
   */
  private async applyTripCheckinDeltas(
    tx: Prisma.TransactionClient,
    load: {
      id: string;
      returnedFilled: number;
      collectedEmpty: number;
      damagedOnVan: number;
      leakedOnVan: number;
    },
    dto: { returnedFilled: number; collectedEmpty: number; damagedOnVan: number; leakedOnVan: number },
    opts: { sheetId: string; vendorId: string; productId: string | null },
  ) {
    const dReturned = dto.returnedFilled - load.returnedFilled;
    const dEmpty = dto.collectedEmpty - load.collectedEmpty;
    const dDamaged = dto.damagedOnVan - load.damagedOnVan;
    const dLeaked = dto.leakedOnVan - load.leakedOnVan;

    const updated = await tx.dailySheetLoad.update({
      where: { id: load.id },
      data: {
        returnedFilled: dto.returnedFilled,
        collectedEmpty: dto.collectedEmpty,
        damagedOnVan: dto.damagedOnVan,
        leakedOnVan: dto.leakedOnVan,
        editCount: { increment: 1 },
        lastEditedAt: new Date(),
      },
    });

    // Sheet-level aggregates move by the delta only — never re-apply the full
    // new value (that would double-count the original check-in).
    await tx.dailySheet.update({
      where: { id: opts.sheetId },
      data: {
        filledInCount: { increment: dReturned },
        emptyInCount: { increment: dEmpty },
      },
    });

    if (opts.productId) {
      await this.warehouse.recordCheckinCorrection(
        opts.vendorId,
        opts.productId,
        { filledDelta: dReturned, emptyDelta: dEmpty, damagedDelta: dDamaged, leakedDelta: dLeaked },
        opts.sheetId,
        tx,
      );
    }

    return { load: updated, deltas: { dReturned, dEmpty, dDamaged, dLeaked } };
  }

  /**
   * Auto-reconcile the affected trip's physical bottle counts after a
   * closed-sheet delivery correction or void.
   *
   * `buildReconciliation`'s `bottleDiscrepancy` reads `item.filledDropped` /
   * `filledReceived` LIVE, so the moment a closed-sheet delivery is corrected
   * or voided the trip's `returnedFilled` / `collectedEmpty` no longer balance
   * against it — a discrepancy appears that is caused purely by the edit, not
   * by anything physical. This shifts the trip counts by the offsetting delta
   * so that gap closes automatically:
   *
   *   returnedFilled += deltaFilledReceived - deltaDrop
   *   collectedEmpty += deltaEmpty
   *
   * Reuses `applyTripCheckinDeltas` — the exact signed-delta path a manual
   * Post-Close Trip Correction takes (writes the load's new absolute counts,
   * moves `DailySheet.filledInCount` / `emptyInCount` by the delta, posts the
   * signed warehouse `TRIP_EDIT_CORRECTION` row, bumps `editCount` /
   * `lastEditedAt`). `damagedOnVan` / `leakedOnVan` are transit losses — never
   * touched.
   *
   * No-ops (returns null) unless the sheet is closed, the item is attributed to
   * a trip, and that trip's product matches the item's (the warehouse ledger is
   * product-keyed). Returns the before/after load counts so the caller can
   * write the existing `CLOSED_TRIP_CHECKIN_CORRECTED` audit row.
   */
  private async reconcileTripAfterDeliveryChange(
    tx: Prisma.TransactionClient,
    args: {
      vendorId: string;
      sheetId: string;
      isClosed: boolean;
      dailySheetLoadId: string | null;
      itemProductId: string;
      old: { filledDropped: number; emptyReceived: number; filledReceived: number };
      next: { filledDropped: number; emptyReceived: number; filledReceived: number };
    },
  ): Promise<TripReconcileResult | null> {
    if (!args.isClosed || !args.dailySheetLoadId) return null;

    const deltaDrop = args.next.filledDropped - args.old.filledDropped;
    const deltaEmpty = args.next.emptyReceived - args.old.emptyReceived;
    const deltaFilledReceived = args.next.filledReceived - args.old.filledReceived;

    const dReturned = deltaFilledReceived - deltaDrop;
    const dEmpty = deltaEmpty;
    if (dReturned === 0 && dEmpty === 0) return null;

    // Row-lock + re-read the load inside this txn (mirrors correctClosedTrip)
    // so concurrent corrections of the same trip net against committed counts.
    await tx.$queryRaw`SELECT 1 FROM "DailySheetLoad" WHERE id = ${args.dailySheetLoadId} FOR UPDATE`;
    const load = await tx.dailySheetLoad.findUnique({
      where: { id: args.dailySheetLoadId },
      select: {
        id: true,
        returnedFilled: true,
        collectedEmpty: true,
        damagedOnVan: true,
        leakedOnVan: true,
        productId: true,
      },
    });
    if (!load || load.productId == null || load.productId !== args.itemProductId) {
      return null;
    }

    const after = {
      returnedFilled: load.returnedFilled + dReturned,
      collectedEmpty: load.collectedEmpty + dEmpty,
    };

    await this.applyTripCheckinDeltas(
      tx,
      load,
      {
        returnedFilled: after.returnedFilled,
        collectedEmpty: after.collectedEmpty,
        damagedOnVan: load.damagedOnVan,
        leakedOnVan: load.leakedOnVan,
      },
      { sheetId: args.sheetId, vendorId: args.vendorId, productId: load.productId },
    );

    return {
      loadId: load.id,
      before: { returnedFilled: load.returnedFilled, collectedEmpty: load.collectedEmpty },
      after,
    };
  }

  async checkinLoad(user: AuthUser, sheetId: string, loadId: string, dto: CheckinLoadDto) {
    const vendorId = user.vendorId;
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (sheet.isClosed) throw new ConflictException('Sheet is already closed');

    const load = await this.prisma.dailySheetLoad.findFirst({
      where: { id: loadId, dailySheetId: sheetId },
    });
    if (!load) throw new NotFoundException('Load trip not found');
    if (load.endedAt && !dto.forceResubmit) {
      throw new ConflictException('Trip already checked in');
    }

    // Trip Edit-Unlock: re-submitting an already-checked-in trip needs an active
    // staff/admin-granted unlock window unless the caller holds
    // daily_sheets:manage_edit_locks (same gate as submitDelivery's forceResubmit).
    const isEdit = !!(dto.forceResubmit && load.endedAt);
    if (isEdit && !(await this.canBypassEditLock(user))) {
      const hasActiveUnlock = load.editUnlockExpiresAt && load.editUnlockExpiresAt > new Date();
      if (!hasActiveUnlock) {
        throw new ForbiddenException('Edit not permitted. Ask staff to unlock this trip first.');
      }
    }

    // Filled bottles received back from customers (account closing / excess stock
    // returns) during this trip physically add to the van's filled stock too — so
    // the van can legitimately come back with more filled bottles than it left with.
    // There's no per-trip attribution on DailySheetItem, so scope the allowance to
    // items recorded since this trip started (mirrors the self-report trust already
    // extended to collectedEmpty, which has no cap at all).
    const filledReceivedThisTrip = await this.prisma.dailySheetItem.aggregate({
      where: { dailySheetId: sheetId, deliveredAt: { gte: load.startedAt } },
      _sum: { filledReceived: true },
    });
    const maxReturnedFilled = load.loadedFilled + (filledReceivedThisTrip._sum.filledReceived ?? 0);
    if (dto.returnedFilled > maxReturnedFilled) {
      throw new BadRequestException(
        `Cannot return more filled bottles (${dto.returnedFilled}) than loaded + received back from customers (${maxReturnedFilled}).`
      );
    }

    if (isEdit) {
      await this.audit.log({
        vendorId,
        userId: user.userId,
        userName: user.name,
        action: 'TRIP_EDIT_OVERRIDE',
        entity: 'DailySheetLoad',
        entityId: loadId,
        changes: {
          before: {
            returnedFilled: load.returnedFilled, collectedEmpty: load.collectedEmpty,
            damagedOnVan: load.damagedOnVan, leakedOnVan: load.leakedOnVan,
          },
          after: {
            returnedFilled: dto.returnedFilled, collectedEmpty: dto.collectedEmpty,
            damagedOnVan: dto.damagedOnVan, leakedOnVan: dto.leakedOnVan,
          },
        },
      });
    }

    const checkinResult = await this.prisma.$transaction(async (tx) => {
      if (isEdit) {
        // Re-submitting an already-checked-in trip — apply the SIGNED deltas
        // via the shared helper (also used by the closed-sheet Post-Close Trip
        // Correction path), so the two edit paths can never diverge.
        const { load: updated } = await this.applyTripCheckinDeltas(
          tx,
          load,
          dto,
          { sheetId, vendorId, productId: load.productId },
        );
        return updated;
      }

      // First-time check-in — the four counts are recorded as-is (nothing to
      // net against yet) and endedAt is stamped now. Cash is NOT touched here
      // — it's no longer tracked per-trip check-in; DailySheet.cashCollected
      // is a single actual-cash-handed-in figure captured once at sheet close.
      const updated = await tx.dailySheetLoad.update({
        where: { id: loadId },
        data: {
          returnedFilled: dto.returnedFilled,
          collectedEmpty: dto.collectedEmpty,
          damagedOnVan: dto.damagedOnVan,
          leakedOnVan: dto.leakedOnVan,
          endedAt: new Date(),
        },
      });

      await tx.dailySheet.update({
        where: { id: sheetId },
        data: {
          filledInCount: { increment: dto.returnedFilled },
          emptyInCount: { increment: dto.collectedEmpty },
        },
      });

      if (load.productId) {
        await this.warehouse.recordCheckinFilled(vendorId, load.productId, dto.returnedFilled, sheetId, tx);
        await this.warehouse.recordCheckinEmpty(vendorId, load.productId, dto.collectedEmpty, sheetId, tx);
        await this.warehouse.recordCheckinDamaged(vendorId, load.productId, dto.damagedOnVan, sheetId, tx);
        await this.warehouse.recordCheckinLeaked(vendorId, load.productId, dto.leakedOnVan, sheetId, tx);
      }

      return updated;
    });

    const sheetDateCL = sheet.date.toISOString().slice(0, 10);
    await this.cache.invalidateDailyDashboard(vendorId, sheetDateCL);

    return checkinResult;
  }

  /**
   * Post-Close Trip Correction — amend an already-checked-in load trip's four
   * physical counts (returned filled / collected empty / damaged / leaked on
   * van) on an ALREADY-CLOSED sheet. Deliberately a DEDICATED endpoint rather
   * than relaxing checkinLoad()'s `isClosed` guard — that path stays
   * closed-sheet-blocked. Applies the same signed deltas through the warehouse
   * ledger + sheet aggregates as a normal trip edit (shared
   * applyTripCheckinDeltas helper); the mandatory free-text `correctionNote`
   * is persisted only in the audit `after` block.
   *
   * ACCEPTED DIVERGENCE (identical to Void Delivery): the reconciliation
   * preview recomputes bottle/empty figures live, so those move — but this
   * method does NOT re-run buildReconciliation / createCasesForSheet and does
   * NOT touch the frozen close-time `cashExpected` (DailySheet.cashCollected)
   * or any existing SheetDiscrepancyCase rows. The close-time cash figure and
   * discrepancy cases stay exactly as they were at close.
   * See docs/features/post-close-trip-correction.md.
   */
  async correctClosedTrip(
    user: AuthUser,
    sheetId: string,
    loadId: string,
    dto: CorrectClosedTripDto,
  ) {
    const vendorId = user.vendorId;

    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (!sheet.isClosed) {
      throw new ConflictException('This sheet is not closed. Use the normal trip check-in edit.');
    }

    const load = await this.prisma.dailySheetLoad.findFirst({
      where: { id: loadId, dailySheetId: sheetId },
    });
    if (!load) throw new NotFoundException('Load trip not found');
    if (!load.endedAt) throw new ConflictException('Trip has not ended'); // defensive

    // Same cap as checkinLoad — cannot return more filled bottles than the
    // trip loaded out + what customers physically handed back during it.
    const filledReceivedThisTrip = await this.prisma.dailySheetItem.aggregate({
      where: { dailySheetId: sheetId, deliveredAt: { gte: load.startedAt } },
      _sum: { filledReceived: true },
    });
    const maxReturnedFilled = load.loadedFilled + (filledReceivedThisTrip._sum.filledReceived ?? 0);
    if (dto.returnedFilled > maxReturnedFilled) {
      throw new BadRequestException(
        `Cannot return more filled bottles (${dto.returnedFilled}) than loaded + received back from customers (${maxReturnedFilled}).`,
      );
    }

    // Audit `before` is the pre-transaction snapshot (what the operator saw).
    const before = {
      returnedFilled: load.returnedFilled,
      collectedEmpty: load.collectedEmpty,
      damagedOnVan: load.damagedOnVan,
      leakedOnVan: load.leakedOnVan,
    };

    const result = await this.prisma.$transaction(async (tx) => {
      // Row-lock the load FIRST, before the re-read — `SELECT … FOR UPDATE`
      // serialises concurrent corrections of the same trip so each one's
      // in-txn re-read below sees the prior corrector's COMMITTED counts,
      // never a stale pre-commit snapshot. Without this, two corrections
      // under READ COMMITTED (Prisma's default, no isolationLevel set) both
      // read the same base, both compute signed deltas off it, and both
      // apply — sheet filledIn/emptyIn + warehouse stock/ledger drift
      // silently and the absolute dailySheetLoad.update is last-writer-wins.
      // DailySheetLoad.id is a text column — the tagged-template binds it as
      // a parameter, no ::uuid cast. (checkinLoad's open-sheet edit path is
      // out of scope — different risk profile, owner did not ask for it.)
      await tx.$queryRaw`SELECT 1 FROM "DailySheetLoad" WHERE id = ${loadId} FOR UPDATE`;

      // Re-read the load INSIDE the txn and compute deltas from THAT snapshot
      // (now guaranteed post-lock to be the latest committed row).
      const freshLoad = await tx.dailySheetLoad.findUnique({
        where: { id: loadId },
        select: {
          id: true,
          returnedFilled: true,
          collectedEmpty: true,
          damagedOnVan: true,
          leakedOnVan: true,
          loadedFilled: true,
          productId: true,
          endedAt: true,
        },
      });
      if (!freshLoad || !freshLoad.endedAt) {
        throw new ConflictException('Trip has not ended');
      }

      try {
        const { load: updated } = await this.applyTripCheckinDeltas(tx, freshLoad, dto, {
          sheetId,
          vendorId,
          productId: freshLoad.productId,
        });
        return updated;
      } catch (e) {
        // Warehouse "Insufficient … stock" on a decrease → friendly 422 (mirror
        // voidDelivery's VOID_WOULD_MAKE_WALLET_NEGATIVE). The ledger is NOT
        // bypassed — the operator must fix warehouse stock first.
        if (e instanceof BadRequestException && /insufficient/i.test((e as Error).message)) {
          throw new UnprocessableEntityException({
            code: 'CLOSED_TRIP_CORRECTION_INSUFFICIENT_STOCK',
            message:
              'Warehouse stock would go negative for this correction. Adjust warehouse stock first.',
          });
        }
        throw e;
      }
    });

    // Deliberately NO buildReconciliation / createCasesForSheet / cashExpected
    // write — see the ACCEPTED DIVERGENCE note on this method.
    await this.audit.log({
      vendorId,
      userId: user.userId,
      userName: user.name,
      action: 'CLOSED_TRIP_CHECKIN_CORRECTED',
      entity: 'DailySheetLoad',
      entityId: loadId,
      changes: {
        before,
        after: {
          returnedFilled: dto.returnedFilled,
          collectedEmpty: dto.collectedEmpty,
          damagedOnVan: dto.damagedOnVan,
          leakedOnVan: dto.leakedOnVan,
          correctionNote: dto.correctionNote,
        },
      },
    });

    const sheetDate = sheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
    ]);

    return result;
  }

  /**
   * Trip Edit-Unlock — driver requests an edit on their own already-checked-in
   * trip. Mirrors requestDeliveryEdit() exactly (own-driver-only, notifies
   * every vendor STAFF/VENDOR_ADMIN); the actual edit happens via
   * checkinLoad({ forceResubmit: true }) once staff grants an unlock window.
   */
  async requestTripEdit(user: AuthUser, sheetId: string, loadId: string) {
    const load = await this.prisma.dailySheetLoad.findFirst({
      where: { id: loadId, dailySheetId: sheetId },
      include: { dailySheet: { select: { id: true, vendorId: true, salesmanId: true, date: true } } },
    });

    if (!load || load.dailySheet.vendorId !== user.vendorId) {
      throw new NotFoundException('Load trip not found');
    }
    if (load.dailySheet.salesmanId !== user.userId) {
      throw new ForbiddenException('Only the assigned salesman can request an edit');
    }
    if (!load.endedAt) {
      throw new BadRequestException('Trip has not been checked in yet');
    }

    const updated = await this.prisma.dailySheetLoad.update({
      where: { id: loadId },
      data: { editRequestedAt: new Date() },
    });

    const sheetId2 = load.dailySheet.id;
    const salesmanName = user.name ?? 'Salesman';
    const dateStr = new Date(load.dailySheet.date).toLocaleDateString('en-PK', {
      day: 'numeric', month: 'short',
    });

    const adminUsers = await this.prisma.user.findMany({
      where: { vendorId: user.vendorId, role: { in: ['VENDOR_ADMIN', 'STAFF'] }, isActive: true },
      select: { id: true },
    });

    await Promise.all(
      adminUsers.map(async (admin) => {
        await this.inAppNotifications.create({
          userId: admin.id,
          vendorId: user.vendorId,
          type: 'TRIP_EDIT_REQUESTED',
          title: `Trip Edit Request — Trip ${load.tripNumber}`,
          message: `${salesmanName} requests to edit Trip ${load.tripNumber}'s check-in (${dateStr}).`,
          entityId: sheetId2,
        });
        await this.notifications.queueFcm(
          admin.id,
          `Trip Edit Request — Trip ${load.tripNumber}`,
          `${salesmanName} wants to edit Trip ${load.tripNumber}'s check-in (${dateStr}).`,
          { type: 'TRIP_EDIT_REQUESTED', sheetId: sheetId2 },
        );
      }),
    );

    return updated;
  }

  /**
   * Trip Edit-Unlock — staff override that grants a time-boxed edit window on
   * a locked trip. Mirrors unlockDeliveryEdit() exactly; reuses UnlockEditDto
   * verbatim (windowMinutes 1-120, default 30).
   */
  async unlockTripEdit(user: AuthUser, sheetId: string, loadId: string, dto: UnlockEditDto) {
    const load = await this.prisma.dailySheetLoad.findFirst({
      where: { id: loadId, dailySheetId: sheetId },
      include: { dailySheet: { select: { vendorId: true } } },
    });

    if (!load || load.dailySheet.vendorId !== user.vendorId) {
      throw new NotFoundException('Load trip not found');
    }
    if (!load.endedAt) {
      throw new BadRequestException('Trip has not been checked in yet');
    }

    const windowMinutes = dto.windowMinutes ?? 30;
    const expiresAt = new Date(Date.now() + windowMinutes * 60 * 1000);

    const updated = await this.prisma.dailySheetLoad.update({
      where: { id: loadId },
      data: {
        editUnlockedBy: user.userId,
        editUnlockExpiresAt: expiresAt,
        editRequestedAt: null,
      },
    });

    await this.audit.log({
      vendorId: user.vendorId,
      userId: user.userId,
      userName: user.name,
      action: 'TRIP_EDIT_UNLOCK',
      entity: 'DailySheetLoad',
      entityId: loadId,
      changes: {
        after: {
          unlockedBy: user.userId,
          windowMinutes,
          expiresAt: expiresAt.toISOString(),
        },
      },
    });

    return updated;
  }

  async getLoads(vendorId: string, sheetId: string) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');

    return this.prisma.dailySheetLoad.findMany({
      where: { dailySheetId: sheetId },
      orderBy: { tripNumber: 'asc' },
    });
  }

  async loadOut(vendorId: string, sheetId: string, dto: LoadOutDto) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
    });
    if (!sheet) {
      throw new NotFoundException('Daily sheet not found');
    }
    if (sheet.isClosed) {
      throw new ConflictException('Cannot update a closed sheet');
    }
    if (!sheet.crewConfirmed) {
      throw new ConflictException('Crew confirmation is required before starting the trip.');
    }
    // See createLoad above — same Fleet Phase 1 critical-check gate.
    await this.vehicleCheck.assertTripStartClear(vendorId, sheetId);

    const updated = await this.prisma.dailySheet.update({
      where: { id: sheetId },
      data: { filledOutCount: dto.filledOutCount },
    });

    // Record LOAD_OUT transaction
    await this.prisma.transaction.create({
      data: {
        type: TransactionType.LOAD_OUT,
        vendorId,
        dailySheetId: sheetId,
        bottleCount: dto.filledOutCount,
        description: `Load-out: ${dto.filledOutCount} filled bottles dispatched`,
      },
    });

    const sheetDateLO = sheet.date.toISOString().slice(0, 10);
    await this.cache.invalidateDailyDashboard(vendorId, sheetDateLO);

    return updated;
  }

  async checkIn(vendorId: string, sheetId: string, dto: CheckInDto) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
    });
    if (!sheet) {
      throw new NotFoundException('Daily sheet not found');
    }
    if (sheet.isClosed) {
      throw new ConflictException('Cannot update a closed sheet');
    }

    const updated = await this.prisma.dailySheet.update({
      where: { id: sheetId },
      data: {
        filledInCount: dto.filledInCount,
        emptyInCount: dto.emptyInCount,
        cashCollected: dto.cashCollected,
      },
    });

    const sheetDateCI = updated.date.toISOString().slice(0, 10);
    await this.cache.invalidateDailyDashboard(vendorId, sheetDateCI);

    // Record CHECK_IN transaction
    await this.prisma.transaction.create({
      data: {
        type: TransactionType.CHECK_IN,
        vendorId,
        dailySheetId: sheetId,
        bottleCount: dto.filledInCount + dto.emptyInCount,
        amount: dto.cashCollected,
        description: `Check-in: ${dto.filledInCount} filled, ${dto.emptyInCount} empty returned. Cash: ${dto.cashCollected}`,
      },
    });

    return updated;
  }

  // ── Reconciliation helper ─────────────────────────────────────────────
  // Pure computation lives in ./sheet-cash.util so dashboard / analytics cash
  // rollups can reuse it (see resolveSheetCash). Kept as a thin method so the
  // existing `jest.spyOn(service, 'buildReconciliation')` specs still work.
  private buildReconciliation(sheet: any) {
    return buildReconciliationPure(sheet);
  }

  /**
   * WALK_IN sheets have no van load-out/load-in at all —
   * `filledOutCount`/`filledInCount`/`emptyInCount` stay 0 forever
   * (docs/features/walk-in-delivery.md §3, no trip/load infrastructure) — so
   * `buildReconciliation`'s BOTTLE/EMPTY discrepancy figures aren't a real
   * discrepancy for one, they're just "however many bottles were sold today"
   * reflected back with the wrong sign. Creating a Sheet Discrepancy Case
   * from that on every single close would be noise, not a finding. Used ONLY
   * for the discrepancy-case call at close time — the real `reconciliation`
   * object (cashExpected, audit log) is untouched; the CASH discrepancy type
   * still applies (a genuine counter-cash reconciliation, same as ROUTE).
   */
  private static discrepancyInputFor(kind: DailySheetKind, reconciliation: ReturnType<typeof buildReconciliationPure>) {
    if (kind !== DailySheetKind.WALK_IN) return reconciliation;
    return {
      ...reconciliation,
      bottles: { ...reconciliation.bottles, discrepancy: 0 },
      empties: { ...reconciliation.empties, discrepancy: 0 },
    };
  }

  // Fetch sheet with pricing data needed for reconciliation
  private async fetchSheetForReconciliation(vendorId: string, sheetId: string) {
    return this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      include: {
        items: {
          include: {
            customer: {
              select: {
                paymentType: true,
                customPrices: { select: { productId: true, customPrice: true } },
              },
            },
            product: { select: { basePrice: true } },
          },
        },
        expenses: {
          select: { amount: true, paidFromCash: true },
        },
        crewCashDistributions: {
          select: { amount: true, paidFromCash: true },
        },
        // Advances paid from the van's cash reduce the hand-in too (buildReconciliation).
        sheetAdvances: {
          where: { status: 'ACTIVE' },
          select: { amount: true },
        },
      },
    });
  }

  async getReconciliationPreview(vendorId: string, sheetId: string) {
    const sheet = await this.fetchSheetForReconciliation(vendorId, sheetId);
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    return this.buildReconciliation(sheet);
  }

  /**
   * Shared pre-close validation for both the direct Staff/Admin close and the
   * Driver/Salesman self-close request (Soft Close, Amendment R9): sheet
   * exists, not already closed, no active trip, no PENDING items, and — new
   * with this feature — an END vehicle check has been recorded (mirrors the
   * START check gate on trip start, vehicle-check.service.ts's
   * assertTripStartClear). NOTE (2026-08-25): unlike the trip-start gate,
   * this no longer also requires the END check's critical failure to be
   * acknowledged — see assertTripEndClear's docstring for why.
   */
  private async assertSheetCloseable(
    vendorId: string,
    sheetId: string,
    opts?: { skipPending?: boolean; skipVehicleCheck?: boolean },
  ) {
    const sheet = await this.fetchSheetForReconciliation(vendorId, sheetId);
    if (!sheet) {
      throw new NotFoundException('Daily sheet not found');
    }
    if (sheet.isClosed) {
      throw new ConflictException('Sheet is already closed');
    }

    const openTrip = await this.prisma.dailySheetLoad.findFirst({
      where: { dailySheetId: sheetId, endedAt: null },
    });
    if (openTrip) {
      throw new ConflictException('Cannot close sheet while a trip is still active. Driver must check in first.');
    }

    const pendingItems = (sheet.items as any[]).filter(
      (item) => item.status === DeliveryStatus.PENDING,
    );
    if (!opts?.skipPending && pendingItems.length > 0) {
      throw new BadRequestException(
        `Cannot close sheet: ${pendingItems.length} item(s) are still PENDING`,
      );
    }

    // WALK_IN sheets have no van/trip/vehicle-check infrastructure at all
    // (docs/features/walk-in-delivery.md §3-4) — the end-of-day vehicle
    // check this gate requires is never recorded for one, so it would
    // otherwise be permanently unclosable.
    if (!opts?.skipVehicleCheck && (sheet as unknown as { kind: DailySheetKind }).kind !== DailySheetKind.WALK_IN) {
      await this.vehicleCheck.assertTripEndClear(vendorId, sheetId);
    }

    return sheet;
  }

  /** Direct Staff/Admin close — unchanged trigger, skips the request/approve
   * review cycle entirely and lands straight on closureStatus=APPROVED. */
  /**
   * Van Cash Ledger hook #2 sync for the closed-sheet DELIVERY retroactive
   * tools (Void Delivery / Edit Closed-Sheet Delivery / Correction Entry).
   * Mirrors ExpenseService.syncVanCashLedgerForClosedSheet exactly — reloads
   * the sheet with SHEET_CASH_RELOAD_INCLUDE inside the caller's own
   * transaction (so it sees the just-applied ledger/item change) and hands
   * the freshly recomputed net figure to handlePostCloseCorrection. Without
   * this, the office's Cash Ledger approval entry stays frozen at whatever
   * `cashExpected` was at close time, silently diverging from the sheet's
   * true reconciliation the moment a delivery is corrected/voided/added.
   */
  private async syncVanCashLedgerForClosedSheet(tx: Prisma.TransactionClient, vendorId: string, dailySheetId: string) {
    const sheet = await tx.dailySheet.findUnique({
      where: { id: dailySheetId },
      include: SHEET_CASH_RELOAD_INCLUDE,
    });
    if (!sheet) return;
    const resolved = resolveSheetCash(sheet as unknown as Record<string, unknown>);
    await this.vanCashLedger.handlePostCloseCorrection(tx, vendorId, dailySheetId, resolved.cashExpected);
  }

  /**
   * The driver's TOTAL physical hand-in minus the deposit cash collected at this
   * sheet's stops = the revenue part the sheet's cash figures are about. A driver
   * who hands in less than the deposit cash alone leaves 0 revenue handed in (the
   * whole shortfall then shows on the revenue side, never a negative figure).
   * Identical to `actualCashHandedIn` when no deposit cash was collected.
   */
  private revenuePartOfHandIn(sheet: { items?: any[] }, actualCashHandedIn: number): number {
    const deposit = sheetDepositCash(sheet);
    if (deposit <= 0) return actualCashHandedIn;
    return Math.max(0, Math.round((actualCashHandedIn - deposit) * 100) / 100);
  }

  async closeSheet(
    vendorId: string,
    sheetId: string,
    actorId: string,
    actorRole: UserRole,
    actualCashHandedIn: number,
    // Stale-sheet force close (admin tool): waives the PENDING-items and END
    // vehicle-check gates, cancels the PENDING stops inside the close
    // transaction, and accepts the bottle/empty counts as recorded.
    force?: { reason: string },
  ) {
    const sheet = await this.assertSheetCloseable(
      vendorId,
      sheetId,
      force ? { skipPending: true, skipVehicleCheck: true } : undefined,
    );
    // Cash is no longer accumulated per-trip check-in (see checkinLoad) — it's
    // this single actual figure the driver reports at close time. Overlay it
    // onto the in-memory sheet BEFORE building the reconciliation so
    // driver.handedIn/discrepancy (and therefore Sheet Discrepancy Case
    // creation below) reflect it, not the sheet's stale/zero DB value.
    // Customer Deposits: `actualCashHandedIn` is the driver's TOTAL physical
    // hand-in, which includes any deposit cash collected at the stops. Only the
    // revenue part is persisted as `cashCollected` (it feeds Analytics'
    // "Collected Cash" and the revenue-vs-expected discrepancy, and a deposit is
    // a liability, not revenue). The deposit part is recognized in the Cash
    // Ledger when this sheet's handover is approved.
    const revenueHandedIn = this.revenuePartOfHandIn(sheet, actualCashHandedIn);
    sheet.cashCollected = revenueHandedIn;
    const reconciliation = this.buildReconciliation(sheet);

    // The isClosed flip, the Crew Cash → Payroll Ledger sync sweep, and Sheet
    // Discrepancy Case creation all share one transaction so a sheet can
    // never end up closed with either only partially applied — everything
    // commits or everything rolls back together.
    const { closed, crewCashSync, discrepancySummary, cancelledPendingCount } = await this.prisma.$transaction(async (tx) => {
      // Force close only: a PENDING stop never happened (no ledger effect), so it is
      // simply CANCELLED. Recorded stops (COMPLETED / EMPTY_ONLY / ...) are untouched.
      let cancelledPending = 0;
      if (force) {
        const cancelled = await tx.dailySheetItem.updateMany({
          where: { dailySheetId: sheetId, status: DeliveryStatus.PENDING },
          data: { status: DeliveryStatus.CANCELLED },
        });
        cancelledPending = cancelled.count;
      }

      const closedSheet = await tx.dailySheet.update({
        where: { id: sheetId },
        data: {
          isClosed: true,
          cashCollected: revenueHandedIn,
          cashExpected: reconciliation.driver.netToHandIn,
          closureStatus: 'APPROVED',
          closureApprovedAt: new Date(),
          closureApprovedById: actorId,
        },
      });

      const sync = await this.crewCashDistribution.syncSheetToLedger(tx, vendorId, sheetId, actorId, actorRole);

      // Van Cash Ledger (owner-requested 2026-09-09; ROUTE + WALK_IN treated
      // identically since 2026-09-11 — the client denied auto-approving
      // WALK_IN handovers): the cash this sheet collected becomes a PENDING
      // handover in the same transaction as the crew-cash sync above — a
      // sheet can never end up closed with its cash handover only partially
      // created.
      await this.vanCashLedger.createHandoverForClosedSheet(tx, vendorId, sheetId, actorId);

      const discrepancies = await this.discrepancyCases.createCasesForSheet(
        tx,
        vendorId,
        { id: sheetId, salesmanId: sheet.salesmanId },
        // Force close has no real load/trip to compare against, so the stock
        // (bottle/empty) counts are accepted as recorded — same treatment WALK_IN gets.
        DailySheetService.discrepancyInputFor(
          force ? DailySheetKind.WALK_IN : (sheet as unknown as { kind: DailySheetKind }).kind,
          reconciliation,
        ),
        actorId,
        actorRole,
      );

      return {
        closed: closedSheet,
        crewCashSync: sync,
        discrepancySummary: discrepancies,
        cancelledPendingCount: cancelledPending,
      };
    });

    await this.audit.log({
      vendorId,
      action: 'CLOSE',
      entity: 'DailySheet',
      entityId: sheetId,
      changes: {
        after: {
          bottleDiscrepancy: reconciliation.bottles.discrepancy,
          driverCashDiscrepancy: reconciliation.driver.discrepancy,
          emptyDiscrepancy: reconciliation.empties.discrepancy,
        },
      },
    });

    const sheetDate = sheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
    ]);

    return {
      sheet: closed,
      reconciliation,
      syncedCrewCashCount: crewCashSync.synced,
      skippedPendingApprovalCount: crewCashSync.skippedPendingApproval,
      discrepancyCasesCreated: discrepancySummary.createdCount,
      cancelledPendingCount,
    };
  }

  /**
   * Stale-sheet force close (admin tool, 2026-10-01 owner request).
   *
   * For an OPEN sheet from a PREVIOUS day that was never closed through the
   * normal flow (ad-hoc / walk-in entries recorded, no trip, no vehicle check,
   * a few stops left PENDING). Reuses closeSheet() end to end — crew-cash sync,
   * the PENDING Cash Ledger handover, cash discrepancy case — and only waives
   * what cannot be satisfied after the fact:
   *   - PENDING stops are CANCELLED (they never happened; no ledger effect)
   *   - the END vehicle check is waived (no odometer is fabricated)
   *   - bottle/empty counts are accepted as recorded (no stock discrepancy case)
   * Recorded stops are never touched. Cash defaults to the sheet's expected
   * hand-in (zero discrepancy); an explicit amount creates a normal cash case.
   */
  private assertForceCloseEligible(sheet: { isClosed: boolean; date: Date }) {
    if (sheet.isClosed) {
      throw new ConflictException('Sheet is already closed');
    }
    if (vendorDateString(sheet.date) >= vendorDateString(new Date())) {
      throw new BadRequestException(
        "Only sheets from a previous day can be force-closed. Use the normal Close for today's sheet.",
      );
    }
  }

  async getForceClosePreview(vendorId: string, sheetId: string) {
    const sheet = await this.fetchSheetForReconciliation(vendorId, sheetId);
    if (!sheet) throw new NotFoundException('Daily sheet not found');

    const [meta, openTrip, endCheck] = await Promise.all([
      this.prisma.dailySheet.findUnique({
        where: { id: sheetId },
        select: { van: { select: { plateNumber: true } }, salesman: { select: { name: true } } },
      }),
      this.prisma.dailySheetLoad.findFirst({ where: { dailySheetId: sheetId, endedAt: null }, select: { id: true } }),
      this.prisma.vehicleDailyCheck.findUnique({
        where: { dailySheetId_checkType: { dailySheetId: sheetId, checkType: 'END' } },
        select: { id: true },
      }),
    ]);

    const kind = (sheet as unknown as { kind: DailySheetKind }).kind;
    const reconciliation = this.buildReconciliation(sheet);
    const items = sheet.items as any[];

    let ineligibleReason: string | null = null;
    if (sheet.isClosed) ineligibleReason = 'Sheet is already closed';
    else if (vendorDateString(sheet.date) >= vendorDateString(new Date()))
      ineligibleReason = "Only sheets from a previous day can be force-closed";
    else if (openTrip) ineligibleReason = 'A trip is still active on this sheet — it must be checked in first';

    return {
      sheetId,
      date: sheet.date.toISOString(),
      kind,
      vanPlateNumber: meta?.van?.plateNumber ?? null,
      salesmanName: meta?.salesman?.name ?? null,
      eligible: ineligibleReason === null,
      ineligibleReason,
      pendingCount: items.filter((i) => i.status === DeliveryStatus.PENDING).length,
      recordedCount: items.filter(
        (i) => i.status === DeliveryStatus.COMPLETED || i.status === DeliveryStatus.EMPTY_ONLY,
      ).length,
      bottles: {
        delivered: reconciliation.bottles.delivered,
        filledReceived: reconciliation.bottles.receivedFromCustomers,
        emptiesCollected: reconciliation.empties.collectedFromCustomers,
      },
      cash: {
        deliveryCashRecorded: reconciliation.driver.shouldHandIn,
        vanExpenses: reconciliation.driver.expensePaidFromCash,
        crewCash: reconciliation.driver.crewCashPaidFromCash,
        expectedHandIn: reconciliation.driver.totalToHandIn,
      },
      vehicleCheck: { required: kind !== DailySheetKind.WALK_IN, endCheckRecorded: !!endCheck },
    };
  }

  async forceCloseSheet(user: AuthUser, sheetId: string, dto: { reason: string; actualCashHandedIn?: number }) {
    const vendorId = user.vendorId;
    const sheet = await this.fetchSheetForReconciliation(vendorId, sheetId);
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    this.assertForceCloseEligible(sheet);

    const kind = (sheet as unknown as { kind: DailySheetKind }).kind;
    const endCheck = await this.prisma.vehicleDailyCheck.findUnique({
      where: { dailySheetId_checkType: { dailySheetId: sheetId, checkType: 'END' } },
      select: { id: true },
    });
    const expectedHandIn = this.buildReconciliation(sheet).driver.totalToHandIn;
    const actualCashHandedIn = dto.actualCashHandedIn ?? expectedHandIn;

    const result = await this.closeSheet(
      vendorId,
      sheetId,
      user.userId,
      user.role as UserRole,
      actualCashHandedIn,
      { reason: dto.reason },
    );

    await this.audit.log({
      vendorId,
      action: 'FORCE_CLOSE',
      entity: 'DailySheet',
      entityId: sheetId,
      changes: {
        after: {
          reason: dto.reason,
          cancelledPendingCount: result.cancelledPendingCount,
          expectedHandIn,
          actualCashHandedIn,
          vehicleCheckWaived: kind !== DailySheetKind.WALK_IN && !endCheck,
          stockDiscrepancyAccepted: true,
        },
      },
    });

    return result;
  }

  async forceCloseBulk(user: AuthUser, sheetIds: string[], reason: string) {
    const results: Array<{ sheetId: string; ok: boolean; cancelledPendingCount?: number; error?: string }> = [];
    // Sequential on purpose — each close is its own transaction and posts to the
    // Cash Ledger / payroll sync, so one failure must not affect the others.
    for (const sheetId of sheetIds) {
      try {
        const r = await this.forceCloseSheet(user, sheetId, { reason });
        results.push({ sheetId, ok: true, cancelledPendingCount: r.cancelledPendingCount });
      } catch (e) {
        results.push({ sheetId, ok: false, error: (e as Error).message || 'Failed to close' });
      }
    }
    const closed = results.filter((r) => r.ok).length;
    return { total: results.length, closed, failed: results.length - closed, results };
  }

  /**
   * Soft Close (Amendment R9): Driver/Salesman closes their own sheet.
   * Locks the sheet exactly like closeSheet (isClosed=true — every existing
   * `if (sheet.isClosed)` edit-lock across the app applies immediately), but
   * deliberately does NOT run the Crew Cash → Payroll Ledger sync or create
   * Sheet Discrepancy Cases yet — those are financial-commit steps deferred
   * to approveClose so a driver's numbers are never posted to the ledger
   * without a Staff/Admin having looked at them first.
   */
  async requestClose(vendorId: string, sheetId: string, actorId: string, actualCashHandedIn: number) {
    const sheet = await this.assertSheetCloseable(vendorId, sheetId);
    // Same overlay as closeSheet — see comment there. approveClose re-fetches
    // the sheet from the DB afterwards, so it naturally picks up this value.
    const revenueHandedIn = this.revenuePartOfHandIn(sheet, actualCashHandedIn);
    sheet.cashCollected = revenueHandedIn;
    const reconciliation = this.buildReconciliation(sheet);

    const updated = await this.prisma.dailySheet.update({
      where: { id: sheetId },
      data: {
        isClosed: true,
        cashCollected: revenueHandedIn,
        cashExpected: reconciliation.driver.netToHandIn,
        closureStatus: 'PENDING_APPROVAL',
        closureRequestedAt: new Date(),
        closureRequestedById: actorId,
      },
    });

    await this.audit.log({
      vendorId,
      action: 'REQUEST_CLOSE',
      entity: 'DailySheet',
      entityId: sheetId,
      changes: {
        after: {
          bottleDiscrepancy: reconciliation.bottles.discrepancy,
          driverCashDiscrepancy: reconciliation.driver.discrepancy,
          emptyDiscrepancy: reconciliation.empties.discrepancy,
        },
      },
    });

    const sheetDate = sheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
    ]);

    return { sheet: updated, reconciliation };
  }

  /**
   * Soft Close (Amendment R9): Staff/Admin approves a Driver/Salesman's
   * close request — runs the exact same Crew Cash sync + Discrepancy Case
   * creation transaction that closeSheet runs directly, just deferred to
   * this explicit review step.
   */
  async approveClose(vendorId: string, sheetId: string, actorId: string, actorRole: UserRole) {
    const sheet = await this.fetchSheetForReconciliation(vendorId, sheetId);
    if (!sheet) {
      throw new NotFoundException('Daily sheet not found');
    }
    if (sheet.closureStatus !== 'PENDING_APPROVAL') {
      throw new ConflictException('This sheet has no pending close request to approve.');
    }

    const reconciliation = this.buildReconciliation(sheet);

    const { closed, crewCashSync, discrepancySummary } = await this.prisma.$transaction(async (tx) => {
      const closedSheet = await tx.dailySheet.update({
        where: { id: sheetId },
        data: {
          cashExpected: reconciliation.driver.netToHandIn,
          closureStatus: 'APPROVED',
          closureApprovedAt: new Date(),
          closureApprovedById: actorId,
        },
      });

      const sync = await this.crewCashDistribution.syncSheetToLedger(tx, vendorId, sheetId, actorId, actorRole);

      // Van Cash Ledger (owner-requested 2026-09-09) — same placement as
      // closeSheet() above: deferred to this explicit review step for a
      // Soft-Closed sheet, same as the crew-cash sync it sits beside.
      await this.vanCashLedger.createHandoverForClosedSheet(tx, vendorId, sheetId, actorId);

      const discrepancies = await this.discrepancyCases.createCasesForSheet(
        tx,
        vendorId,
        { id: sheetId, salesmanId: sheet.salesmanId },
        DailySheetService.discrepancyInputFor((sheet as unknown as { kind: DailySheetKind }).kind, reconciliation),
        actorId,
        actorRole,
      );

      return { closed: closedSheet, crewCashSync: sync, discrepancySummary: discrepancies };
    });

    await this.audit.log({
      vendorId,
      action: 'APPROVE_CLOSE',
      entity: 'DailySheet',
      entityId: sheetId,
      changes: {
        after: {
          bottleDiscrepancy: reconciliation.bottles.discrepancy,
          driverCashDiscrepancy: reconciliation.driver.discrepancy,
          emptyDiscrepancy: reconciliation.empties.discrepancy,
        },
      },
    });

    const sheetDate = sheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
      this.cache.invalidateAnalytics(vendorId),
    ]);

    return {
      sheet: closed,
      reconciliation,
      syncedCrewCashCount: crewCashSync.synced,
      skippedPendingApprovalCount: crewCashSync.skippedPendingApproval,
      discrepancyCasesCreated: discrepancySummary.createdCount,
    };
  }

  /**
   * Soft Close (Amendment R9): Staff/Admin rejects a Driver/Salesman's close
   * request — reopens the sheet (isClosed=false) so the requester can fix
   * whatever was wrong and resubmit. No financial data was ever committed
   * (approveClose never ran), so there's nothing to reverse.
   */
  async rejectClose(vendorId: string, sheetId: string, actorId: string, dto: { reason: string }) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      select: { id: true, date: true, closureStatus: true },
    });
    if (!sheet) {
      throw new NotFoundException('Daily sheet not found');
    }
    if (sheet.closureStatus !== 'PENDING_APPROVAL') {
      throw new ConflictException('This sheet has no pending close request to reject.');
    }

    const updated = await this.prisma.dailySheet.update({
      where: { id: sheetId },
      data: {
        isClosed: false,
        closureStatus: 'REJECTED',
        closureRejectedAt: new Date(),
        closureRejectedById: actorId,
        closureRejectionReason: dto.reason,
      },
    });

    await this.audit.log({
      vendorId,
      action: 'REJECT_CLOSE',
      entity: 'DailySheet',
      entityId: sheetId,
      changes: { after: { reason: dto.reason } },
    });

    const sheetDate = sheet.date.toISOString().slice(0, 10);
    await Promise.all([
      this.cache.invalidateDailyDashboard(vendorId, sheetDate),
      this.cache.invalidateOverview(vendorId),
    ]);

    return updated;
  }

  async swapAssignment(vendorId: string, sheetId: string, dto: SwapDriverDto) {
    if (!dto.driverId && !dto.vanId && !dto.crew) {
      throw new UnprocessableEntityException(
        'Provide at least one of: driverId, vanId, crew',
      );
    }

    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (sheet.isClosed) throw new ConflictException('Cannot update a closed sheet');

    const updateData: any = {};

    if (dto.vanId) {
      const van = await this.prisma.van.findFirst({
        where: { id: dto.vanId, vendorId },
      });
      if (!van) throw new NotFoundException('Van not found');
      updateData.vanId = dto.vanId;

      // If only van is changing (no explicit driver given), auto-assign the
      // van's day driver (default salesman takes priority over default driver)
      if (!dto.driverId) {
        const effectiveDriverId = resolveEffectiveDriverId(van);
        if (effectiveDriverId) updateData.driverId = effectiveDriverId;
      }
    }

    if (dto.driverId) {
      await validateDriverAssignment(this.prisma, vendorId, dto.driverId);
      updateData.driverId = dto.driverId;
    }

    const finalDriverId = updateData.driverId ?? sheet.driverId;

    // The salesman lives on DailySheet.salesmanId (always set); DailySheetCrew
    // holds the loaders only. A crew payload naming no salesman means "no
    // separate salesman" → the driver is the salesman. Without a crew payload the
    // salesman is kept, except that a salesman who WAS the driver follows a
    // driver change.
    const split = dto.crew ? splitSalesmanFromCrew(dto.crew) : null;
    let finalSalesmanId = sheet.salesmanId;
    if (split) {
      finalSalesmanId = split.salesmanId ?? finalDriverId;
    } else if (updateData.driverId && sheet.salesmanId === sheet.driverId) {
      finalSalesmanId = updateData.driverId;
    }
    if (finalSalesmanId !== sheet.salesmanId) {
      await validateSalesmanAssignment(this.prisma, vendorId, finalSalesmanId);
      updateData.salesmanId = finalSalesmanId;
    }
    if (split) {
      await validateSupportCrew(this.prisma, vendorId, split.loaders, [finalDriverId, finalSalesmanId]);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (split) {
        await tx.dailySheetCrew.deleteMany({ where: { dailySheetId: sheetId } });
        if (split.loaders.length > 0) {
          await tx.dailySheetCrew.createMany({
            data: split.loaders.map((m) => ({ dailySheetId: sheetId, userId: m.userId, role: m.role })),
          });
        }
      } else if (updateData.driverId || updateData.salesmanId) {
        // New driver / salesman may have been a loader — remove the duplicate
        await tx.dailySheetCrew.deleteMany({
          where: { dailySheetId: sheetId, userId: { in: [finalDriverId, finalSalesmanId] } },
        });
      }

      // Keep the Communication Center's denormalized inbox context in sync
      // (LOCKED §5.6). Display/filter data only — driver access checks always
      // resolve the sheet's current driver, never these columns.
      if (updateData.salesmanId || updateData.vanId) {
        await tx.conversation.updateMany({
          where: { dailySheetId: sheetId },
          data: {
            ...(updateData.salesmanId ? { salesmanId: updateData.salesmanId } : {}),
            ...(updateData.vanId ? { vanId: updateData.vanId } : {}),
          },
        });
      }

      // Any assignment change invalidates the previous confirmation — the
      // updated crew must be explicitly re-confirmed before trips start.
      return tx.dailySheet.update({
        where: { id: sheetId },
        data: {
          ...updateData,
          crewConfirmed: false,
          crewConfirmedAt: null,
          crewConfirmedById: null,
        },
        include: {
          driver: { select: { id: true, name: true } },
          salesman: { select: { id: true, name: true } },
          van: { select: { id: true, plateNumber: true } },
          route: { select: { id: true, name: true } },
          crew: { include: { user: { select: { id: true, name: true, role: true } } } },
        },
      });
    });

    await this.audit.log({
      vendorId,
      action: 'SWAP_ASSIGNMENT',
      entity: 'DailySheet',
      entityId: sheetId,
      changes: {
        after: {
          ...updateData,
          ...(dto.crew ? { crew: dto.crew } : {}),
          crewConfirmed: false,
        },
      },
    });

    return updated;
  }

  /**
   * Confirms the sheet's crew for the day. Trips cannot start until the crew
   * is confirmed; any later crew/driver change resets the confirmation.
   *
   * Staff Attendance & Wage Types — Phase 1: this now also captures a PRESENT
   * attendance row for every roster member (driver + DailySheetCrew), inside
   * the same transaction as the `crewConfirmed` flip.
   * `StaffAttendanceService.captureForConfirmedCrew` is idempotent and
   * reconciling, so it runs on the idempotent re-confirm path too (e.g. after a
   * swap-assignment reset `crewConfirmed`), and never overwrites a manually-
   * marked day. The external contract is unchanged: same 404 / 409, same
   * response shape, and the CONFIRM_CREW audit row is still written only on the
   * first (state-changing) confirmation.
   *
   * Phase 2: `absentUserIds` (optional) records those roster members as ABSENT
   * for the day instead of PRESENT — operational only, no ledger entry (the
   * crew-confirm flow has no amount input; the deduction is a separate step via
   * `POST /payroll/attendance/mark`). An id not on the roster is ignored.
   */
  async confirmCrew(vendorId: string, sheetId: string, user: AuthUser, absentUserIds?: string[]) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (sheet.isClosed) throw new ConflictException('Cannot confirm crew on a closed sheet');

    const crewInclude = {
      driver: { select: { id: true, name: true } },
      salesman: { select: { id: true, name: true } },
      crew: { include: { user: { select: { id: true, name: true, role: true } } } },
      crewConfirmedBy: { select: { id: true, name: true } },
    };

    const wasAlreadyConfirmed = sheet.crewConfirmed;

    const updated = await this.prisma.$transaction(async (tx) => {
      // On the idempotent path, re-read (with the same include) without
      // overwriting the original confirmer; otherwise flip the flag.
      const sheetRow = wasAlreadyConfirmed
        ? await tx.dailySheet.findUniqueOrThrow({ where: { id: sheetId }, include: crewInclude })
        : await tx.dailySheet.update({
            where: { id: sheetId },
            data: {
              crewConfirmed: true,
              crewConfirmedAt: new Date(),
              crewConfirmedById: user.userId,
            },
            include: crewInclude,
          });

      await this.staffAttendance.captureForConfirmedCrew(
        tx,
        vendorId,
        {
          id: sheetRow.id,
          kind: sheetRow.kind,
          date: sheetRow.date,
          driverId: sheetRow.driverId,
          salesmanId: sheetRow.salesmanId,
          crew: sheetRow.crew.map((c) => ({ userId: c.userId, role: c.role })),
        },
        user.userId,
        absentUserIds,
      );

      return sheetRow;
    });

    if (!wasAlreadyConfirmed) {
      await this.audit.log({
        vendorId,
        action: 'CONFIRM_CREW',
        entity: 'DailySheet',
        entityId: sheetId,
        changes: {
          after: {
            crewConfirmed: true,
            crewConfirmedBy: user.userId,
            driverId: updated.driverId,
            salesmanId: updated.salesmanId,
            crew: updated.crew.map((c) => ({ userId: c.userId, role: c.role })),
          },
        },
      });
    }

    return updated;
  }

  private static readonly MOVE_ELIGIBLE_STATUSES: DeliveryStatus[] = [
    'PENDING',
    'NOT_AVAILABLE',
    'RESCHEDULED',
  ];

  /**
   * Move one or more customers' pending/failed deliveries to a different
   * van's sheet (same date or a future date). This is an in-place mutation
   * of the existing DailySheetItem row (dailySheetId/sequence/status) — not
   * a copy-and-cancel — because DeliveryIssue/DamageCase/ConversationMessage
   * all reference the item by id, and analytics.service.ts's getDeliveries
   * counts CANCELLED as a missed delivery, which a cancelled-source-item
   * design would have permanently miscounted for moved customers.
   */
  async moveDeliveryItems(user: AuthUser, dto: MoveDeliveryItemsDto) {
    const vendorId = user.vendorId;

    const items = await this.prisma.dailySheetItem.findMany({
      where: { id: { in: dto.itemIds } },
      include: {
        dailySheet: {
          select: { id: true, vendorId: true, vanId: true, date: true, isClosed: true },
        },
        customer: { select: { id: true, name: true } },
      },
    });

    if (items.length !== dto.itemIds.length) {
      throw new NotFoundException('One or more delivery items not found');
    }
    for (const item of items) {
      if (item.dailySheet.vendorId !== vendorId) {
        throw new NotFoundException('One or more delivery items not found');
      }
    }
    for (const item of items) {
      if (!DailySheetService.MOVE_ELIGIBLE_STATUSES.includes(item.status)) {
        throw new ConflictException(
          `${item.customer.name}'s delivery is ${item.status} and cannot be moved`,
        );
      }
    }

    const destinationDate = new Date(dto.destinationDate);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    if (destinationDate < todayStart) {
      throw new BadRequestException('Cannot move to a past date');
    }

    const destinationVan = await this.prisma.van.findFirst({
      where: { id: dto.destinationVanId, vendorId, isActive: true },
    });
    if (!destinationVan) {
      throw new NotFoundException('Destination van not found');
    }

    const startOfDestDay = new Date(destinationDate);
    startOfDestDay.setHours(0, 0, 0, 0);
    const endOfDestDay = new Date(destinationDate);
    endOfDestDay.setHours(23, 59, 59, 999);

    for (const item of items) {
      const sameVan = item.dailySheet.vanId === dto.destinationVanId;
      const sameDay = item.dailySheet.date >= startOfDestDay && item.dailySheet.date <= endOfDestDay;
      if (sameVan && sameDay) {
        throw new ConflictException(
          `${item.customer.name} is already on this van's sheet for this date`,
        );
      }
    }

    return this.prisma.$transaction((tx) =>
      this.moveItemsToDestinationTx(tx, user, {
        items,
        destinationVanId: dto.destinationVanId,
        destinationDate: dto.destinationDate,
        meta: { reason: dto.reason, note: dto.note?.trim() || undefined },
      }),
    );
  }

  /**
   * Shared in-transaction core of every move flow (single/bulk move AND Van
   * Breakdown reassign): get-or-create the destination sheet, reject a closed
   * destination / duplicate customer+product, then update each item IN PLACE
   * and write its move-log + audit rows. Behaviour is the original
   * moveDeliveryItems transaction body, unchanged â€” `meta` only adds the
   * optional reason/note/batchId columns (omitted when unset so a plain move
   * writes the exact same rows as before).
   */
  private async moveItemsToDestinationTx(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    args: {
      items: Array<{
        id: string;
        dailySheetId: string;
        customerId: string;
        sequence: number;
        status: DeliveryStatus;
        dailySheet: { vanId: string; date: Date };
      }>;
      destinationVanId: string;
      destinationDate: string;
      meta?: { reason?: MoveReason; note?: string; batchId?: string };
    },
  ) {
    const vendorId = user.vendorId;
    const { items, meta } = args;
    const destinationDate = new Date(args.destinationDate);
    const startOfDestDay = new Date(destinationDate);
    startOfDestDay.setHours(0, 0, 0, 0);
    const endOfDestDay = new Date(destinationDate);
    endOfDestDay.setHours(23, 59, 59, 999);

    let ensured: { sheet: { id: string; isClosed: boolean }; createdNewSheet: boolean };
    try {
      ensured = await this.ensureSheetForVanDate(tx, vendorId, args.destinationVanId, args.destinationDate);
    } catch (err) {
      // Lost a concurrent race to create the same (vendorId, vanId, date) sheet â€”
      // the other transaction already committed it; fetch and use that one instead.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const existing = await tx.dailySheet.findFirst({
          where: { vendorId, vanId: args.destinationVanId, date: { gte: startOfDestDay, lte: endOfDestDay } },
        });
        if (!existing) throw err;
        ensured = { sheet: existing, createdNewSheet: false };
      } else {
        throw err;
      }
    }

    if (ensured.sheet.isClosed) {
      throw new ConflictException('Cannot move to a closed sheet');
    }

    const destinationSheetId = ensured.sheet.id;

    const existingDestItems = await tx.dailySheetItem.findMany({
      where: {
        dailySheetId: destinationSheetId,
        status: { not: 'CANCELLED' },
        OR: items.map((i: any) => ({ customerId: i.customerId, productId: i.productId })),
      },
      select: { customerId: true, customer: { select: { name: true } } },
    });
    if (existingDestItems.length > 0) {
      const names = existingDestItems.map((i) => i.customer.name).join(', ');
      throw new ConflictException(
        `${names} already ${existingDestItems.length > 1 ? 'have' : 'has'} an active delivery on the destination sheet`,
      );
    }

    const maxSeq = await tx.dailySheetItem.aggregate({
      where: { dailySheetId: destinationSheetId },
      _max: { sequence: true },
    });
    let nextSequence = (maxSeq._max.sequence ?? 0) + 1;

    for (const item of items) {
      const before = {
        dailySheetId: item.dailySheetId,
        vanId: item.dailySheet.vanId,
        date: item.dailySheet.date,
        sequence: item.sequence,
        status: item.status,
      };

      const updated = await tx.dailySheetItem.update({
        where: { id: item.id },
        data: { dailySheetId: destinationSheetId, sequence: nextSequence, status: 'PENDING' },
      });
      nextSequence++;

      // Customer Move/Transfer footprint â€” the queryable counterpart to the
      // AuditLog entry below. AuditLog stays (existing history-dialog reads
      // it by entityId), but this is what lets the SOURCE sheet answer "who
      // got moved out of me" without parsing changes JSON, and the
      // destination answer "who got moved into me" the same way. One row
      // per hop â€” item.id stays stable across moves, so a second move later
      // just adds another row (full lineage, not overwritten).
      await tx.deliveryItemMoveLog.create({
        data: {
          vendorId,
          itemId: item.id,
          customerId: item.customerId,
          fromSheetId: item.dailySheetId,
          toSheetId: destinationSheetId,
          movedById: user.userId,
          ...(meta?.reason ? { reason: meta.reason } : {}),
          ...(meta?.note ? { note: meta.note } : {}),
          ...(meta?.batchId ? { batchId: meta.batchId } : {}),
        },
      });

      await this.audit.log({
        vendorId,
        userId: user.userId,
        userName: user.name,
        action: 'CUSTOMER_DELIVERY_MOVED',
        entity: 'DailySheetItem',
        entityId: item.id,
        changes: {
          before,
          after: {
            dailySheetId: destinationSheetId,
            vanId: args.destinationVanId,
            date: args.destinationDate,
            sequence: updated.sequence,
            status: updated.status,
            ...(meta?.reason ? { reason: meta.reason } : {}),
            ...(meta?.batchId ? { batchId: meta.batchId } : {}),
          },
          ...(meta?.note ? { reason: meta.note } : {}),
        },
      });
    }

    // Conversations move with their items â€” re-sync the denormalized inbox
    // context (sheet/van/driver/date) to the destination sheet (LOCKED Â§5.6
    // consistency rule; display/filter data only, never authorization).
    const destSheet = await tx.dailySheet.findUniqueOrThrow({
      where: { id: destinationSheetId },
      select: { vanId: true, salesmanId: true, date: true },
    });
    await tx.conversation.updateMany({
      where: { dailySheetItemId: { in: items.map((i) => i.id) } },
      data: {
        dailySheetId: destinationSheetId,
        vanId: destSheet.vanId,
        salesmanId: destSheet.salesmanId,
        deliveryDate: destSheet.date,
      },
    });

    return {
      destinationSheetId,
      createdNewSheet: ensured.createdNewSheet,
      movedCount: items.length,
    };
  }

  /**
   * Van Breakdown / Reassign Remaining (docs/features/van-breakdown-reassign.md).
   * Moves the still-open stops of ONE sheet to one or more other vans in a
   * single all-or-nothing transaction. One group = "everything to one van",
   * several groups = split. Reuses the in-place move core above, so the
   * customer-level guarantees (no CANCELLED miscount, conversations follow,
   * move log + audit per item) are identical to a plain move. The only new
   * columns written are reason / note / batchId on the move log.
   */
  async reassignRemaining(user: AuthUser, sheetId: string, dto: ReassignRemainingDto) {
    const vendorId = user.vendorId;

    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      select: { id: true, vanId: true, date: true, isClosed: true, kind: true },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (sheet.kind === DailySheetKind.WALK_IN) {
      throw new BadRequestException('Walk-in sheets have no route to reassign');
    }
    if (sheet.isClosed) {
      throw new ConflictException('This sheet is closed â€” remaining stops cannot be reassigned');
    }

    const destinationDate = new Date(dto.destinationDate);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    if (destinationDate < todayStart) {
      throw new BadRequestException('Cannot move to a past date');
    }
    const startOfDestDay = new Date(destinationDate);
    startOfDestDay.setHours(0, 0, 0, 0);
    const endOfDestDay = new Date(destinationDate);
    endOfDestDay.setHours(23, 59, 59, 999);
    const sameDayAsSource = sheet.date >= startOfDestDay && sheet.date <= endOfDestDay;

    const vanIds = dto.groups.map((g) => g.destinationVanId);
    if (new Set(vanIds).size !== vanIds.length) {
      throw new BadRequestException('Each destination van may appear only once');
    }
    if (sameDayAsSource && vanIds.includes(sheet.vanId)) {
      throw new ConflictException("Cannot reassign onto this sheet's own van for the same date");
    }
    const allItemIds = dto.groups.flatMap((g) => g.itemIds);
    if (new Set(allItemIds).size !== allItemIds.length) {
      throw new BadRequestException('A delivery cannot be assigned to more than one van');
    }

    const items = await this.prisma.dailySheetItem.findMany({
      where: { id: { in: allItemIds } },
      include: {
        dailySheet: { select: { id: true, vendorId: true, vanId: true, date: true, isClosed: true } },
        customer: { select: { id: true, name: true } },
      },
    });
    if (items.length !== allItemIds.length) {
      throw new NotFoundException('One or more delivery items not found');
    }
    for (const item of items) {
      if (item.dailySheet.vendorId !== vendorId) {
        throw new NotFoundException('One or more delivery items not found');
      }
      if (item.dailySheetId !== sheet.id) {
        throw new BadRequestException(`${item.customer.name} is not on this sheet`);
      }
      if (!DailySheetService.MOVE_ELIGIBLE_STATUSES.includes(item.status)) {
        throw new ConflictException(`${item.customer.name}'s delivery is ${item.status} and cannot be moved`);
      }
    }

    const vans = await this.prisma.van.findMany({
      where: { id: { in: vanIds }, vendorId, isActive: true },
      select: { id: true },
    });
    if (vans.length !== vanIds.length) {
      throw new NotFoundException('Destination van not found');
    }

    const itemById = new Map(items.map((i) => [i.id, i]));
    const batchId = randomUUID();
    const meta = { reason: dto.reason, note: dto.note?.trim() || undefined, batchId };

    return this.prisma.$transaction(async (tx) => {
      const destinations: Array<{
        vanId: string;
        sheetId: string;
        createdNewSheet: boolean;
        count: number;
      }> = [];
      for (const group of dto.groups) {
        const r = await this.moveItemsToDestinationTx(tx, user, {
          items: group.itemIds.map((id) => itemById.get(id)!),
          destinationVanId: group.destinationVanId,
          destinationDate: dto.destinationDate,
          meta,
        });
        destinations.push({
          vanId: group.destinationVanId,
          sheetId: r.destinationSheetId,
          createdNewSheet: r.createdNewSheet,
          count: r.movedCount,
        });
      }

      // One batch-level breadcrumb on the SOURCE sheet (per-item rows already
      // exist) so the sheet's own history shows the reassign as a single event.
      await this.audit.log({
        vendorId,
        userId: user.userId,
        userName: user.name,
        action: 'SHEET_REMAINING_REASSIGNED',
        entity: 'DailySheet',
        entityId: sheet.id,
        changes: {
          after: {
            batchId,
            reason: dto.reason,
            destinationDate: dto.destinationDate,
            destinations: destinations.map((d) => ({ vanId: d.vanId, sheetId: d.sheetId, count: d.count })),
          },
          ...(meta.note ? { reason: meta.note } : {}),
        },
      });

      return {
        batchId,
        movedCount: allItemIds.length,
        destinations,
      };
    });
  }

  /**
   * Data for the Reassign Remaining dialog: the source sheet's movable stops in
   * route order, how many stops can't move (already delivered etc.), and the
   * per-van options (same shape as destination-options plus the van's current
   * stop load on the chosen date, so the picker can show "Van 2 â€” 14 stops").
   */
  async getReassignPreview(vendorId: string, sheetId: string, date?: string) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      select: {
        id: true,
        date: true,
        isClosed: true,
        kind: true,
        vanId: true,
        van: { select: { id: true, plateNumber: true } },
      },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');

    const items = await this.prisma.dailySheetItem.findMany({
      where: { dailySheetId: sheetId },
      orderBy: { sequence: 'asc' },
      select: {
        id: true,
        sequence: true,
        status: true,
        customer: { select: { id: true, name: true, customerCode: true, address: true } },
        product: { select: { id: true, name: true } },
      },
    });
    const movable = items.filter((i) => DailySheetService.MOVE_ELIGIBLE_STATUSES.includes(i.status));
    const notMovable = items.filter(
      (i) => !DailySheetService.MOVE_ELIGIBLE_STATUSES.includes(i.status) && i.status !== 'CANCELLED',
    );

    const targetDate = date ?? sheet.date.toISOString().slice(0, 10);
    const options = await this.getDestinationOptions(vendorId, targetDate);
    const sheetIds = options.map((o) => o.sheetId).filter((id): id is string => !!id);
    const loadRows = sheetIds.length
      ? await this.prisma.dailySheetItem.groupBy({
          by: ['dailySheetId', 'status'],
          where: { dailySheetId: { in: sheetIds }, status: { not: 'CANCELLED' } },
          _count: { id: true },
        })
      : [];
    const loadBySheet = new Map<string, { totalStops: number; pendingStops: number }>();
    for (const row of loadRows) {
      const cur = loadBySheet.get(row.dailySheetId) ?? { totalStops: 0, pendingStops: 0 };
      cur.totalStops += row._count.id;
      if (DailySheetService.MOVE_ELIGIBLE_STATUSES.includes(row.status)) cur.pendingStops += row._count.id;
      loadBySheet.set(row.dailySheetId, cur);
    }

    return {
      sheet: {
        id: sheet.id,
        date: sheet.date,
        isClosed: sheet.isClosed,
        kind: sheet.kind,
        van: sheet.van,
      },
      items: movable,
      notMovableCount: notMovable.length,
      vans: options.map((o) => ({
        ...o,
        isSource: o.vanId === sheet.vanId,
        totalStops: o.sheetId ? (loadBySheet.get(o.sheetId)?.totalStops ?? 0) : 0,
        pendingStops: o.sheetId ? (loadBySheet.get(o.sheetId)?.pendingStops ?? 0) : 0,
      })),
    };
  }

  /**
   * Reassign report: how many stops were moved, grouped by reason and by the
   * van they left, over a date range (by movedAt). Only rows that carry a
   * reason (i.e. written by the Reassign flow or a reason-tagged move).
   */
  async getReassignReport(vendorId: string, dateFrom: string, dateTo: string) {
    const from = new Date(dateFrom);
    from.setHours(0, 0, 0, 0);
    const to = new Date(dateTo);
    to.setHours(23, 59, 59, 999);

    const logs = await this.prisma.deliveryItemMoveLog.findMany({
      where: { vendorId, reason: { not: null }, movedAt: { gte: from, lte: to } },
      select: {
        reason: true,
        batchId: true,
        movedAt: true,
        fromSheet: { select: { van: { select: { id: true, plateNumber: true } } } },
      },
    });

    const byReason: Record<string, number> = {};
    const byVan = new Map<string, { vanId: string; plateNumber: string; total: number; byReason: Record<string, number> }>();
    const batches = new Set<string>();
    for (const log of logs) {
      const reason = log.reason as string;
      byReason[reason] = (byReason[reason] ?? 0) + 1;
      if (log.batchId) batches.add(log.batchId);
      const van = log.fromSheet.van;
      const row =
        byVan.get(van.id) ?? { vanId: van.id, plateNumber: van.plateNumber, total: 0, byReason: {} };
      row.total += 1;
      row.byReason[reason] = (row.byReason[reason] ?? 0) + 1;
      byVan.set(van.id, row);
    }

    return {
      dateFrom,
      dateTo,
      totalMoved: logs.length,
      reassignBatches: batches.size,
      byReason,
      byVan: Array.from(byVan.values()).sort((a, b) => b.total - a.total),
    };
  }


  /**
   * Per-van projection for the move-customer destination picker: which vans
   * already have a sheet for the given date (and whether it's closed), so
   * the frontend can show "will create new sheet" vs "adds to open sheet"
   * vs "unavailable (closed)" without N+1 requests.
   */
  async getDestinationOptions(vendorId: string, date: string) {
    const targetDate = new Date(date);
    const startOfDay = new Date(targetDate);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(targetDate);
    endOfDay.setHours(23, 59, 59, 999);

    const vans = await this.prisma.van.findMany({
      where: { vendorId, isActive: true },
      select: {
        id: true,
        plateNumber: true,
        defaultSalesman: { select: { name: true } },
        defaultDriver: { select: { name: true } },
        dailySheets: {
          where: { date: { gte: startOfDay, lte: endOfDay } },
          select: { id: true, isClosed: true },
          take: 1,
        },
      },
    });

    return vans.map((van) => {
      const sheet = van.dailySheets[0];
      return {
        vanId: van.id,
        plateNumber: van.plateNumber,
        salesmanName: (van.defaultSalesman ?? van.defaultDriver)?.name ?? null,
        hasSheetForDate: !!sheet,
        sheetId: sheet?.id,
        isClosed: sheet?.isClosed ?? false,
      };
    });
  }

  async getSheetsByDriver(vendorId: string, driverId: string, date?: string) {
    const where: any = { vendorId, OR: [{ driverId }, { salesmanId: driverId }] };

    if (date) {
      const d = new Date(date);
      const next = new Date(d);
      next.setDate(d.getDate() + 1);
      where.date = { gte: d, lt: next };
    }

    return this.prisma.dailySheet.findMany({
      where,
      include: {
        route: { select: { id: true, name: true } },
        van: { select: { id: true, plateNumber: true } },
        salesman: { select: { id: true, name: true } },
        crew: {
          include: { user: { select: { id: true, name: true, role: true } } },
        },
        _count: { select: { items: true } },
      },
      orderBy: { date: 'desc' },
    });
  }

  async getDriverStats(
    vendorId: string,
    driverId: string,
    params: { month?: string; dateFrom?: string; dateTo?: string },
  ) {
    let startDate: Date, endDate: Date;
    if (params.month) {
      const [y, m] = params.month.split('-').map(Number);
      startDate = new Date(y, m - 1, 1);
      endDate = new Date(y, m, 0, 23, 59, 59);
    } else {
      startDate = params.dateFrom ? new Date(params.dateFrom) : new Date(0);
      endDate = params.dateTo ? new Date(params.dateTo) : new Date();
    }

    const sheetWhere = {
      vendorId,
      isClosed: true,
      date: { gte: startDate, lte: endDate },
      // "My stats" must include sheets this person rode as supporting crew, not
      // only ones they were the assigned driver for (same driver-or-crew match as
      // findAllPaginated's `driverId` filter — see its comment for why). Wrapped in
      // `AND` rather than a flat `OR` so this survives being spread with a further
      // top-level `OR` below (post-close-correction detection) without either one
      // silently overwriting the other.
      AND: [{ OR: [{ driverId }, { salesmanId: driverId }, { crew: { some: { userId: driverId } } }] }],
    };
    const completedStatuses: DeliveryStatus[] = [DeliveryStatus.COMPLETED, DeliveryStatus.EMPTY_ONLY];

    const [itemStats, failureStats, cashAgg, deliveredPerSheet, sheets] = await Promise.all([
      // aggregate totals by status — VOIDED stops are struck from the record,
      // they must not inflate totalItems / drag down successRate.
      this.prisma.dailySheetItem.groupBy({
        by: ['status'],
        where: { dailySheet: sheetWhere, status: { not: DeliveryStatus.VOIDED } },
        _count: { id: true },
        _sum: { filledDropped: true, emptyReceived: true, filledReceived: true },
      }),
      // failure breakdown (same VOIDED guard for consistency)
      this.prisma.dailySheetItem.groupBy({
        by: ['failureCategory'],
        where: {
          dailySheet: sheetWhere,
          failureCategory: { not: null },
          status: { not: DeliveryStatus.VOIDED },
        },
        _count: { id: true },
      }),
      // sheet count (cash totals are computed below via resolveSheetCash so
      // post-close voids/corrections are reflected — see Hybrid cash rollups).
      this.prisma.dailySheet.aggregate({
        where: sheetWhere,
        _count: { id: true },
      }),
      // delivered item count per sheet for the per-sheet list
      this.prisma.dailySheetItem.groupBy({
        by: ['dailySheetId'],
        where: { dailySheet: sheetWhere, status: { in: completedStatuses } },
        _count: { id: true },
      }),
      // sheet list (no items loaded)
      this.prisma.dailySheet.findMany({
        where: sheetWhere,
        select: {
          id: true,
          date: true,
          cashCollected: true,
          cashExpected: true,
          van: { select: { plateNumber: true } },
          route: { select: { name: true } },
          _count: { select: { items: true } },
        },
        orderBy: { date: 'desc' },
      }),
    ]);

    const deliveredMap = new Map(deliveredPerSheet.map((r) => [r.dailySheetId, r._count.id]));

    // ── Hybrid cash: recompute only the sheets edited after close ─────────
    // Cheap detect pass, then a targeted full re-load of just the (rare)
    // modified sheets. Untouched sheets keep their frozen close-time columns
    // so historical figures stay byte-identical.
    const [modItems, modLoads, modExpenseSheets] = await Promise.all([
      this.prisma.dailySheetItem.findMany({
        where: { dailySheet: sheetWhere, OR: dailySheetItemModifiedOrWhere as any },
        select: { dailySheetId: true },
      }),
      this.prisma.dailySheetLoad.findMany({
        where: { dailySheet: sheetWhere, editCount: { gt: 0 } },
        select: { dailySheetId: true },
      }),
      // Post-Close Expense / Crew Cash Correction — closed sheets whose expense
      // or synced crew-cash rows were corrected after close (marker column
      // bumped each time). sheetWhere already pins vendorId / driver-or-crew /
      // date-range / isClosed (its own driver-or-crew match lives under `AND`
      // precisely so this sibling top-level `OR` can be added here safely).
      this.prisma.dailySheet.findMany({
        where: {
          ...sheetWhere,
          OR: [
            { postCloseExpenseCorrectionCount: { gt: 0 } },
            { postCloseCrewCashCorrectionCount: { gt: 0 } },
          ],
        },
        select: { id: true },
      }),
    ]);
    const modifiedSheetIds = new Set<string>([
      ...modItems.map((r) => r.dailySheetId),
      ...modLoads.map((r) => r.dailySheetId),
      ...modExpenseSheets.map((r) => r.id),
    ]);
    const resolvedCashMap = new Map<string, ReturnType<typeof resolveSheetCash>>();
    if (modifiedSheetIds.size > 0) {
      const fullSheets = await this.prisma.dailySheet.findMany({
        where: { id: { in: Array.from(modifiedSheetIds) }, vendorId },
        include: SHEET_CASH_RELOAD_INCLUDE as any,
      });
      for (const fs of fullSheets) {
        resolvedCashMap.set(fs.id, resolveSheetCash(fs));
      }
    }
    const effCash = (s: { id: string; cashCollected: number | null; cashExpected: number | null }) => {
      const r = resolvedCashMap.get(s.id);
      return r
        ? { cashCollected: r.cashCollected, cashExpected: r.cashExpected, postCloseModified: r.postCloseModified }
        : { cashCollected: s.cashCollected ?? 0, cashExpected: s.cashExpected ?? 0, postCloseModified: false };
    };

    const totalItems = itemStats.reduce((s, r) => s + r._count.id, 0);
    const deliveredCount = itemStats
      .filter((r) => completedStatuses.includes(r.status as DeliveryStatus))
      .reduce((s, r) => s + r._count.id, 0);
    const totalBottles = itemStats
      .filter((r) => completedStatuses.includes(r.status as DeliveryStatus))
      .reduce((s, r) => s + (r._sum.filledDropped ?? 0), 0);
    const totalEmpties = itemStats
      .filter((r) => completedStatuses.includes(r.status as DeliveryStatus))
      .reduce((s, r) => s + (r._sum.emptyReceived ?? 0), 0);
    const totalFilledReceived = itemStats
      .filter((r) => completedStatuses.includes(r.status as DeliveryStatus))
      .reduce((s, r) => s + (r._sum.filledReceived ?? 0), 0);
    const failureBreakdown = Object.fromEntries(
      failureStats.map((r) => [r.failureCategory!, r._count.id]),
    );
    const cashExpected = sheets.reduce((acc, s) => acc + effCash(s).cashExpected, 0);
    const cashCollected = sheets.reduce((acc, s) => acc + effCash(s).cashCollected, 0);

    return {
      totalSheets: cashAgg._count.id,
      totalItems,
      deliveredCount,
      successRate: totalItems > 0 ? Math.round((deliveredCount / totalItems) * 100) : 0,
      totalBottlesDropped: totalBottles,
      totalEmptiesReceived: totalEmpties,
      totalFilledReceived,
      cashExpected,
      cashCollected,
      cashDiscrepancy: cashExpected - cashCollected,
      failureBreakdown,
      sheets: sheets.map((s) => {
        const c = effCash(s);
        return {
          id: s.id,
          date: s.date,
          van: s.van.plateNumber,
          route: s.route?.name ?? null,
          totalItems: s._count.items,
          deliveredItems: deliveredMap.get(s.id) ?? 0,
          cashCollected: c.cashCollected,
          cashExpected: c.cashExpected,
          postCloseModified: c.postCloseModified,
        };
      }),
    };
  }

  async findAll(vendorId: string, page = 1, limit = 20) {
    const skip = (page - 1) * limit;
    const [sheets, total] = await Promise.all([
      this.prisma.dailySheet.findMany({
        where: { vendorId },
        include: {
          route: { select: { id: true, name: true } },
          van: { select: { id: true, plateNumber: true } },
          driver: { select: { id: true, name: true } },
          _count: { select: { items: true } },
        },
        orderBy: { date: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.dailySheet.count({ where: { vendorId } }),
    ]);
    return { data: sheets, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async getCustomerDeliveryHistory(vendorId: string, customerId: string, limit = 6) {
    return this.prisma.dailySheetItem.findMany({
      where: {
        customerId,
        status: { in: ['COMPLETED', 'EMPTY_ONLY'] },
        dailySheet: { vendorId },
      },
      orderBy: { deliveredAt: 'desc' },
      take: limit,
      select: {
        id: true,
        productId: true,
        filledDropped: true,
        emptyReceived: true,
        filledReceived: true,
        cashCollected: true,
        taxDeducted: true,
        pricePerBottle: true,
        bottleBalanceAfter: true,
        financialBalanceAfter: true,
        deliveredAt: true,
        dailySheet: { select: { date: true } },
        // Live wallet fallback for legacy rows with no bottleBalanceAfter
        // snapshot (bottle balance must never render as a dash — same
        // convention as delivery-items-list.tsx's current-sheet rows and
        // the daily sheet PDF).
        customer: {
          select: { wallets: { select: { productId: true, balance: true } } },
        },
      },
    });
  }

  /**
   * Per-customer monthly financial snapshot for the delivery record form.
   * The "current" month is anchored to the daily sheet's date (not today),
   * so opening an old sheet shows the figures for that sheet's month.
   */
  async getCustomerFinancialSummary(
    vendorId: string,
    customerId: string,
    sheetId: string,
  ) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
      select: { financialBalance: true, deductsIncomeTax: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      select: { date: true },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');

    const anchor = new Date(sheet.date);
    const curMonthStart = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    const nextMonthStart = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1);

    // Current month payments (PAYMENT amounts are negative — show absolute value).
    const curPayments = await this.prisma.transaction.aggregate({
      where: {
        customerId,
        vendorId,
        type: { in: ['PAYMENT', 'TAX_DEDUCTION'] },
        createdAt: { gte: curMonthStart, lt: nextMonthStart },
      },
      _sum: { amount: true },
    });
    const currentMonthPaid = Math.abs(curPayments._sum.amount ?? 0);

    // Balance at the end of the previous month = opening balance of the current
    // month = live balance minus everything that happened from the current
    // month onward.
    const fromCurrentMonth = await this.prisma.transaction.aggregate({
      where: { customerId, vendorId, createdAt: { gte: curMonthStart } },
      _sum: { amount: true },
    });
    const prevMonthOutstanding =
      customer.financialBalance - (fromCurrentMonth._sum.amount ?? 0);

    return {
      currentMonthPaid,
      prevMonthOutstanding,
      currentOutstanding: customer.financialBalance,
      deductsIncomeTax: customer.deductsIncomeTax,
    };
  }

  async getDeliveryPhotoUrl(vendorId: string, itemId: string) {
    const item = await this.prisma.dailySheetItem.findUnique({
      where: { id: itemId },
      include: { dailySheet: { select: { vendorId: true } } },
    });
    if (!item || item.dailySheet.vendorId !== vendorId) {
      throw new NotFoundException('Delivery item not found');
    }
    if (!item.photoKey) {
      throw new BadRequestException('This delivery item does not have a photo attached');
    }
    const signedUrl = await this.storage.getSignedUrl(item.photoKey, 900);
    return { signedUrl };
  }

  /**
   * Shared by getDeliveryReceiptPdf (staff download) and resendDeliveryReceipt
   * (re-push to customer's WhatsApp) — both must render the EXACT same
   * historical snapshot no matter when/how many times they're called, so the
   * frozen-balance + asOf-bounded reconstruction lives here once.
   */
  private async buildHistoricalReceiptData(vendorId: string, itemId: string) {
    const item = await this.prisma.dailySheetItem.findUnique({
      where: { id: itemId },
      include: {
        customer: { select: { name: true, customerCode: true, phoneNumber: true, paymentType: true, financialBalance: true } },
        product: { select: { name: true } },
        dailySheet: { select: { date: true, vendorId: true, vendor: { select: { name: true } }, van: { select: { plateNumber: true } } } },
      },
    });
    if (!item || item.dailySheet.vendorId !== vendorId) {
      throw new NotFoundException('Delivery item not found');
    }
    if (item.status !== DeliveryStatus.COMPLETED) {
      throw new BadRequestException('Receipt is only available for completed deliveries');
    }

    const deliveredAt = item.deliveredAt ?? item.dailySheet.date;

    // Use the FROZEN balance-as-of-this-delivery (financialBalanceAfter) and
    // bound the month-to-date aggregation to that same moment (asOf) — not the
    // customer's live balance / an unbounded "up to now" window. Otherwise every
    // later delivery/payment this customer makes silently pulls this historical
    // receipt's "previous month outstanding" further away from its own
    // "outstanding balance" figure every time it's re-viewed or re-printed —
    // including on a resend days later (e.g. resending a 10th-of-month
    // receipt on the 20th still shows the 10th's own figures, not today's).
    const previousMonthOutstanding =
      item.customer.paymentType === PaymentType.MONTHLY
        ? await this.getPreviousMonthOutstanding(
            this.prisma,
            vendorId,
            item.customerId,
            item.financialBalanceAfter ?? item.customer.financialBalance,
            item.dailySheet.date,
            { asOf: deliveredAt, itemId: item.id },
          )
        : undefined;

    // Entries get posted in the same transaction as the delivery, a few ms after
    // deliveredAt is stamped — small grace so the delivery's own deposit counts.
    const depositHeld = await this.getDepositHeldForReceipt(
      this.prisma,
      vendorId,
      item.customerId,
      new Date(deliveredAt.getTime() + 2 * 60 * 1000),
    );

    return {
      item,
      receiptData: {
        customerName: item.customer.name,
        customerCode: item.customer.customerCode,
        productName: item.product.name,
        // Walk-in sheets hang off an internal placeholder van (plate = prefix + vendor id): print
        // what the walk-in WhatsApp receipt prints instead.
        van: item.dailySheet.van?.plateNumber.startsWith(DailySheetService.WALK_IN_VAN_PLATE_PREFIX)
          ? 'Self Pickup'
          : item.dailySheet.van?.plateNumber,
        filledDropped: item.filledDropped,
        emptyReceived: item.emptyReceived,
        filledReceived: item.filledReceived,
        cashCollected: item.cashCollected,
        ...(item.taxDeducted > 0 ? { taxDeducted: item.taxDeducted } : {}),
        pricePerBottle: item.pricePerBottle,
        financialBalanceAfter: item.financialBalanceAfter ?? 0,
        bottleBalanceAfter: item.bottleBalanceAfter ?? 0,
        deliveryDate: item.dailySheet.date.toISOString().slice(0, 10),
        deliveryTime: deliveredAt.toLocaleTimeString('en-PK', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Karachi' }),
        vendorName: item.dailySheet.vendor?.name ?? 'Water Supply',
        previousMonthOutstanding,
        ...depositHeld,
      },
    };
  }

  /**
   * Deposit the company is currently holding for a customer, for the receipt's
   * "Deposit" row: total Rs. (CASH deposits) and total bottle count (BOTTLE
   * deposits, all products). A field is omitted when it is not > 0, so the row
   * shows 0 on the receipt for customers who have no deposit.
   * Live send → current balances. Historical receipt (asOf) → replayed from
   * the entry ledger up to that moment (every entry counts, voided originals
   * and their reversals alike, so a later void never rewrites the past).
   */
  private async getDepositHeldForReceipt(
    db: Prisma.TransactionClient | PrismaService,
    vendorId: string,
    customerId: string,
    asOf?: Date,
  ): Promise<{ depositCash?: number; depositBottles?: number }> {
    let cash = 0;
    let bottles = 0;
    if (!asOf) {
      const deposits = await db.customerDeposit.findMany({
        where: { vendorId, customerId, balance: { not: 0 } },
        select: { type: true, balance: true },
      });
      for (const d of deposits) {
        if (d.type === 'CASH') cash += d.balance;
        else bottles += d.balance;
      }
    } else {
      const entries = await db.customerDepositEntry.findMany({
        where: { vendorId, deposit: { customerId }, createdAt: { lte: asOf } },
        select: { direction: true, amount: true, deposit: { select: { type: true } } },
      });
      for (const e of entries) {
        const signed = signedDepositAmount(e.direction, e.amount);
        if (e.deposit.type === 'CASH') cash += signed;
        else bottles += signed;
      }
    }
    return {
      ...(cash > 0.004 ? { depositCash: Math.round(cash * 100) / 100 } : {}),
      ...(bottles > 0.004 ? { depositBottles: Math.round(bottles) } : {}),
    };
  }

  /** `branding` is required: omitting it would print the legacy default identity on every vendor's receipt. */
  async getDeliveryReceiptPdf(vendorId: string, itemId: string, branding: DocBranding): Promise<Buffer> {
    const { receiptData } = await this.buildHistoricalReceiptData(vendorId, itemId);
    return this.deliveryReceiptPdf.generate(receiptData, branding);
  }

  async getDeliveryReceiptsZip(vendorId: string, sheetId: string, branding: DocBranding) {
    const sheet = await this.prisma.dailySheet.findFirst({
      where: { id: sheetId, vendorId },
      select: {
        date: true,
        items: {
          where: { status: DeliveryStatus.COMPLETED },
          orderBy: { id: 'asc' },
          select: { id: true, customer: { select: { customerCode: true } } },
        },
      },
    });
    if (!sheet) throw new NotFoundException('Daily sheet not found');
    if (!sheet.items.length) throw new BadRequestException('This sheet has no completed deliveries');

    const date = sheet.date.toISOString().slice(0, 10);
    const pdfs: Array<{ name: string; buffer: Buffer }> = [];
    const failed: string[] = [];
    const concurrency = 5;
    for (let i = 0; i < sheet.items.length; i += concurrency) {
      const batch = sheet.items.slice(i, i + concurrency);
      const results = await Promise.allSettled(
        batch.map((item) => this.getDeliveryReceiptPdf(vendorId, item.id, branding)),
      );
      results.forEach((result, index) => {
        const item = batch[index];
        const code = item.customer.customerCode.replace(/[^a-zA-Z0-9_-]/g, '_');
        if (result.status === 'fulfilled') {
          pdfs.push({ name: `${code}-${date}.pdf`, buffer: result.value });
        } else {
          this.logger.warn(`Could not generate delivery receipt for item ${item.id}: ${result.reason}`);
          failed.push(`${code} (${item.id})`);
        }
      });
    }

    if (!pdfs.length) throw new BadRequestException('Could not generate any receipts for this sheet');
    const failureReport = failed.length
      ? ['Receipts could not be generated for these deliveries:', '', ...failed].join('\r\n')
      : undefined;
    return { buffer: packPdfZip(pdfs, failureReport), filename: `Receipts_${date}.zip` };
  }

  /** The same frozen snapshot as the PDF, as data for the dashboard's thermal printer renderer. */
  async getDeliveryReceiptData(vendorId: string, itemId: string): Promise<ReceiptPrintData> {
    const { receiptData } = await this.buildHistoricalReceiptData(vendorId, itemId);
    const { vendorName: _vendorName, depositCash, depositBottles, ...figures } = receiptData;
    return {
      ...figures,
      filledReceived: figures.filledReceived ?? 0,
      deliveryAmount: receiptDeliveryAmount(figures),
      depositCash: depositCash ?? 0,
      depositBottles: depositBottles ?? 0,
    };
  }

  /**
   * Manual re-push of a delivery's WhatsApp PDF receipt — for when the
   * original send failed/was missed, or staff simply needs to hand the
   * customer another copy. Independent of date: resending a 10th-of-the-month
   * receipt on the 20th replays that same 10th's frozen figures (see
   * buildHistoricalReceiptData), never today's live balance. Unlike the
   * auto-send in recordDelivery, this never touches item state (no
   * whatsappSentAt reset) since it isn't a correction of the delivery
   * itself — only an audit trail entry marks that a resend happened.
   */
  async resendDeliveryReceipt(vendorId: string, itemId: string, user: AuthUser) {
    const { item, receiptData } = await this.buildHistoricalReceiptData(vendorId, itemId);
    if (!item.customer.phoneNumber) {
      throw new BadRequestException('This customer has no phone number on file');
    }

    await this.notifications.queueWhatsAppPdf(
      item.customer.phoneNumber,
      receiptData,
      { entityType: 'DELIVERY_ITEM', entityId: itemId, vendorId, type: NotificationType.DELIVERY_RECEIPT, recipientType: 'CUSTOMER', recipientId: item.customerId },
    );

    await this.audit.log({
      vendorId,
      userId: user.userId,
      userName: user.name,
      action: 'RESEND_RECEIPT',
      entity: 'DailySheetItem',
      entityId: itemId,
      changes: { after: { resent: true, deliveryDate: receiptData.deliveryDate } },
    });

    return { queued: true };
  }

  /**
   * Balance carried in from before the current calendar month (MONTHLY customers
   * only), net of any payments already made against it this month — e.g. if a
   * customer clears their prior-month balance mid-month, later receipts that same
   * month must show Rs.0 here, not the stale opening balance.
   *
   * Accepts `tx` when called from inside recordDelivery's own transaction (line
   * ~632) so a payment collected on THIS SAME delivery is visible immediately —
   * same reasoning as the `tx` vs `this.prisma` note above for balance snapshots.
   */
  /**
   * Customer-facing reason text for the `delivery_unsuccessful`(_photo) WhatsApp
   * templates — mirrors the mapping table documented in
   * whatsapp/templates/cloud-api-templates.md (#17/#19). Never surfaces the raw
   * enum value to the customer.
   */
  private static readonly FAILURE_REASON_TEXT: Record<string, string> = {
    CUSTOMER_NOT_HOME: 'You were not available at the time of delivery',
    CUSTOMER_NOT_ANSWERING: 'We could not reach you by phone',
    CUSTOMER_SELF_PICKUP: 'Self-pickup was arranged instead',
    VAN_BREAKDOWN: 'Van breakdown / technical issue',
    ACCESS_ISSUE: 'Unable to access your location (gate/security)',
    CUSTOMER_REFUSED: 'Delivery was declined',
    WEATHER: 'Weather conditions prevented delivery',
  };

  private resolveDeliveryFailureReasonText(failureCategory?: string | null, reason?: string | null): string {
    if (failureCategory && DailySheetService.FAILURE_REASON_TEXT[failureCategory]) {
      return DailySheetService.FAILURE_REASON_TEXT[failureCategory];
    }
    return reason?.trim() || 'Unable to complete delivery';
  }

  private async getPreviousMonthOutstanding(
    db: Prisma.TransactionClient | PrismaService,
    vendorId: string,
    customerId: string,
    currentFinancialBalance: number,
    referenceDate: Date,
    /**
     * Omit for the live submitDelivery send (nothing later exists yet). Pass it
     * when reconstructing a HISTORICAL receipt, otherwise later deliveries and
     * payments leak into this month's netting. `asOf` is the delivery's own
     * timestamp; `itemId` keeps that delivery's own ledger rows in the window,
     * because they are inserted a few ms AFTER deliveredAt is stamped.
     */
    snapshot?: { asOf: Date; itemId: string },
  ): Promise<number> {
    const curMonthStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), 1);
    const nextMonthStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth() + 1, 1);
    const upToSnapshot = snapshot && {
      OR: [{ createdAt: { lte: snapshot.asOf } }, { dailySheetItemId: snapshot.itemId }],
    };
    const [agg, payments] = await Promise.all([
      db.transaction.aggregate({
        where: {
          customerId,
          vendorId,
          createdAt: { gte: curMonthStart },
          ...upToSnapshot,
        },
        _sum: { amount: true },
      }),
      db.transaction.aggregate({
        where: {
          customerId,
          vendorId,
          type: { in: ['PAYMENT', 'TAX_DEDUCTION'] },
          createdAt: snapshot ? { gte: curMonthStart } : { gte: curMonthStart, lt: nextMonthStart },
          ...upToSnapshot,
        },
        _sum: { amount: true },
      }),
    ]);
    const openingBalance = (currentFinancialBalance ?? 0) - (agg._sum.amount ?? 0);
    const paidThisMonth = Math.abs(payments._sum.amount ?? 0);
    return Math.max(0, openingBalance - paidThisMonth);
  }

  /**
   * Prev-month outstanding (opening balance) and this-month payments, anchored
   * to referenceDate's month — the same aggregation getCustomerFinancialSummary()
   * exposes to the frontend. Used only by the Collection Policy gate/sheet
   * attachment; deliberately independent of getPreviousMonthOutstanding() above,
   * which serves receipts/WhatsApp and must not be touched by this feature.
   */
  private async getRemainingPrevOutstanding(
    vendorId: string,
    customerId: string,
    financialBalance: number,
    referenceDate: Date,
  ): Promise<{ prevMonthOutstanding: number; currentMonthPaid: number }> {
    const curMonthStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), 1);
    const nextMonthStart = new Date(referenceDate.getFullYear(), referenceDate.getMonth() + 1, 1);

    const [fromCurrentMonth, curPayments] = await Promise.all([
      this.prisma.transaction.aggregate({
        where: { customerId, vendorId, createdAt: { gte: curMonthStart } },
        _sum: { amount: true },
      }),
      this.prisma.transaction.aggregate({
        where: { customerId, vendorId, type: { in: ['PAYMENT', 'TAX_DEDUCTION'] }, createdAt: { gte: curMonthStart, lt: nextMonthStart } },
        _sum: { amount: true },
      }),
    ]);

    const prevMonthOutstanding = (financialBalance ?? 0) - (fromCurrentMonth._sum.amount ?? 0);
    const currentMonthPaid = Math.abs(curPayments._sum.amount ?? 0);

    return { prevMonthOutstanding, currentMonthPaid };
  }

  /**
   * Reconstructs this item's own prior effect on `Customer.financialBalance` from
   * its own ledger rows — the identical reconstruction `LedgerService.applyIdempotentRepost`
   * performs (ledger.service.ts) — so the Cash Collection Policy gate predicts, by
   * construction, the exact balance a repost will produce (including the
   * COMPLETED→NOT_AVAILABLE phantom-row case). Used only by the Cash Collection
   * Policy gate (docs/features/cash-customer-collection-policy.md §4.9); deliberately
   * independent of `ledger.service.ts`, which must not be touched by this feature.
   */
  private async getPriorLedgerEffect(itemId: string): Promise<number> {
    const [delivery, payment, tax] = await Promise.all([
      this.prisma.transaction.findFirst({
        where: { dailySheetItemId: itemId, type: TransactionType.DELIVERY },
        select: { amount: true },
      }),
      this.prisma.transaction.findFirst({
        where: { dailySheetItemId: itemId, type: TransactionType.PAYMENT },
        select: { amount: true },
      }),
      this.prisma.transaction.findFirst({
        where: { dailySheetItemId: itemId, type: TransactionType.TAX_DEDUCTION },
        select: { amount: true },
      }),
    ]);
    return (delivery?.amount ?? 0) + (payment?.amount ?? 0) + (tax?.amount ?? 0);
  }
}
