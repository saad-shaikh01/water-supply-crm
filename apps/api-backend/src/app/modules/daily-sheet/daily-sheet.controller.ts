import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Patch,
  Query,
  Res,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { extname } from 'path';
import { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { DailySheetService } from './daily-sheet.service';
import { DailySheetPdfService } from './pdf/daily-sheet-pdf.service';
import { BulkImportService } from './bulk-import.service';
import { DeliveryRepricingService } from './delivery-repricing.service';
import { SheetResetService } from './sheet-reset.service';
import { DailySheetScheduleSyncService } from './daily-sheet-schedule-sync.service';
import { ApplyScheduleSyncDto, CreateSyncSheetDto, ScheduleSyncHintsQueryDto } from './dto/schedule-sync.dto';
import { SheetActionReasonDto } from './dto/sheet-action-reason.dto';
import { StorageService } from '../../common/storage/storage.service';
import { BulkImportConfirmDto } from './dto/bulk-import-confirm.dto';
import { GlobalImportConfirmDto } from './dto/global-import-confirm.dto';
import { GenerateSheetsDto } from './dto/generate-sheets.dto';
import { SubmitDeliveryDto } from './dto/submit-delivery.dto';
import { LoadOutDto } from './dto/load-out.dto';
import { CheckInDto } from './dto/check-in.dto';
import { SwapDriverDto } from './dto/swap-driver.dto';
import { CreateLoadDto } from './dto/create-load.dto';
import { CheckinLoadDto } from './dto/checkin-load.dto';
import { CorrectClosedTripDto } from './dto/correct-closed-trip.dto';
import { DailySheetQueryDto } from './dto/daily-sheet-query.dto';
import { ExportPreviewQueryDto } from './dto/export-preview-query.dto';
import { ExportCsvQueryDto } from './dto/export-csv-query.dto';
import { InsertOrderItemDto } from './dto/insert-order-item.dto';
import { AddAdhocItemDto } from './dto/add-adhoc-item.dto';
import { AddCorrectionItemDto } from './dto/add-correction-item.dto';
import { RecordWalkInDeliveryDto } from './dto/record-walk-in-delivery.dto';
import { MoveDeliveryItemsDto } from './dto/move-delivery-items.dto';
import { ReassignRemainingDto, ReassignPreviewQueryDto, ReassignReportQueryDto } from './dto/reassign-remaining.dto';
import { VoidDeliveryDto } from './dto/void-delivery.dto';
import { CorrectDeliveryDto } from './dto/correct-delivery.dto';
import { BulkRepriceDeliveriesDto } from './dto/bulk-reprice-deliveries.dto';
import { UnlockEditDto } from './dto/unlock-edit.dto';
import { RejectCloseDto } from './dto/reject-close.dto';
import { CloseSheetDto } from './dto/close-sheet.dto';
import { ForceCloseBulkDto, ForceCloseSheetDto } from './dto/force-close-sheet.dto';
import { ConfirmCrewDto } from './dto/confirm-crew.dto';
import { RequirePermissions, RequireAnyPermission } from '../../common/decorators/require-permissions.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '@water-supply-crm/types';
import { VendorBrandingService } from '../vendor-branding/vendor-branding.service';

const ALLOWED_EXCEL_MIMES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
];
const ALLOWED_DELIVERY_PHOTO_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];

@Controller('daily-sheets')
export class DailySheetController {
  constructor(
    private readonly dailySheetService: DailySheetService,
    private readonly pdfService: DailySheetPdfService,
    private readonly bulkImportService: BulkImportService,
    private readonly storage: StorageService,
    private readonly deliveryRepricingService: DeliveryRepricingService,
    private readonly branding: VendorBrandingService,
    private readonly sheetResetService: SheetResetService,
    private readonly scheduleSyncService: DailySheetScheduleSyncService,
  ) {}

  // ── Static routes MUST come before /:id ──────────────────────────────

  @Post('generate')
  @RequirePermissions('daily_sheets:generate')
  @Throttle({ short: { ttl: 1000, limit: 1 }, medium: { ttl: 60000, limit: 3 } })
  generate(@CurrentUser() user: AuthUser, @Body() dto: GenerateSheetsDto) {
    return this.dailySheetService.generate(user.vendorId, dto);
  }

  // Polling a generation job's progress belongs to the generate capability.
  @Get('generation-status/:jobId')
  @RequirePermissions('daily_sheets:generate')
  getGenerationStatus(@Param('jobId') jobId: string) {
    return this.dailySheetService.getGenerationStatus(jobId);
  }

