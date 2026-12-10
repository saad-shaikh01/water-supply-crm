import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DailySheetController } from './daily-sheet.controller';
import { DailySheetService } from './daily-sheet.service';
import { SheetResetService } from './sheet-reset.service';
import { DailySheetScheduleSyncService } from './daily-sheet-schedule-sync.service';
import { DailySheetPdfService } from './pdf/daily-sheet-pdf.service';
import { BulkImportService } from './bulk-import.service';
import { DeliveryRepricingService } from './delivery-repricing.service';
import { StorageService } from '../../common/storage/storage.service';
import { VendorBrandingService } from '../vendor-branding/vendor-branding.service';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { PermissionService } from '../authz/permission.service';

/**
 * Schedule-sync routes over real HTTP behind the real PermissionsGuard and the
 * ValidationPipe options main.ts installs: exact permissions, DTO validation,
 * the comma-separated customerIds transform, and that the static
 * `schedule-sync/*` routes are not swallowed by `:id`.
 */
describe('daily sheet schedule-sync routes', () => {
  const VENDOR = 'vendor-1';
  const SHEET = '8f1c2f3e-9d6a-4b7e-a1c2-3d4e5f6a7b8c';
  const C1 = '11111111-1111-4111-8111-111111111111';
  const C2 = '22222222-2222-4222-8222-222222222222';
  const VAN = '33333333-3333-4333-8333-333333333333';
  let app: INestApplication;
  let base: string;
  let granted: string[] = [];

  const sync = {
    preview: jest.fn(async () => ({ eligible: true })),
    apply: jest.fn(async () => ({ added: 1 })),
    getHints: jest.fn(async () => ({ sheets: [], missingSheets: [] })),
    createMissingSheet: jest.fn(async () => ({ sheetId: 's', created: true })),
  };
  const findOne = jest.fn(async () => ({ id: 'from-:id-route' }));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DailySheetController],
      providers: [
        { provide: DailySheetService, useValue: { findOne } },
        { provide: SheetResetService, useValue: {} },
        { provide: DailySheetScheduleSyncService, useValue: sync },
        { provide: DailySheetPdfService, useValue: {} },
        { provide: BulkImportService, useValue: {} },
        { provide: StorageService, useValue: {} },
        { provide: DeliveryRepricingService, useValue: {} },
        { provide: VendorBrandingService, useValue: {} },
        Reflector,
        { provide: PermissionService, useValue: { getEffectivePermissions: async () => granted } },
        {
          provide: APP_GUARD,
          useFactory: (r: Reflector, p: PermissionService) => new PermissionsGuard(r, p),
          inject: [Reflector, PermissionService],
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = { userId: 'u1', vendorId: VENDOR, role: 'VENDOR_ADMIN' };
      next();
    });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }),
    );
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(() => app?.close());
  beforeEach(() => jest.clearAllMocks());

  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${base}/daily-sheets/${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const user = expect.objectContaining({ userId: 'u1', vendorId: VENDOR });

  it('GET :id/schedule-sync/preview needs daily_sheets:view', async () => {
    granted = ['daily_sheets:update'];
    expect((await call('GET', `${SHEET}/schedule-sync/preview`)).status).toBe(403);
    granted = ['daily_sheets:view'];
    expect((await call('GET', `${SHEET}/schedule-sync/preview`)).status).toBe(200);
    expect(sync.preview).toHaveBeenCalledWith(VENDOR, SHEET);
  });

  describe('POST :id/schedule-sync', () => {
    it('needs daily_sheets:update', async () => {
      granted = ['daily_sheets:view', 'daily_sheets:generate'];
      expect((await call('POST', `${SHEET}/schedule-sync`, { planHash: 'abcdefgh1234' })).status).toBe(403);
      expect(sync.apply).not.toHaveBeenCalled();
    });
    it('forwards planHash + excludeCustomerIds', async () => {
      granted = ['daily_sheets:update'];
      const res = await call('POST', `${SHEET}/schedule-sync`, { planHash: 'abcdefgh1234', excludeCustomerIds: [C1] });
      expect(res.status).toBe(201);
      expect(sync.apply).toHaveBeenCalledWith(user, SHEET, { planHash: 'abcdefgh1234', excludeCustomerIds: [C1] });
    });
    it.each([
      ['missing planHash', {}],
      ['too-short planHash', { planHash: 'x' }],
      ['non-uuid exclude id', { planHash: 'abcdefgh1234', excludeCustomerIds: ['nope'] }],
      ['unknown field', { planHash: 'abcdefgh1234', evil: true }],
    ])('400 on %s', async (_n, body) => {
      granted = ['daily_sheets:update'];
      expect((await call('POST', `${SHEET}/schedule-sync`, body)).status).toBe(400);
      expect(sync.apply).not.toHaveBeenCalled();
    });
  });

  describe('GET schedule-sync/hints', () => {
    it('is not swallowed by :id, needs daily_sheets:update, and splits comma-separated ids', async () => {
      granted = ['daily_sheets:view'];
      expect((await call('GET', `schedule-sync/hints?customerIds=${C1},${C2}`)).status).toBe(403);
      granted = ['daily_sheets:update'];
      const res = await call('GET', `schedule-sync/hints?customerIds=${C1},${C2}`);
      expect(res.status).toBe(200);
      expect(sync.getHints).toHaveBeenCalledWith(VENDOR, [C1, C2]);
      expect(findOne).not.toHaveBeenCalled();
    });
    it.each([['missing', ''], ['non-uuid', '?customerIds=abc']])('400 when customerIds is %s', async (_n, qs) => {
      granted = ['daily_sheets:update'];
      expect((await call('GET', `schedule-sync/hints${qs}`)).status).toBe(400);
      expect(sync.getHints).not.toHaveBeenCalled();
    });
  });

  describe('POST schedule-sync/create-sheet', () => {
    it('needs daily_sheets:generate (not just update)', async () => {
      granted = ['daily_sheets:update'];
      expect((await call('POST', 'schedule-sync/create-sheet', { vanId: VAN })).status).toBe(403);
      granted = ['daily_sheets:generate'];
      expect((await call('POST', 'schedule-sync/create-sheet', { vanId: VAN })).status).toBe(201);
      expect(sync.createMissingSheet).toHaveBeenCalledWith(user, VAN);
    });
    it('400 on a non-uuid van', async () => {
      granted = ['daily_sheets:generate'];
      expect((await call('POST', 'schedule-sync/create-sheet', { vanId: 'x' })).status).toBe(400);
    });
  });
});
