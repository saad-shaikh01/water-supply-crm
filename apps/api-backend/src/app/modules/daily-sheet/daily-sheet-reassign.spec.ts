import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '@water-supply-crm/database';
import { CacheInvalidationService } from '@water-supply-crm/caching';
import { getQueueToken } from '@nestjs/bullmq';
import { QUEUE_NAMES } from '@water-supply-crm/queue';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DailySheetService } from './daily-sheet.service';
import { LedgerService } from '../transaction/ledger.service';
import { AuditService } from '../audit/audit.service';
import { FcmService } from '../fcm/fcm.service';
import { DeliveryIssueService } from '../delivery-issue/delivery-issue.service';
import { NotificationService } from '../notifications/notification.service';
import { InAppNotificationService } from '../notifications/in-app-notification.service';
import { StorageService } from '../../common/storage/storage.service';
import { WarehouseService } from '../warehouse/warehouse.service';
import { DeliveryReceiptPdfService } from '../whatsapp/delivery-receipt-pdf.service';
import { NotificationSettingsService } from '../notifications/notification-settings.service';
import { CollectionPolicyService } from '../collection-policy/collection-policy.service';
import { CrewCashDistributionService } from '../payroll/crew-cash-distribution.service';
import { StaffAttendanceService } from '../payroll/staff-attendance.service';
import { VehicleCheckService } from '../fleet/vehicle-check.service';
import { SheetDiscrepancyCaseService } from '../sheet-discrepancy-case/sheet-discrepancy-case.service';
import { VanCashLedgerService } from '../van-cash-ledger/van-cash-ledger.service';
import { CustomerDepositsService } from '../customer-deposits/customer-deposits.service';
import type { AuthUser } from '@water-supply-crm/types';
import type { ReassignRemainingDto } from './dto/reassign-remaining.dto';

/**
 * Unit tests for DailySheetService.moveDeliveryItems — the Customer
 * Swap/Move feature. Mechanism is in-place mutation of the existing
 * DailySheetItem row (dailySheetId/sequence/status), not copy-and-cancel;
 * see the approved plan for why (analytics.service.ts counts CANCELLED as
 * a missed delivery, which a cancelled-source-item design would have
 * permanently miscounted for moved customers).
 */
function buildMockAudit() {
  return { log: jest.fn().mockResolvedValue(undefined) };
}

function buildMockTx() {
  return {
    dailySheet: {
      findFirst: jest.fn(),
      // createSheetForVan learns the driver's actual visit order from the van's
      // prior sheets; no history in these move tests -> empty list.
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      // Post-move re-sync step: fetches the destination sheet's van/driver/date
      // to denormalize onto any moved-item Conversations.
      findUniqueOrThrow: jest.fn().mockResolvedValue({ vanId: 'van-dest', driverId: 'driver-dest', date: new Date('2099-01-01') }),
    },
    dailySheetItem: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      aggregate: jest.fn().mockResolvedValue({ _max: { sequence: 0 } }),
      update: jest.fn(),
    },
    // Customer Move/Transfer footprint — one row per moved item, per move.
    deliveryItemMoveLog: { create: jest.fn().mockResolvedValue({ id: 'move-log-1' }) },
    // Conversations move with their items — re-synced to the destination sheet.
    conversation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    customerOrder: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    van: { findFirst: jest.fn() },
    product: { findFirst: jest.fn() },
  };
}

