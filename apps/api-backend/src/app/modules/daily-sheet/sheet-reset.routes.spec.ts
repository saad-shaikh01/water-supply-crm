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
 * Cancel & redo routes over real HTTP, behind the real PermissionsGuard and the
 * same ValidationPipe options main.ts installs.
 */
describe('daily sheet cancel & redo routes', () => {
  const VENDOR = 'vendor-1';
  let app: INestApplication;
  let base: string;
  let granted: string[] = [];

  const reset = {
    getResetPreview: jest.fn(async () => ({ canReset: true })),
    resetSheet: jest.fn(async () => ({ stopsToReset: 1 })),
    getDeletePreview: jest.fn(async () => ({ canDelete: true })),
    deleteSheet: jest.fn(async () => ({ deleted: true })),
    reopenTrip: jest.fn(async () => ({ id: 'load-1' })),
    deleteTrip: jest.fn(async () => ({ deleted: true })),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [DailySheetController],
      providers: [
        { provide: DailySheetService, useValue: {} },
        { provide: SheetResetService, useValue: reset },
        { provide: DailySheetScheduleSyncService, useValue: {} },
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
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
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
  const ROUTES: [string, string, string, keyof typeof reset, unknown[]][] = [
    ['GET', 's1/reset-preview', 'daily_sheets:reset_sheet', 'getResetPreview', [VENDOR, 's1']],
    ['POST', 's1/reset', 'daily_sheets:reset_sheet', 'resetSheet', [user, 's1', 'why not']],
    ['GET', 's1/delete-preview', 'daily_sheets:delete', 'getDeletePreview', [VENDOR, 's1']],
    ['POST', 's1/delete', 'daily_sheets:delete', 'deleteSheet', [user, 's1', 'why not']],
    ['POST', 's1/loads/l1/reopen', 'daily_sheets:reopen_trip', 'reopenTrip', [user, 's1', 'l1', 'why not']],
    ['POST', 's1/loads/l1/delete', 'daily_sheets:delete_trip', 'deleteTrip', [user, 's1', 'l1', 'why not']],
  ];
  const ALL = [...new Set(ROUTES.map((r) => r[2]))];

  describe.each(ROUTES)('%s :id %s', (method, path, permission, handler, args) => {
    const body = method === 'POST' ? { reason: '  why not  ' } : undefined;

    it(`reaches its handler with ${permission}, trimming the reason`, async () => {
      granted = [permission];
      const res = await call(method, path, body);
      expect(res.status).toBeLessThan(300);
      expect(reset[handler]).toHaveBeenCalledWith(...args);
    });

    it('is refused without that exact permission, even with every neighbouring one', async () => {
      granted = [...ALL.filter((p) => p !== permission), 'daily_sheets:view', 'daily_sheets:update', 'daily_sheets:correct'];
      const res = await call(method, path, body);
      expect(res.status).toBe(403);
      expect(reset[handler]).not.toHaveBeenCalled();
    });

    it('is open to the vendor admin wildcard', async () => {
      granted = ['*'];
      expect((await call(method, path, body)).status).toBeLessThan(300);
    });
  });

  describe.each(ROUTES.filter((r) => r[0] === 'POST'))('%s :id %s reason', (method, path, _permission, handler) => {
    it.each([
      ['missing', {}],
      ['blank', { reason: '     ' }],
      ['too short', { reason: 'ab' }],
      ['too long', { reason: 'x'.repeat(501) }],
      ['not text', { reason: ['abc'] }],
      ['accompanied by an unknown field', { reason: 'why not', force: true }],
    ])('rejects a reason that is %s', async (_label, body) => {
      granted = ['*'];
      expect((await call(method, path, body)).status).toBe(400);
      expect(reset[handler]).not.toHaveBeenCalled();
    });
  });
});