  // Walk-in / Self-Pickup Delivery — record a delivery made off the route
  // pipeline (customer self-collected, or another channel). No van / odometer /
  // load-out / trip: the service finds-or-creates the synthetic per-vendor-per-
  // date WALK_IN sheet and appends one item. Static path → declared before /:id.
  @Post('walk-in')
  @RequirePermissions('daily_sheets:record_walk_in')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 30 } })
  recordWalkInDelivery(
    @CurrentUser() user: AuthUser,
    @Body() dto: RecordWalkInDeliveryDto,
  ) {
    return this.dailySheetService.recordWalkInDelivery(user, dto);
  }

  @Get('driver/:driverId/stats')
  @RequirePermissions('daily_sheets:view')
  getDriverStats(
    @CurrentUser() user: AuthUser,
    @Param('driverId') driverId: string,
    @Query('month') month?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
  ) {
    // DRIVER/SALESMAN (treated as an interchangeable field-driver role — see
    // crew-validation.ts's FIELD_STAFF_ROLES) can only query their own stats
    const resolvedDriverId =
      user.role === UserRole.DRIVER || user.role === UserRole.SALESMAN ? user.userId : driverId;
    return this.dailySheetService.getDriverStats(user.vendorId, resolvedDriverId, {
      month,
      dateFrom,
      dateTo,
    });
  }

  @Get('driver/:driverId')
  @RequirePermissions('daily_sheets:view')
  getSheetsByDriver(
    @CurrentUser() user: AuthUser,
    @Param('driverId') driverId: string,
    @Query('date') date?: string,
  ) {
    return this.dailySheetService.getSheetsByDriver(
      user.vendorId,
      driverId,
      date,
    );
  }

  /**
   * GET /daily-sheets/reassign-report?dateFrom&dateTo
   * Reason-tagged moves grouped by reason and by the van they left. Static
   * path - declared before /:id.
   */
  @Get('reassign-report')
  @RequirePermissions('daily_sheets:view')
  getReassignReport(@CurrentUser() user: AuthUser, @Query() query: ReassignReportQueryDto) {
    return this.dailySheetService.getReassignReport(user.vendorId, query.dateFrom, query.dateTo);
  }

  /**
   * GET /daily-sheets/destination-options?date=YYYY-MM-DD
   * Per-active-van projection for the move-customer destination picker:
   * whether a sheet already exists for that van+date, and whether it's
   * closed — lets the frontend render "will create new sheet" / "adds to
   * open sheet" / "unavailable (closed)" without N+1 requests.
   */
  @Get('destination-options')
  @RequirePermissions('daily_sheets:view')
  getDestinationOptions(@CurrentUser() user: AuthUser, @Query('date') date: string) {
    if (!date) throw new BadRequestException('date query parameter is required (YYYY-MM-DD)');
    return this.dailySheetService.getDestinationOptions(user.vendorId, date);
  }

  // ── Delivery Item Notes ───────────────────────────────────────────────────
  // Static note routes MUST come before items/:id to avoid NestJS shadowing.

  /**
   * PATCH /daily-sheets/items/move
   * Moves one or more customers' pending/failed deliveries to a different
   * van's sheet (same date or a future date), auto-creating the destination
   * sheet if it doesn't exist yet. Must stay before items/:id (line below).
   */
  @Patch('items/move')
  @RequirePermissions('daily_sheets:move_customer')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  moveDeliveryItems(@CurrentUser() user: AuthUser, @Body() dto: MoveDeliveryItemsDto) {
    return this.dailySheetService.moveDeliveryItems(user, dto);
  }

  /**
   * POST /daily-sheets/items/upload-photo
   * Upload a single "unable to deliver" evidence photo to Wasabi.
   * Returns { key } — store the key in SubmitDeliveryDto.photoKey.
   */
  @Post('items/upload-photo')
  @RequirePermissions('daily_sheets:update')
  @Throttle({ short: { ttl: 2000, limit: 5 }, medium: { ttl: 60000, limit: 30 } })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
      fileFilter: (_req, file, cb) => {
        if (ALLOWED_DELIVERY_PHOTO_EXTS.includes(extname(file.originalname).toLowerCase())) {
          cb(null, true);
        } else {
          cb(new Error('Only JPG, PNG, WEBP images are allowed for delivery photos'), false);
        }
      },
    }),
  )
  async uploadDeliveryPhoto(@CurrentUser() user: AuthUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('No file provided');
    const { key } = await this.storage.upload(
      'delivery-photos',
      file.buffer,
      file.originalname,
      file.mimetype,
      user.vendorId,
    );
    return { key };
  }

  @Get('items/:id/photo-url')
  @RequirePermissions('daily_sheets:view')
  getDeliveryPhotoUrl(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.getDeliveryPhotoUrl(user.vendorId, id);
  }

  /** GET /daily-sheets/items/:id/receipt — single delivery receipt PDF (view/print). */
  @Get('items/:id/receipt')
  @RequirePermissions('daily_sheets:view')
  async downloadDeliveryReceipt(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const pdfBuffer = await this.dailySheetService.getDeliveryReceiptPdf(
      user.vendorId,
      id,
      await this.branding.resolveForDocs(user.vendorId),
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="receipt-${id}.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.end(pdfBuffer);
  }

  /** GET /daily-sheets/items/:id/receipt-data — one delivery's receipt figures, for thermal printing. */
  @Get('items/:id/receipt-data')
  @RequirePermissions('daily_sheets:view')
  getDeliveryReceiptData(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.getDeliveryReceiptData(user.vendorId, id);
  }

  /** GET /daily-sheets/receipt-print/branding — the caller's vendor identity (logo inline), for thermal printing. */
  @Get('receipt-print/branding')
  @RequirePermissions('daily_sheets:view')
  getReceiptPrintBranding(@CurrentUser() user: AuthUser) {
    return this.branding.resolveForPrint(user.vendorId);
  }

  /**
   * POST /daily-sheets/items/:id/resend-receipt — re-push the WhatsApp PDF
   * receipt to the customer. Works for any COMPLETED item regardless of its
   * delivery date — replays that delivery's own frozen figures (see
   * DailySheetService.buildHistoricalReceiptData), so resending an old
   * receipt today never shows today's balance.
   */
  @Post('items/:id/resend-receipt')
  @RequirePermissions('daily_sheets:update')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  resendDeliveryReceipt(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.resendDeliveryReceipt(user.vendorId, id, user);
  }

  /** GET /daily-sheets/items/:id/history — edit history timeline (AuditLog, entity-scoped). */
  @Get('items/:id/history')
  @RequirePermissions('daily_sheets:view')
  getItemHistory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.getItemHistory(user.vendorId, id);
  }

  /** GET /daily-sheets/:id/audit-log — complete A-to-Z activity history for one sheet. */
  @Get(':id/audit-log')
  @RequirePermissions('daily_sheets:view')
  getAuditLog(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.getSheetAuditLog(user.vendorId, id);
  }

  // Staff override that grants edit access on a locked delivery — NOT a driver capability.
  @Patch('items/:id/unlock-edit')
  @RequirePermissions('daily_sheets:manage_edit_locks')
  @Throttle({ short: { ttl: 1000, limit: 10 }, medium: { ttl: 60000, limit: 30 } })
  unlockDeliveryEdit(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UnlockEditDto,
  ) {
    return this.dailySheetService.unlockDeliveryEdit(user, id, dto);
  }

  // Driver requests an unlock on their own delivery → part of the driver edit flow (:update).
  @Patch('items/:id/request-edit')
  @RequirePermissions('daily_sheets:update')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  requestDeliveryEdit(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.requestDeliveryEdit(user, id);
  }

  // Void a recorded stop — struck from the operational record, ledger effect
  // reversed for COMPLETED/EMPTY_ONLY. Own permission (Admin + Manager),
  // analogous to Correction Entry. Distinct verb + path from @Patch('items/:id'),
  // so ordering relative to it does not matter for routing.
  @Post('items/:id/void')
  @RequirePermissions('daily_sheets:void_delivery')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  voidDelivery(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: VoidDeliveryDto,
  ) {
    return this.dailySheetService.voidDelivery(user, id, dto);
  }

  // Edit Closed-Sheet Delivery — amend the figures of an already-recorded
  // COMPLETED/EMPTY_ONLY delivery on a CLOSED sheet, keeping it one row (vs
  // void + re-add). Reuses the Correction Entry permission (Admin-only).
  // MUST be declared before @Patch('items/:id') so the static suffix wins.
  @Patch('items/:id/correct')
  @RequirePermissions('daily_sheets:correct')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  correctClosedDelivery(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CorrectDeliveryDto,
  ) {
    return this.dailySheetService.correctClosedDelivery(user, id, dto);
  }

  // Bulk Closed Delivery Repricing — retroactive rate change on N closed
  // deliveries for one customer, management-approved. Deliberately a
  // SEPARATE flow/permission from Correction Entry (`daily_sheets:correct`,
  // driver-mistake fixes) — see delivery-repricing.service.ts. Static
  // 'bulk-reprice' segment under 'items/'; no bare @Post('items/:id') exists
  // in this controller, so there's no ordering conflict, but it's declared
  // here for readability alongside the other items/ static routes.
  @Post('items/bulk-reprice')
  @RequirePermissions('daily_sheets:reprice')
  @Throttle({ short: { ttl: 1000, limit: 3 }, medium: { ttl: 60000, limit: 10 } })
  bulkRepriceClosedDeliveries(@CurrentUser() user: AuthUser, @Body() dto: BulkRepriceDeliveriesDto) {
    return this.deliveryRepricingService.bulkReprice(user, dto);
  }

  @Patch('items/:id')
  @RequirePermissions('daily_sheets:update')
  @Throttle({ short: { ttl: 1000, limit: 10 }, medium: { ttl: 60000, limit: 60 } })
  submitDelivery(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SubmitDeliveryDto,
  ) {
    return this.dailySheetService.submitDelivery(user, id, dto);
  }

  // ── Bulk Import — all routes use static 'bulk-import/' prefix ────────

  @Get('bulk-import/template')
  @RequirePermissions('daily_sheets:bulk_import')
  async downloadSheetTemplate(
    @CurrentUser() user: AuthUser,
    @Query('sheetId') sheetId: string,
    @Res() res: Response,
  ) {
    if (!sheetId) throw new BadRequestException('sheetId query parameter is required');
    const buffer = await this.bulkImportService.generateSheetTemplate(sheetId, user.vendorId);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="import-template-${sheetId.slice(0, 8)}.xlsx"`);
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  }

  @Get('bulk-import/global-template')
  @RequirePermissions('daily_sheets:bulk_import')
  async downloadGlobalTemplate(@Res() res: Response) {
    const buffer = await this.bulkImportService.generateGlobalTemplate();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="global-import-template.xlsx"');
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  }

  @Post('bulk-import/preview')
  @RequirePermissions('daily_sheets:bulk_import')
  @Throttle({ short: { ttl: 5000, limit: 3 }, medium: { ttl: 60000, limit: 20 } })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        if (ALLOWED_EXCEL_MIMES.includes(file.mimetype)) {
          cb(null, true);
        } else {
          cb(new Error('Only .xlsx files are accepted.'), false);
        }
      },
    }),
  )
  async previewSheetImport(
    @CurrentUser() user: AuthUser,
    @Query('sheetId') sheetId: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!sheetId) throw new BadRequestException('sheetId query parameter is required');
    if (!file) throw new BadRequestException('No Excel file provided');
    return this.bulkImportService.previewSheetImport(sheetId, user.vendorId, file);
  }

  @Post('bulk-import/global-preview')
  @RequirePermissions('daily_sheets:bulk_import')
  @Throttle({ short: { ttl: 5000, limit: 3 }, medium: { ttl: 60000, limit: 20 } })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        if (ALLOWED_EXCEL_MIMES.includes(file.mimetype)) {
          cb(null, true);
        } else {
          cb(new Error('Only .xlsx files are accepted.'), false);
        }
      },
    }),
  )
  async previewGlobalImport(
    @CurrentUser() user: AuthUser,
    @Query('date') date: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    if (!date) throw new BadRequestException('date query parameter is required (YYYY-MM-DD)');
    if (!file) throw new BadRequestException('No Excel file provided');
    return this.bulkImportService.previewGlobalImport(user.vendorId, date, file);
  }

  @Post('bulk-import/confirm')
  @RequirePermissions('daily_sheets:bulk_import')
  @Throttle({ short: { ttl: 2000, limit: 1 }, medium: { ttl: 60000, limit: 10 } })
  confirmSheetImport(
    @CurrentUser() user: AuthUser,
    @Query('sheetId') sheetId: string,
    @Body() dto: BulkImportConfirmDto,
  ) {
    if (!sheetId) throw new BadRequestException('sheetId query parameter is required');
    return this.bulkImportService.confirmSheetImport(sheetId, user.vendorId, dto);
  }

  @Post('bulk-import/global-confirm')
  @RequirePermissions('daily_sheets:bulk_import')
  @Throttle({ short: { ttl: 2000, limit: 1 }, medium: { ttl: 60000, limit: 10 } })
  confirmGlobalImport(
    @CurrentUser() user: AuthUser,
    @Body() dto: GlobalImportConfirmDto,
  ) {
    return this.bulkImportService.confirmGlobalImport(user.vendorId, dto);
  }

  // ── CSV Export — static 'export/' prefix, same reasoning as bulk-import ──

  @Post('export/preview')
  @RequirePermissions('daily_sheets:export')
  getExportPreview(@CurrentUser() user: AuthUser, @Body() dto: ExportPreviewQueryDto) {
    return this.dailySheetService.getExportPreview(user.vendorId, dto);
  }

  @Get('export/csv')
  @RequirePermissions('daily_sheets:export')
  async downloadExportCsv(
    @CurrentUser() user: AuthUser,
    @Query() query: ExportCsvQueryDto,
    @Res() res: Response,
  ) {
    const csv = await this.dailySheetService.generateExportCsv(user.vendorId, query);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="daily-sheets-export-${query.date}.csv"`);
    res.end(csv);
  }

  // ── List + single ─────────────────────────────────────────────────────

  @Get(':id/receipts')
  @RequirePermissions('daily_sheets:view')
  @Throttle({ medium: { ttl: 60000, limit: 10 } })
  async downloadDeliveryReceipts(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.dailySheetService.getDeliveryReceiptsZip(
      user.vendorId,
      id,
      await this.branding.resolveForDocs(user.vendorId),
    );
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.end(buffer);
  }

  // Was unprotected (no @Roles) → now gated by daily_sheets:view.
  @Get()
  @RequirePermissions('daily_sheets:view')
  findAll(@CurrentUser() user: AuthUser, @Query() query: DailySheetQueryDto) {
    return this.dailySheetService.findAllPaginated(user.vendorId, query);
  }

  @Get('customers/:customerId/delivery-history')
  @RequirePermissions('daily_sheets:view')
  getCustomerDeliveryHistory(
    @CurrentUser() user: AuthUser,
    @Param('customerId') customerId: string,
    @Query('limit') limit?: string,
  ) {
    return this.dailySheetService.getCustomerDeliveryHistory(
      user.vendorId,
      customerId,
      limit ? parseInt(limit, 10) : 6,
    );
  }

  // Customer balance in the delivery/COD context → daily_sheets:view (driver keeps it);
  // distinct from the customer-page financial-summary (customers:view_financial, staff).
  @Get('customers/:customerId/financial-summary')
  @RequirePermissions('daily_sheets:view')
  getCustomerFinancialSummary(
    @CurrentUser() user: AuthUser,
    @Param('customerId') customerId: string,
    @Query('sheetId') sheetId: string,
  ) {
    return this.dailySheetService.getCustomerFinancialSummary(
      user.vendorId,
      customerId,
      sheetId,
    );
  }

  // Pre-close reconciliation preview — staff's direct-close review, and also
  // used by the Driver/Salesman self-close request + the Staff/Admin
  // approve-close review of it (Soft Close, Amendment R9).
  @Get(':id/reconciliation-preview')
  @RequireAnyPermission('daily_sheets:close', 'daily_sheets:request_close', 'daily_sheets:approve_close')
  getReconciliationPreview(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.getReconciliationPreview(user.vendorId, id);
  }

  // ── Schedule → open-sheet sync (docs: owner-requested 2026-12) ──────────
  // Advisory read after a customer's van/day edit: which open sheets would change?
  @Get('schedule-sync/hints')
  @RequirePermissions('daily_sheets:update')
  getScheduleSyncHints(@CurrentUser() user: AuthUser, @Query() query: ScheduleSyncHintsQueryDto) {
    return this.scheduleSyncService.getHints(user.vendorId, query.customerIds);
  }

  // A van that now has scheduled customers but no sheet today (generation skips
  // vans with an empty schedule): create it the same way the nightly job would.
  @Post('schedule-sync/create-sheet')
  @RequirePermissions('daily_sheets:generate')
  @Throttle({ short: { ttl: 1000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  createScheduleSyncSheet(@CurrentUser() user: AuthUser, @Body() dto: CreateSyncSheetDto) {
    return this.scheduleSyncService.createMissingSheet(user, dto.vanId);
  }

  @Get(':id/schedule-sync/preview')
  @RequirePermissions('daily_sheets:view')
  previewScheduleSync(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.scheduleSyncService.preview(user.vendorId, id);
  }

  @Post(':id/schedule-sync')
  @RequirePermissions('daily_sheets:update')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  applyScheduleSync(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ApplyScheduleSyncDto,
  ) {
    return this.scheduleSyncService.apply(user, id, dto);
  }

  // Was unprotected (no @Roles) → now gated by daily_sheets:view.
  @Get(':id')
  @RequirePermissions('daily_sheets:view')
  findOne(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.findOne(user.vendorId, id);
  }

  // Item management (from-order/adhoc) shares :update (accepted broadening — Batch 16 report).
  @Post(':id/items/from-order')
  @RequirePermissions('daily_sheets:update')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  insertItemFromOrder(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: InsertOrderItemDto,
  ) {
    return this.dailySheetService.insertItemFromOrder(user.vendorId, id, dto);
  }

  @Post(':id/items/adhoc')
  @RequirePermissions('daily_sheets:update')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  addAdhocItem(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AddAdhocItemDto,
  ) {
    return this.dailySheetService.addAdhocItem(user, id, dto);
  }

  // Financial correction entry — admin-only (dedicated permission).
  @Post(':id/items/correction')
  @RequirePermissions('daily_sheets:correct')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  addCorrectionItem(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AddCorrectionItemDto,
  ) {
    return this.dailySheetService.addCorrectionItem(user, id, dto);
  }

  // ── Sheet lifecycle ───────────────────────────────────────────────────

  @Patch(':id/load-out')
  @RequirePermissions('daily_sheets:load_out')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  loadOut(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: LoadOutDto,
  ) {
    return this.dailySheetService.loadOut(user.vendorId, id, dto);
  }

  @Patch(':id/check-in')
  @RequirePermissions('daily_sheets:check_in')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  checkIn(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CheckInDto,
  ) {
    return this.dailySheetService.checkIn(user.vendorId, id, dto);
  }

  // ── Stale-sheet force close (admin tool) ──
  // Reuses `daily_sheets:correct` (the admin-only financial-correction key) so no
  // new RBAC key/seed is needed. `force-close-bulk` is a static segment; none of
  // these collide with a bare `@Post(':id')`/`@Get(':id/...')` route.
  @Post('force-close-bulk')
  @RequirePermissions('daily_sheets:correct')
  @Throttle({ short: { ttl: 1000, limit: 1 }, medium: { ttl: 60000, limit: 3 } })
  forceCloseBulk(@CurrentUser() user: AuthUser, @Body() dto: ForceCloseBulkDto) {
    return this.dailySheetService.forceCloseBulk(user, dto.sheetIds, dto.reason);
  }

  @Get(':id/force-close-preview')
  @RequirePermissions('daily_sheets:correct')
  getForceClosePreview(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.getForceClosePreview(user.vendorId, id);
  }

  @Post(':id/force-close')
  @RequirePermissions('daily_sheets:correct')
  @Throttle({ short: { ttl: 1000, limit: 1 }, medium: { ttl: 60000, limit: 10 } })
  forceCloseSheet(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ForceCloseSheetDto) {
    return this.dailySheetService.forceCloseSheet(user, id, dto);
  }

  @Post(':id/close')
  @RequirePermissions('daily_sheets:close')
  @Throttle({ short: { ttl: 1000, limit: 1 }, medium: { ttl: 60000, limit: 3 } })
  closeSheet(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CloseSheetDto) {
    return this.dailySheetService.closeSheet(user.vendorId, id, user.userId, user.role, dto.actualCashHandedIn);
  }

  // ── Soft Close (Amendment R9): Driver/Salesman self-close, Staff/Admin review ──

  @Post(':id/request-close')
  @RequirePermissions('daily_sheets:request_close')
  @Throttle({ short: { ttl: 1000, limit: 1 }, medium: { ttl: 60000, limit: 3 } })
  requestClose(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: CloseSheetDto) {
    return this.dailySheetService.requestClose(user.vendorId, id, user.userId, dto.actualCashHandedIn);
  }

  @Post(':id/approve-close')
  @RequirePermissions('daily_sheets:approve_close')
  @Throttle({ short: { ttl: 1000, limit: 1 }, medium: { ttl: 60000, limit: 3 } })
  approveClose(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.approveClose(user.vendorId, id, user.userId, user.role);
  }

  @Post(':id/reject-close')
  @RequirePermissions('daily_sheets:reject_close')
  @Throttle({ short: { ttl: 1000, limit: 3 }, medium: { ttl: 60000, limit: 10 } })
  rejectClose(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: RejectCloseDto) {
    return this.dailySheetService.rejectClose(user.vendorId, id, user.userId, dto);
  }

  /**
   * GET /daily-sheets/:id/reassign-preview?date=
   * Movable stops (route order) + per-van options/load for the Van Breakdown
   * / Reassign Remaining dialog.
   */
  @Get(':id/reassign-preview')
  @RequirePermissions('daily_sheets:move_customer')
  getReassignPreview(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query() query: ReassignPreviewQueryDto,
  ) {
    return this.dailySheetService.getReassignPreview(user.vendorId, id, query.date);
  }

  /**
   * POST /daily-sheets/:id/reassign-remaining
   * Van Breakdown / Reassign Remaining - moves this sheet's open stops to one
   * or more other vans (all-or-nothing) with a mandatory reason.
   */
  @Post(':id/reassign-remaining')
  @RequirePermissions('daily_sheets:move_customer')
  @Throttle({ short: { ttl: 1000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  reassignRemaining(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: ReassignRemainingDto,
  ) {
    return this.dailySheetService.reassignRemaining(user, id, dto);
  }

  @Patch(':id/swap-assignment')
  @RequirePermissions('daily_sheets:swap_assignment')
  @Throttle({ short: { ttl: 1000, limit: 3 }, medium: { ttl: 60000, limit: 10 } })
  swapAssignment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: SwapDriverDto,
  ) {
    return this.dailySheetService.swapAssignment(user.vendorId, id, dto);
  }

  /**
   * POST /daily-sheets/:id/confirm-crew
   * Confirms today's crew — mandatory before any trip can start. Optional body
   * `{ absentUserIds }` records those roster members as ABSENT for the day
   * (Staff Attendance Phase 2) — operational only, no ledger entry.
   */
  @Post(':id/confirm-crew')
  @RequirePermissions('daily_sheets:confirm_crew')
  @Throttle({ short: { ttl: 1000, limit: 3 }, medium: { ttl: 60000, limit: 20 } })
  confirmCrew(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: ConfirmCrewDto) {
    return this.dailySheetService.confirmCrew(user.vendorId, id, user, body?.absentUserIds);
  }

  // ── Load trips (multi-trip per sheet) — driver + staff ───────────────

  @Post(':id/loads')
  @RequirePermissions('daily_sheets:load_out')
  @Throttle({ short: { ttl: 1000, limit: 3 }, medium: { ttl: 60000, limit: 20 } })
  createLoad(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: CreateLoadDto,
  ) {
    return this.dailySheetService.createLoad(user.vendorId, id, dto);
  }

  @Patch(':id/loads/:loadId/checkin')
  @RequirePermissions('daily_sheets:check_in')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  checkinLoad(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('loadId') loadId: string,
    @Body() dto: CheckinLoadDto,
  ) {
    return this.dailySheetService.checkinLoad(user, id, loadId, dto);
  }

  // Post-Close Trip Correction — amend a checked-in trip's physical counts on
  // an ALREADY-CLOSED sheet. Dedicated endpoint: does NOT relax checkinLoad's
  // isClosed guard. Admin + Manager only (daily_sheets:edit_closed_trip).
  @Patch(':id/loads/:loadId/correct-checkin')
  @RequirePermissions('daily_sheets:edit_closed_trip')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  correctClosedTrip(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('loadId') loadId: string,
    @Body() dto: CorrectClosedTripDto,
  ) {
    return this.dailySheetService.correctClosedTrip(user, id, loadId, dto);
  }

  // Trip Edit-Unlock — driver requests an unlock on their own checked-in trip
  // (part of the driver edit flow, same permission trips already use for check-in).
  @Patch(':id/loads/:loadId/request-edit')
  @RequirePermissions('daily_sheets:check_in')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  requestTripEdit(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('loadId') loadId: string,
  ) {
    return this.dailySheetService.requestTripEdit(user, id, loadId);
  }

  // Staff override that grants edit access on a locked trip — NOT a driver capability.
  @Patch(':id/loads/:loadId/unlock-edit')
  @RequirePermissions('daily_sheets:manage_edit_locks')
  @Throttle({ short: { ttl: 1000, limit: 10 }, medium: { ttl: 60000, limit: 30 } })
  unlockTripEdit(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('loadId') loadId: string,
    @Body() dto: UnlockEditDto,
  ) {
    return this.dailySheetService.unlockTripEdit(user, id, loadId, dto);
  }

  // ── Cancel & redo an OPEN sheet (reset / delete sheet, reopen / delete trip).
  // Each has its own permission, held only by Vendor Admin unless granted.
  // POST (not DELETE) for the removals so the mandatory reason travels in a body.

  @Get(':id/reset-preview')
  @RequirePermissions('daily_sheets:reset_sheet')
  getResetPreview(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sheetResetService.getResetPreview(user.vendorId, id);
  }

  @Post(':id/reset')
  @RequirePermissions('daily_sheets:reset_sheet')
  @Throttle({ short: { ttl: 1000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  resetSheet(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: SheetActionReasonDto) {
    return this.sheetResetService.resetSheet(user, id, dto.reason);
  }

  @Get(':id/delete-preview')
  @RequirePermissions('daily_sheets:delete')
  getDeletePreview(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.sheetResetService.getDeletePreview(user.vendorId, id);
  }

  @Post(':id/delete')
  @RequirePermissions('daily_sheets:delete')
  @Throttle({ short: { ttl: 1000, limit: 2 }, medium: { ttl: 60000, limit: 10 } })
  deleteSheet(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: SheetActionReasonDto) {
    return this.sheetResetService.deleteSheet(user, id, dto.reason);
  }

  @Post(':id/loads/:loadId/reopen')
  @RequirePermissions('daily_sheets:reopen_trip')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  reopenTrip(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('loadId') loadId: string,
    @Body() dto: SheetActionReasonDto,
  ) {
    return this.sheetResetService.reopenTrip(user, id, loadId, dto.reason);
  }

  @Post(':id/loads/:loadId/delete')
  @RequirePermissions('daily_sheets:delete_trip')
  @Throttle({ short: { ttl: 1000, limit: 5 }, medium: { ttl: 60000, limit: 20 } })
  deleteTrip(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('loadId') loadId: string,
    @Body() dto: SheetActionReasonDto,
  ) {
    return this.sheetResetService.deleteTrip(user, id, loadId, dto.reason);
  }

  @Get(':id/loads')
  @RequirePermissions('daily_sheets:view')
  getLoads(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.dailySheetService.getLoads(user.vendorId, id);
  }

  /** GET /daily-sheets/:id/invoice — inline PDF invoice (driver + staff, a read). */
  @Get(':id/invoice')
  @RequirePermissions('daily_sheets:view')
  async exportInvoice(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const sheet = await this.dailySheetService.findOne(user.vendorId, id);
    (sheet as any).discrepancyCaseDetails = await this.dailySheetService.getDiscrepancyCaseDetails(user.vendorId, id);
    const vehicleLog = await this.dailySheetService.getVehicleLogForSheet(user.vendorId, id);
    (sheet as any).vehicleDailyChecks = vehicleLog.vehicleDailyChecks;
    (sheet as any).fuelLogs = vehicleLog.fuelLogs;
    const pdfBuffer = await this.pdfService.generate(sheet, await this.branding.resolveForDocs(user.vendorId));

    const dateStr = new Date(sheet.date).toISOString().split('T')[0];
    const filename = `invoice-${dateStr}-${(sheet as any).van?.plateNumber ?? id}.pdf`
      .replace(/\s+/g, '-')
      .toLowerCase();

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.end(pdfBuffer);
  }

  /** GET /daily-sheets/:id/export — downloadable full-sheet PDF (staff). */
  @Get(':id/export')
  @RequirePermissions('daily_sheets:export')
  async exportPdf(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const sheet = await this.dailySheetService.findOne(user.vendorId, id);
    (sheet as any).discrepancyCaseDetails = await this.dailySheetService.getDiscrepancyCaseDetails(user.vendorId, id);
    const vehicleLog = await this.dailySheetService.getVehicleLogForSheet(user.vendorId, id);
    (sheet as any).vehicleDailyChecks = vehicleLog.vehicleDailyChecks;
    (sheet as any).fuelLogs = vehicleLog.fuelLogs;
    const pdfBuffer = await this.pdfService.generate(sheet, await this.branding.resolveForDocs(user.vendorId));

    const dateStr = new Date(sheet.date).toISOString().split('T')[0];
    const filename = `sheet-${dateStr}-${sheet.route?.name ?? id}.pdf`
      .replace(/\s+/g, '-')
      .toLowerCase();

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    res.end(pdfBuffer);
  }
}