async function buildService(mockAudit: ReturnType<typeof buildMockAudit>) {
  const mockPrisma: any = {
    dailySheetItem: { findMany: jest.fn() },
    van: { findFirst: jest.fn() },
  };

  const module: TestingModule = await Test.createTestingModule({
    providers: [
      DailySheetService,
      { provide: PrismaService, useValue: mockPrisma },
      { provide: LedgerService, useValue: {} },
      { provide: AuditService, useValue: mockAudit },
      { provide: FcmService, useValue: {} },
      { provide: DeliveryIssueService, useValue: { createForItem: jest.fn().mockResolvedValue(undefined), autoResolveOnSuccess: jest.fn().mockResolvedValue(undefined) } },
      { provide: CacheInvalidationService, useValue: {} },
      { provide: NotificationService, useValue: {} },
      { provide: InAppNotificationService, useValue: {} },
      { provide: StorageService, useValue: {} },
      { provide: WarehouseService, useValue: {} },
      { provide: DeliveryReceiptPdfService, useValue: {} },
      { provide: NotificationSettingsService, useValue: {} },
      { provide: CollectionPolicyService, useValue: {} },
      { provide: CrewCashDistributionService, useValue: {} },
      { provide: StaffAttendanceService, useValue: {} },
      {
        // Same pre-existing DI gap fixed in daily-sheet-close-discrepancy-cases.spec.ts
        // and daily-sheet-close-crew-cash-sync.spec.ts this session — this file predates
        // Fleet Phase 1's VehicleCheckService constructor param and was never backfilled.
        // moveDeliveryItems() itself doesn't call vehicleCheck, but the module can't
        // compile without it.
        provide: VehicleCheckService,
        useValue: {
          assertTripStartClear: jest.fn().mockResolvedValue(undefined),
          assertTripEndClear: jest.fn().mockResolvedValue(undefined),
        },
      },
      { provide: SheetDiscrepancyCaseService, useValue: {} },
      { provide: VanCashLedgerService, useValue: { createHandoverForClosedSheet: jest.fn().mockResolvedValue(null) } },
        { provide: CustomerDepositsService, useValue: { syncDeliveryEntriesTx: jest.fn().mockResolvedValue(undefined) } },
      {
        provide: getQueueToken(QUEUE_NAMES.DAILY_SHEET_GENERATION),
        useValue: { add: jest.fn(), getJob: jest.fn(), getRepeatableJobs: jest.fn().mockResolvedValue([]), upsertJobScheduler: jest.fn() },
      },
    ],
  }).compile();

  const service = module.get<DailySheetService>(DailySheetService);
  (service as any).prisma = mockPrisma;
  (service as any).audit = mockAudit;
  return { service, mockPrisma };
}

const USER: AuthUser = {
  userId: 'user-1',
  email: 'staff@vendor.test',
  name: 'Staff Member',
  role: 'STAFF',
  vendorId: 'vendor-1',
  customerId: null,
};

// Durably future (matches BASE_DTO's own "always future" comment below) —
// a hardcoded near-term date here previously decayed into the past as real
// time passed it, wrongly tripping the "Cannot move to a past date" guard
// before the same-van+date test ever reached its own assertion.
const SOURCE_SHEET = { id: 'sheet-source', vendorId: 'vendor-1', vanId: 'van-source', date: new Date('2099-01-01'), isClosed: false };

function pendingItem(overrides: Partial<any> = {}) {
  return {
    id: 'item-1',
    dailySheetId: 'sheet-source',
    customerId: 'cust-a',
    productId: 'product-1',
    sequence: 3,
    status: 'PENDING',
    dailySheet: SOURCE_SHEET,
    customer: { id: 'cust-a', name: 'Alice' },
    ...overrides,
  };
}

const BASE_DTO: ReassignRemainingDto = {
  destinationDate: '2099-01-01',
  reason: 'VAN_BREAKDOWN' as any,
  note: 'engine seized',
  groups: [{ destinationVanId: 'van-dest', itemIds: ['item-1'] }],
};

describe('DailySheetService.reassignRemaining (Van Breakdown)', () => {
  let service: DailySheetService;
  let mockPrisma: any;
  let mockAudit: ReturnType<typeof buildMockAudit>;
  let tx: ReturnType<typeof buildMockTx>;

  beforeEach(async () => {
    mockAudit = buildMockAudit();
    ({ service, mockPrisma } = await buildService(mockAudit));
    mockPrisma.dailySheet = { findFirst: jest.fn().mockResolvedValue({ ...SOURCE_SHEET, kind: 'ROUTE' }) };
    mockPrisma.dailySheetItem.findMany.mockResolvedValue([pendingItem()]);
    mockPrisma.van.findMany = jest.fn().mockResolvedValue([{ id: 'van-dest' }]);
    tx = buildMockTx();
    mockPrisma.$transaction = jest.fn().mockImplementation((fn: (tx: any) => unknown) => fn(tx));
    tx.dailySheet.findFirst.mockResolvedValue({ id: 'sheet-dest', isClosed: false });
    tx.dailySheetItem.update.mockResolvedValue({ id: 'item-1', sequence: 1, status: 'PENDING' });
  });

  afterEach(() => jest.clearAllMocks());

  it('rejects an unknown sheet', async () => {
    mockPrisma.dailySheet.findFirst.mockResolvedValue(null);
    await expect(service.reassignRemaining(USER, 'sheet-source', BASE_DTO)).rejects.toThrow(NotFoundException);
  });

  it('rejects a closed source sheet', async () => {
    mockPrisma.dailySheet.findFirst.mockResolvedValue({ ...SOURCE_SHEET, kind: 'ROUTE', isClosed: true });
    await expect(service.reassignRemaining(USER, 'sheet-source', BASE_DTO)).rejects.toThrow(ConflictException);
  });

  it('rejects a walk-in sheet', async () => {
    mockPrisma.dailySheet.findFirst.mockResolvedValue({ ...SOURCE_SHEET, kind: 'WALK_IN' });
    await expect(service.reassignRemaining(USER, 'sheet-source', BASE_DTO)).rejects.toThrow(BadRequestException);
  });

  it('rejects a past destination date', async () => {
    await expect(
      service.reassignRemaining(USER, 'sheet-source', { ...BASE_DTO, destinationDate: '2020-01-01' }),
    ).rejects.toThrow(BadRequestException);
  });

  it("rejects the source sheet's own van on the same date", async () => {
    await expect(
      service.reassignRemaining(USER, 'sheet-source', {
        ...BASE_DTO,
        groups: [{ destinationVanId: 'van-source', itemIds: ['item-1'] }],
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects the same destination van listed twice', async () => {
    await expect(
      service.reassignRemaining(USER, 'sheet-source', {
        ...BASE_DTO,
        groups: [
          { destinationVanId: 'van-dest', itemIds: ['item-1'] },
          { destinationVanId: 'van-dest', itemIds: ['item-2'] },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects an item assigned to two vans', async () => {
    await expect(
      service.reassignRemaining(USER, 'sheet-source', {
        ...BASE_DTO,
        groups: [
          { destinationVanId: 'van-dest', itemIds: ['item-1'] },
          { destinationVanId: 'van-dest-2', itemIds: ['item-1'] },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects an item that belongs to a different sheet', async () => {
    mockPrisma.dailySheetItem.findMany.mockResolvedValue([pendingItem({ dailySheetId: 'other-sheet' })]);
    await expect(service.reassignRemaining(USER, 'sheet-source', BASE_DTO)).rejects.toThrow(BadRequestException);
  });

  it('rejects a cross-vendor item (tenant isolation)', async () => {
    mockPrisma.dailySheetItem.findMany.mockResolvedValue([
      pendingItem({ dailySheet: { ...SOURCE_SHEET, vendorId: 'other-vendor' } }),
    ]);
    await expect(service.reassignRemaining(USER, 'sheet-source', BASE_DTO)).rejects.toThrow(NotFoundException);
  });

  it('rejects an already-delivered item', async () => {
    mockPrisma.dailySheetItem.findMany.mockResolvedValue([pendingItem({ status: 'COMPLETED' })]);
    await expect(service.reassignRemaining(USER, 'sheet-source', BASE_DTO)).rejects.toThrow(ConflictException);
  });

  it('rejects an unknown/inactive destination van', async () => {
    mockPrisma.van.findMany.mockResolvedValue([]);
    await expect(service.reassignRemaining(USER, 'sheet-source', BASE_DTO)).rejects.toThrow(NotFoundException);
  });

  it('moves one group, stamping reason/note/batchId on the move log and a batch audit on the source sheet', async () => {
    const result = await service.reassignRemaining(USER, 'sheet-source', BASE_DTO);

    expect(result.movedCount).toBe(1);
    expect(result.destinations).toEqual([
      { vanId: 'van-dest', sheetId: 'sheet-dest', createdNewSheet: false, count: 1 },
    ]);
    const logData = tx.deliveryItemMoveLog.create.mock.calls[0][0].data;
    expect(logData).toMatchObject({
      itemId: 'item-1',
      fromSheetId: 'sheet-source',
      toSheetId: 'sheet-dest',
      reason: 'VAN_BREAKDOWN',
      note: 'engine seized',
      batchId: result.batchId,
    });
    expect(mockAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SHEET_REMAINING_REASSIGNED', entity: 'DailySheet', entityId: 'sheet-source' }),
    );
  });

  it('splits across two vans in ONE transaction sharing one batchId', async () => {
    mockPrisma.dailySheetItem.findMany.mockResolvedValue([
      pendingItem(),
      pendingItem({ id: 'item-2', customerId: 'cust-b', customer: { id: 'cust-b', name: 'Bob' } }),
    ]);
    mockPrisma.van.findMany.mockResolvedValue([{ id: 'van-dest' }, { id: 'van-dest-2' }]);
    tx.dailySheet.findFirst
      .mockResolvedValueOnce({ id: 'sheet-dest', isClosed: false })
      .mockResolvedValueOnce({ id: 'sheet-dest-2', isClosed: false });

    const result = await service.reassignRemaining(USER, 'sheet-source', {
      ...BASE_DTO,
      groups: [
        { destinationVanId: 'van-dest', itemIds: ['item-1'] },
        { destinationVanId: 'van-dest-2', itemIds: ['item-2'] },
      ],
    });

    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
    expect(result.movedCount).toBe(2);
    expect(result.destinations.map((d) => d.sheetId)).toEqual(['sheet-dest', 'sheet-dest-2']);
    const batchIds = tx.deliveryItemMoveLog.create.mock.calls.map((c: any) => c[0].data.batchId);
    expect(new Set(batchIds).size).toBe(1);
    expect(batchIds[0]).toBe(result.batchId);
  });

  it('propagates a closed second destination so the transaction aborts (all-or-nothing)', async () => {
    mockPrisma.dailySheetItem.findMany.mockResolvedValue([
      pendingItem(),
      pendingItem({ id: 'item-2', customerId: 'cust-b', customer: { id: 'cust-b', name: 'Bob' } }),
    ]);
    mockPrisma.van.findMany.mockResolvedValue([{ id: 'van-dest' }, { id: 'van-dest-2' }]);
    tx.dailySheet.findFirst
      .mockResolvedValueOnce({ id: 'sheet-dest', isClosed: false })
      .mockResolvedValueOnce({ id: 'sheet-dest-2', isClosed: true });

    await expect(
      service.reassignRemaining(USER, 'sheet-source', {
        ...BASE_DTO,
        groups: [
          { destinationVanId: 'van-dest', itemIds: ['item-1'] },
          { destinationVanId: 'van-dest-2', itemIds: ['item-2'] },
        ],
      }),
    ).rejects.toThrow('Cannot move to a closed sheet');
    // The throw happens inside the single $transaction callback, so a real DB
    // rolls back group 1's updates; the batch audit must NOT have been written.
    expect(mockAudit.log).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'SHEET_REMAINING_REASSIGNED' }));
  });
});

describe('DailySheetService.getReassignReport', () => {
  it('groups reason-tagged moves by reason, van and batch', async () => {
    const mockAudit = buildMockAudit();
    const { service, mockPrisma } = await buildService(mockAudit);
    mockPrisma.deliveryItemMoveLog = {
      findMany: jest.fn().mockResolvedValue([
        { reason: 'VAN_BREAKDOWN', batchId: 'b1', movedAt: new Date(), fromSheet: { van: { id: 'v1', plateNumber: 'ABC-1' } } },
        { reason: 'VAN_BREAKDOWN', batchId: 'b1', movedAt: new Date(), fromSheet: { van: { id: 'v1', plateNumber: 'ABC-1' } } },
        { reason: 'OVERLOAD', batchId: 'b2', movedAt: new Date(), fromSheet: { van: { id: 'v2', plateNumber: 'XYZ-2' } } },
      ]),
    };
    const report = await service.getReassignReport('vendor-1', '2099-01-01', '2099-01-31');
    expect(report.totalMoved).toBe(3);
    expect(report.reassignBatches).toBe(2);
    expect(report.byReason).toEqual({ VAN_BREAKDOWN: 2, OVERLOAD: 1 });
    expect(report.byVan[0]).toMatchObject({ vanId: 'v1', total: 2 });
  });
});
