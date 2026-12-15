import { Injectable } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import PDFDocument = require('pdfkit');
import { drawShadowShape, brandGradient, drawClippedWatermark } from '../../../common/pdf/pdf-theme.util';
import { DocBranding, imageSource } from '../../../common/pdf/doc-branding';
import { LEGACY_DOC_BRANDING } from '../../../common/pdf/legacy-dasani-branding';
import {
  PaymentBlockStyle,
  bannerColors,
  contactLines,
  drawLogoInChip,
  drawPaymentCards,
  paymentBlockHeight,
} from '../../../common/pdf/brand-draw';

// Company identity, logo and payment accounts come from the vendor's DocBranding
// (VendorBrandingService.resolveForDocs) — nothing vendor-specific is hardcoded here.

// Blue Ice brand assets — copied from apps/vendor-dashboard/public,
// bundled to dist alongside main.js via webpack `assets` config
const LOGO_PATH = path.join(__dirname, 'assets', 'blue-ice-logo.png');
const ICON_PATH = path.join(__dirname, 'assets', 'blue-ice-icon.png');

// ── Palette ────────────────────────────────────────────────────────────────
const C = {
  navy:      '#0f172a',
  navyText:  '#111827',
  accent:    '#b91c1c',
  muted:     '#6b7280',
  mutedLt:   '#9ca3af',
  border:    '#e5e7eb',
  surface:   '#f8fafc',
  text:      '#1e293b',
  textSoft:  '#374151',
  white:     '#ffffff',
  red:       '#dc2626',
  green:     '#059669',
  amber:     '#d97706',
  purple:    '#7c3aed',
  cyan:      '#0891b2',
  closeRed:  '#fca5a5',
  closeGrn:  '#86efac',
};

/**
 * A delivery row in the statement: a real DELIVERY, or an imported history CHARGE row (type HISTORICAL with
 * bottle counts - imported payment rows carry none and stay in "Other Transactions").
 */
function isDeliveryLike(t: { type: string; filledDropped?: number | null }): boolean {
  return t.type === 'DELIVERY' || (t.type === 'HISTORICAL' && t.filledDropped !== null && t.filledDropped !== undefined);
}

const PAY_STYLE: PaymentBlockStyle = {
  gap: 14, cardH: 78, extraRowH: 12, includeIban: true,
  iconSize: 20, iconX: 10, iconY: 10, iconRadius: 5, iconFont: 9, iconTextY: 15,
  titleFont: 8.5, titleY: 16, titleDx: 38, titleWSub: 48,
  bodyDx: 10, bodyDy: 38, rowStep: 12,
  labelFont: 6.5, valueFont: 7.5, labelDy: 0, valueDy: -0.5,
  walletNumFont: 13, walletNumDy: 1,
};

const TYPE_LABEL: Record<string, string> = {
  PAYMENT:    'Payment',
  ADJUSTMENT: 'Adjustment',
  COLLECTION: 'Collection',
  LOAD_OUT:   'Load Out',
  CHECK_IN:   'Check In',
  HISTORICAL: 'History',
  TAX_DEDUCTION: 'Income Tax',
};

const TYPE_COLOR: Record<string, string> = {
  PAYMENT:    C.green,
  ADJUSTMENT: C.amber,
  COLLECTION: C.purple,
  LOAD_OUT:   C.cyan,
  CHECK_IN:   C.cyan,
  HISTORICAL: C.muted,
  TAX_DEDUCTION: C.purple,
};

// ── Page geometry ───────────────────────────────────────────────────────────
const MARGIN    = 40;
const PAGE_W    = 595.28;
const PAGE_H    = 841.89;
const CONTENT_W = PAGE_W - MARGIN * 2; // 515.28
const ROW_H     = 22;
const RADIUS    = 10;
const BANNER_H  = 76;
const FOOTER_H  = 22;
const FOOTER_Y  = PAGE_H - FOOTER_H;

// ── Delivery table column geometry (both variants sum to 515.28) ───────────
// Two layouts: the plain one (unchanged from before), and a wider one that
// makes room for a "FILL RET" column — only used when at least one row in
// the statement actually has a filled-return count (whole-column hide, same
// convention as the daily sheet PDF / delivery-items-list.tsx's history table).
type DeliveryCol = { x: number; w: number };
type DeliveryCols = {
  date: DeliveryCol; trans: DeliveryCol; btl: DeliveryCol; empty: DeliveryCol;
  fret?: DeliveryCol; bal: DeliveryCol; due: DeliveryCol; recv?: DeliveryCol; amt?: DeliveryCol;
};
const DCOL_BASE: DeliveryCols = {
  date:  { x: MARGIN,       w: 95    },
  trans: { x: MARGIN + 95,  w: 55    },
  btl:   { x: MARGIN + 150, w: 50    },
  empty: { x: MARGIN + 200, w: 50    },
  bal:   { x: MARGIN + 250, w: 50    },
  due:   { x: MARGIN + 300, w: 70    },
  recv:  { x: MARGIN + 370, w: 75    },
  amt:   { x: MARGIN + 445, w: 70.28 },
};
const DCOL_WITH_FILLED: DeliveryCols = {
  date:  { x: MARGIN,       w: 85    },
  trans: { x: MARGIN + 85,  w: 50    },
  btl:   { x: MARGIN + 135, w: 45    },
  empty: { x: MARGIN + 180, w: 45    },
  fret:  { x: MARGIN + 225, w: 40    },
  bal:   { x: MARGIN + 265, w: 45    },
  due:   { x: MARGIN + 310, w: 65    },
  recv:  { x: MARGIN + 375, w: 70    },
  amt:   { x: MARGIN + 445, w: 70.28 },
};

// Period Only layouts — no AMOUNT RECV / BALANCE columns, so the remaining
// columns are widened to still span the full card (515.28).
const DCOL_PERIOD_ONLY: DeliveryCols = {
  date:  { x: MARGIN,       w: 100    },
  trans: { x: MARGIN + 100, w: 70     },
  btl:   { x: MARGIN + 170, w: 65     },
  empty: { x: MARGIN + 235, w: 65     },
  bal:   { x: MARGIN + 300, w: 65     },
  due:   { x: MARGIN + 365, w: 150.28 },
};
const DCOL_PERIOD_ONLY_WITH_FILLED: DeliveryCols = {
  date:  { x: MARGIN,       w: 90     },
  trans: { x: MARGIN + 90,  w: 65     },
  btl:   { x: MARGIN + 155, w: 55     },
  empty: { x: MARGIN + 210, w: 55     },
  fret:  { x: MARGIN + 265, w: 50     },
  bal:   { x: MARGIN + 315, w: 55     },
  due:   { x: MARGIN + 370, w: 145.28 },
};

// ── Other-transactions table column geometry (sums to 515.28) ──────────────
const OCOL = {
  date: { x: MARGIN,       w: 80     },
  type: { x: MARGIN + 80,  w: 80     },
  desc: { x: MARGIN + 160, w: 195.28 },
  amt:  { x: MARGIN + 355, w: 80     },
  bal:  { x: MARGIN + 435, w: 80.28  },
};

/** Income tax the customer withheld within the statement window (TAX_DEDUCTION rows are stored negative). */
export function totalTaxDeducted(transactions: Array<{ type: string; amount: number | null }>): number {
  return transactions.reduce((sum, t) => (t.type === 'TAX_DEDUCTION' ? sum + Math.abs(t.amount ?? 0) : sum), 0);
}

/** Running balance after whichever of `rows` comes last in the statement's order. */
function lastRunning(
  ordered: Array<{ id: string }>,
  runningAfter: Map<string, number>,
  rows: Array<{ id: string } | undefined>,
): number | undefined {
  const ids = new Set(rows.filter(Boolean).map((r) => r!.id));
  for (let i = ordered.length - 1; i >= 0; i--) {
    if (ids.has(ordered[i].id)) return runningAfter.get(ordered[i].id);
  }
  return undefined;
}

interface DeliveryRow {
  date: Date;
  trans: string;
  btlDelivered: number;
  emptyPickup: number;
  /** Already-filled bottles taken back from the customer (account closing /
   * excess stock return) — see daily-sheet.service.ts submitDelivery. Distinct
   * from emptyPickup; shown in its own column only when at least one row has it. */
  filledPickup: number;
  bottleBalance: number | null;
  amountDue: number;
  amountReceived: number;
  runningBalance: number;
  // Bulk Closed Delivery Repricing — the real row id + eligibility, so the
  // on-screen statement (customer-detail.tsx) can offer per-row selection.
  // `trans` above stays a display-only truncated Transaction.id slice; this is
  // the actual DailySheetItem.id the bulk-reprice endpoint takes.
  dailySheetItemId: string | null;
  pricePerBottle: number | null;
  repriceEligible: boolean;
}

interface OtherRow {
  date: Date;
  type: string;
  description: string;
  amount: number;
  runningBalance: number;
}

/** One renderable line in the delivery card: previous-balance / a delivery / the totals row */
type DeliveryLine =
  | { kind: 'prev'; openingBalance: number }
  | { kind: 'row'; row: DeliveryRow; index: number }
  | { kind: 'total'; rows: DeliveryRow[]; openingBalance: number };

@Injectable()
export class CustomerStatementPdfService {
  async generate(data: {
    customer: any;
    transactions: any[];
    openingBalance: number;
    closingBalance: number;
    period: string;
    month?: string;
    /** End month of a multi-month range statement (omit/equal to `month` for a single month). */
    toMonth?: string;
    /** Customer's actual assigned rate (custom price if set, else product base price). */
    ratePerBottle?: number;
    /** Strip the carried-forward opening balance out of the delivery table (no
     * "Previous Balance" row, running balance is this period's own activity
     * only). The BALANCE DUE chip is unaffected — it always uses `closingBalance`. */
    periodOnly?: boolean;
    /** Omit for the legacy Dasani/Blue Ice identity (see DocBranding). */
    branding?: DocBranding;
  }): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({
        margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: 6 },
        size: 'A4',
        bufferPages: true,
      });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('error', reject);
      doc.on('end', () => resolve(Buffer.concat(chunks)));

      this.drawContent(doc, data);

      const { count } = doc.bufferedPageRange();
      for (let i = 0; i < count; i++) {
        doc.switchToPage(i);
        this.drawPageFooter(doc, i + 1, count);
      }

      doc.flushPages();
      doc.end();
    });
  }

  // ── Document flow ──────────────────────────────────────────────────────────
  private drawContent(doc: PDFKit.PDFDocument, data: any): void {
    const { customer, transactions, openingBalance, closingBalance, month, toMonth, periodOnly } = data;
    const rowsOpeningBalance = periodOnly ? 0 : openingBalance;
    const { deliveryRows, otherRows, ratePerBottle: computedRatePerBottle } = this.buildRows(transactions, rowsOpeningBalance);
    const ratePerBottle = data.ratePerBottle ?? computedRatePerBottle;
    const isRange = !!toMonth && toMonth !== month;
    const branding: DocBranding = data.branding ?? LEGACY_DOC_BRANDING;

    this.drawBrandBanner(doc, branding);
    doc.y += 18;
    this.drawSectionTitle(doc, isRange ? 'STATEMENT' : 'MONTHLY STATEMENT');
    doc.y += 12;
    // Period Only's BALANCE DUE chip is this period's own net movement
    // (closing − opening), not the customer's true all-time outstanding —
    // otherwise the table reads "just this period" while the chip reads
    // "everything", which is exactly the confusion this mode exists to avoid.
    // Period Only's chip shows the plain total of this period's delivery amounts.
    const taxTotal = totalTaxDeducted(transactions);
    const periodTotal = deliveryRows.reduce((sum, r) => sum + r.amountDue, 0);
    const chipBalance = periodOnly ? periodTotal - taxTotal : closingBalance;
    this.drawInfoCards(doc, customer, month, toMonth, chipBalance, ratePerBottle, !!periodOnly);

    doc.y += 18;
    doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(13)
      .text('Delivery History', MARGIN, doc.y, { lineBreak: false });
    if (periodOnly) {
      doc.y += 13;
      doc.fillColor(C.muted).font('Helvetica-Oblique').fontSize(7.5)
        .text("Shows this period's activity only — see Balance Due above for total outstanding.", MARGIN, doc.y, { width: CONTENT_W, lineBreak: false });
    }
    doc.y += 20;
    const showFilled = deliveryRows.some((r) => r.filledPickup > 0);
    this.drawDeliveryCard(doc, deliveryRows, rowsOpeningBalance, periodOnly ? (showFilled ? DCOL_PERIOD_ONLY_WITH_FILLED : DCOL_PERIOD_ONLY) : (showFilled ? DCOL_WITH_FILLED : DCOL_BASE), !!periodOnly, imageSource(branding.icon ?? branding.logo, ICON_PATH));

    // Customers who withhold income tax: state it under the delivery table so
    // Balance = Due − Received − Tax is visible. Nothing drawn when there is none.
    if (taxTotal > 0) {
      doc.y += 8;
      this.drawTaxSummary(
        doc,
        periodOnly
          ? [
              { label: 'Total', value: periodTotal },
              { label: 'Less: Income Tax Deducted', value: taxTotal },
              { label: 'Net Payable', value: periodTotal - taxTotal },
            ]
          : [{ label: 'Income Tax Deducted (this period)', value: taxTotal }],
      );
    }

    // Period Only is deliveries-only: payments / adjustments etc. are left out.
    if (otherRows.length && !periodOnly) {
      doc.y += 18;
      doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(13)
        .text('Other Transactions', MARGIN, doc.y, { lineBreak: false });
      doc.y += 20;
      this.drawOtherCard(doc, otherRows);
    }

    doc.y += 18;
    this.drawThankYouFooter(doc, branding);
  }

  // ── Row building / grouping ──────────────────────────────────────────────
  // Public so the customer service can reuse the exact same grouping / running
  // balance logic to serve an on-screen (JSON) statement without re-implementing it.
  buildRows(
    transactions: any[],
    openingBalance: number,
  ): { deliveryRows: DeliveryRow[]; otherRows: OtherRow[]; ratePerBottle: number } {
    const runningAfter = new Map<string, number>();
    let running = openingBalance;
    for (const t of transactions) {
      running += t.amount ?? 0;
      runningAfter.set(t.id, running);
    }

    const paymentByItemId = new Map<string, any>();
    const taxByItemId = new Map<string, any>();
    for (const t of transactions) {
      if (t.type === 'PAYMENT' && t.dailySheetItemId) {
        paymentByItemId.set(t.dailySheetItemId, t);
      }
      if (t.type === 'TAX_DEDUCTION' && t.dailySheetItemId) {
        taxByItemId.set(t.dailySheetItemId, t);
      }
    }

    const consumedPaymentIds = new Set<string>();
    const deliveryRows: DeliveryRow[] = [];
    let totalBottleAmount = 0;
    let totalBottles = 0;

    for (const t of transactions) {
      if (!isDeliveryLike(t)) continue;
      const paired = t.dailySheetItemId ? paymentByItemId.get(t.dailySheetItemId) : undefined;
      if (paired) consumedPaymentIds.add(paired.id);

      const amountDue = t.amount ?? 0;
      const filledDropped = t.filledDropped ?? 0;
      totalBottleAmount += amountDue;
      totalBottles += filledDropped;

      const dsi = t.dailySheetItem;
      const tax = t.dailySheetItemId ? taxByItemId.get(t.dailySheetItemId) : undefined;
      deliveryRows.push({
        date: t.createdAt,
        trans: t.id.slice(-6).toUpperCase(),
        btlDelivered: filledDropped,
        emptyPickup: t.emptyReceived ?? 0,
        filledPickup: t.filledReceived ?? 0,
        bottleBalance: dsi?.bottleBalanceAfter ?? null,
        amountDue,
        amountReceived: paired ? Math.abs(paired.amount ?? 0) : 0,
        // The stop's balance is after ALL of its rows; ties in createdAt give no order.
        runningBalance: lastRunning(transactions, runningAfter, [t, paired, tax]) ?? running,
        dailySheetItemId: t.dailySheetItemId ?? null,
        pricePerBottle: dsi?.pricePerBottle ?? null,
        repriceEligible:
          !!dsi &&
          dsi.dailySheet?.isClosed === true &&
          !dsi.voidedAt &&
          (dsi.status === 'COMPLETED' || dsi.status === 'EMPTY_ONLY'),
      });
    }

    const otherRows: OtherRow[] = transactions
      .filter((t) => !isDeliveryLike(t) && !consumedPaymentIds.has(t.id))
      .map((t) => ({
        date: t.createdAt,
        type: TYPE_LABEL[t.type] ?? t.type,
        description: t.description ?? t.product?.name ?? '—',
        amount: t.amount ?? 0,
        runningBalance: runningAfter.get(t.id) ?? running,
      }));

    const ratePerBottle = totalBottles > 0 ? totalBottleAmount / totalBottles : 0;

    return { deliveryRows, otherRows, ratePerBottle };
  }

  // ── Soft-shadow rounded card background ─────────────────────────────────────
  private shadowCard(doc: PDFKit.PDFDocument, x: number, y: number, w: number, h: number): void {
    drawShadowShape(doc, x, y, w, h, RADIUS, C.white, { shadowColor: C.navy, borderColor: C.border });
  }

  // ── Brand banner: gradient card with logo box (left) + company identity (right) ─
  private drawBrandBanner(doc: PDFKit.PDFDocument, branding: DocBranding): void {
    const y = MARGIN;
    const h = BANNER_H;

    drawShadowShape(doc, MARGIN, y, CONTENT_W, h, RADIUS, brandGradient(doc, MARGIN, y, CONTENT_W, h, bannerColors(branding)), {
      shadowColor: C.navy,
      shadowOpacity: 0.13,
    });

    // White logo chip (only when the vendor has a logo)
    if (branding.logo) {
      const chipW = 118;
      const chipH = 48;
      const chipX = MARGIN + 14;
      const chipY = y + (h - chipH) / 2;
      doc.roundedRect(chipX, chipY, chipW, chipH, 8).fill(C.white);
      drawLogoInChip(doc, branding.logo, LOGO_PATH, { x: chipX, y: chipY, w: chipW, h: chipH, padX: 8, padY: 10 });
    }

    // Company identity — right-aligned; missing lines are simply not drawn
    doc.fillColor(C.white).font('Helvetica-Bold').fontSize(15)
      .text(branding.name, MARGIN, y + 16, { width: CONTENT_W - 14, align: 'right', lineBreak: false });
    if (branding.address) {
      doc.fillColor('#ffffff', 0.82).font('Helvetica').fontSize(8)
        .text(branding.address, MARGIN, y + 35, { width: CONTENT_W - 14, align: 'right', lineBreak: false });
    }
    if (branding.phones) {
      doc.fillColor('#ffffff', 0.82).font('Helvetica').fontSize(8)
        .text(branding.phones, MARGIN, y + 47, { width: CONTENT_W - 14, align: 'right', lineBreak: false });
    }

    doc.y = y + h + 3;
  }

  // ── Document heading: accent bar + label ────────────────────────────────────
  private drawSectionTitle(doc: PDFKit.PDFDocument, label: string): void {
    const y = doc.y;
    doc.roundedRect(MARGIN, y, 4, 16, 2).fill(C.accent);
    doc.fillColor(C.navy).font('Helvetica-Bold').fontSize(13)
      .text(label, MARGIN + 12, y + 1, { lineBreak: false });
    doc.y = y + 16;
  }

  // ── Single info card: customer | period/billing details | due-amount chip ──
  private drawInfoCards(
    doc: PDFKit.PDFDocument,
    customer: any,
    month: string | undefined,
    toMonth: string | undefined,
    closingBalance: number,
    ratePerBottle: number,
    totalAmountMode = false,
  ): void {
    const y     = doc.y;
    const boxH  = 92;
    const col1W = 185;
    const col3W = 145;
    const col2W = CONTENT_W - col1W - col3W;
    const x1 = MARGIN;
    const x2 = MARGIN + col1W;
    const x3 = MARGIN + col1W + col2W;

    this.shadowCard(doc, MARGIN, y, CONTENT_W, boxH);
    doc.moveTo(x2, y + 12).lineTo(x2, y + boxH - 12).strokeColor(C.border).lineWidth(0.75).stroke();
    doc.moveTo(x3, y + 12).lineTo(x3, y + boxH - 12).strokeColor(C.border).lineWidth(0.75).stroke();

    // COL 1 — customer identity (bounded + ellipsis so long names/addresses never
    // overflow into the divider or the phone line below)
    const col1TextW = col1W - 24;

    // Customer code — plain label/value line above the name, same bold treatment as the name
    doc.fillColor(C.muted).font('Helvetica').fontSize(8)
      .text('Customer Code: ', x1 + 14, y + 10, { continued: true, lineBreak: false })
      .fillColor(C.navyText).font('Helvetica-Bold')
      .text(customer.customerCode ?? '—', { lineBreak: false });

    doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(11.5)
      .text(customer.name ?? '—', x1 + 14, y + 24, { width: col1TextW, height: 14, ellipsis: true });
    doc.fillColor(C.muted).font('Helvetica').fontSize(8)
      .text(customer.address ?? '—', x1 + 14, y + 44, { width: col1TextW, height: 18, ellipsis: true });
    doc.fillColor(C.muted).font('Helvetica').fontSize(8)
      .text(customer.phoneNumber ?? '—', x1 + 14, y + 66, { width: col1TextW, height: 10, ellipsis: true });

    // COL 2 — period + billing details
    const fromTo = month ? this.monthBounds(month, toMonth) : null;
    const rows: [string, string][] = [
      ['From',         fromTo?.from ?? '—'],
      ['To',           fromTo?.to ?? '—'],
      ['Cust Type',    customer.paymentType === 'MONTHLY' ? 'Monthly' : 'Cash'],
      ['Rate Per Btl', ratePerBottle > 0 ? `Rs. ${ratePerBottle.toFixed(0)}` : '—'],
    ];
    const rowH = (boxH - 16) / rows.length;
    rows.forEach(([lbl, val], i) => {
      const ry = y + 8 + i * rowH;
      doc.fillColor(C.muted).font('Helvetica').fontSize(7.5)
        .text(lbl, x2 + 12, ry + rowH / 2 - 4, { width: col2W * 0.48, lineBreak: false });
      doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(8.5)
        .text(val, x2, ry + rowH / 2 - 4, { width: col2W - 14, align: 'right', lineBreak: false });
    });

    // COL 3 — bold due-amount chip
    const chipPad = 8;
    const chipX = x3 + chipPad;
    const chipY = y + chipPad;
    const chipW = col3W - chipPad * 2;
    const chipH = boxH - chipPad * 2;
    // closingBalance > 0 means the customer owes money; <= 0 means they're paid up
    // or in credit — showing "BALANCE DUE" with the absolute amount in that case
    // would be misleading, so the label and color flip accordingly.
    const isCredit = !totalAmountMode && closingBalance < 0;
    const chipLabel = totalAmountMode ? 'TOTAL AMOUNT' : isCredit ? 'CREDIT BALANCE' : 'BALANCE DUE';
    const chipAmountColor = isCredit ? C.closeGrn : C.white;
    doc.roundedRect(chipX, chipY, chipW, chipH, 8).fill(C.navy);
    doc.fillColor('#ffffff', 0.75).font('Helvetica').fontSize(7)
      .text(chipLabel, chipX, chipY + chipH / 2 - 14, { width: chipW, align: 'center', lineBreak: false });
    doc.fillColor(chipAmountColor).font('Helvetica-Bold').fontSize(16)
      .text(`Rs. ${this.absFmt(closingBalance)}`, chipX, chipY + chipH / 2 + 4, { width: chipW, align: 'center', lineBreak: false });

    doc.y = y + boxH;
  }

  // ── Delivery card (paginates with its own shadow card per page) ────────────
  private drawDeliveryCard(doc: PDFKit.PDFDocument, rows: DeliveryRow[], openingBalance: number, cols: DeliveryCols, periodOnly = false, watermark: Buffer | string | null = null): void {
    const lines: DeliveryLine[] = [];
    if (!periodOnly) lines.push({ kind: 'prev', openingBalance });
    rows.forEach((row, index) => lines.push({ kind: 'row', row, index }));
    lines.push({ kind: 'total', rows, openingBalance });

    this.drawCardTable<DeliveryLine>(
      doc,
      lines,
      ROW_H,
      (x, y, w) => this.drawDeliveryTableHeader(doc, x, y, w, cols),
      (line, x, y) => this.drawDeliveryLine(doc, line, x, y, cols),
      { watermark },
    );

    if (!rows.length) {
      doc.fillColor(C.muted).font('Helvetica').fontSize(8.5)
        .text('No deliveries recorded for this period.', MARGIN, doc.y + 8, { width: CONTENT_W, align: 'center' });
      doc.y += 24;
    }
  }

  private drawDeliveryTableHeader(doc: PDFKit.PDFDocument, x: number, y: number, w: number, cols: DeliveryCols): void {
    doc.moveTo(x + 10, y + ROW_H).lineTo(x + w - 10, y + ROW_H).strokeColor(C.border).lineWidth(0.75).stroke();
    doc.fillColor(C.muted).font('Helvetica-Bold').fontSize(6.5);
    doc.text('DATE',        cols.date.x  + 6, y + 7, { width: cols.date.w  - 4, lineBreak: false });
    doc.text('TRANS#',      cols.trans.x + 3, y + 7, { width: cols.trans.w - 4, lineBreak: false });
    doc.text('BTL DEL',     cols.btl.x   + 3, y + 7, { width: cols.btl.w   - 4, align: 'right', lineBreak: false });
    doc.text('EMPTY PKUP',  cols.empty.x + 3, y + 7, { width: cols.empty.w - 4, align: 'right', lineBreak: false });
    if (cols.fret) {
      doc.text('FILL RET',  cols.fret.x + 3, y + 7, { width: cols.fret.w - 4, align: 'right', lineBreak: false });
    }
    doc.text('BAL BTL',     cols.bal.x   + 3, y + 7, { width: cols.bal.w   - 4, align: 'right', lineBreak: false });
    doc.text(cols.recv ? 'AMOUNT DUE' : 'AMOUNT', cols.due.x + 3, y + 7, { width: cols.due.w - 6, align: 'right', lineBreak: false });
    if (cols.recv) {
      doc.text('AMOUNT RECV', cols.recv.x  + 3, y + 7, { width: cols.recv.w  - 6, align: 'right', lineBreak: false });
    }
    if (cols.amt) {
      doc.text('BALANCE',     cols.amt.x   + 3, y + 7, { width: cols.amt.w   - 10, align: 'right', lineBreak: false });
    }
  }

  private drawDeliveryLine(doc: PDFKit.PDFDocument, line: DeliveryLine, x: number, y: number, cols: DeliveryCols): void {
    if (line.kind === 'prev') {
      doc.fillColor(C.textSoft).font('Helvetica-Oblique').fontSize(7.5)
        .text('Previous Month Balance', cols.date.x + 6, y + 7, { width: cols.trans.x + cols.trans.w - cols.date.x - 6, lineBreak: false });
      doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
        .text(this.rs(line.openingBalance), cols.due.x + 3, y + 7, { width: cols.due.w - 6, align: 'right', lineBreak: false });
      if (cols.amt) {
        doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
          .text(this.rs(line.openingBalance), cols.amt.x + 3, y + 7, { width: cols.amt.w - 10, align: 'right', lineBreak: false });
      }
      doc.moveTo(x + 10, y + ROW_H).lineTo(x + CONTENT_W - 10, y + ROW_H)
        .strokeColor(C.border).lineWidth(0.5).stroke();
      return;
    }

    if (line.kind === 'row') {
      const { row, index } = line;
      if (index % 2 !== 0) {
        const last = cols.amt ?? cols.due;
        doc.rect(x + 1, y, (last.x + last.w) - MARGIN - 2, ROW_H).fill(C.surface);
      }
      const ty = y + 7;
      const dateStr = new Date(row.date).toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' });

      doc.fillColor(C.textSoft).font('Helvetica').fontSize(7.5)
        .text(dateStr, cols.date.x + 6, ty, { width: cols.date.w - 4, lineBreak: false });
      doc.fillColor(C.mutedLt).font('Helvetica').fontSize(7.5)
        .text(row.trans, cols.trans.x + 3, ty, { width: cols.trans.w - 4, lineBreak: false });
      doc.fillColor(C.text).font('Helvetica').fontSize(7.5)
        .text(`${row.btlDelivered}`, cols.btl.x + 3, ty, { width: cols.btl.w - 4, align: 'right', lineBreak: false });
      doc.fillColor(C.text).font('Helvetica').fontSize(7.5)
        .text(`${row.emptyPickup}`, cols.empty.x + 3, ty, { width: cols.empty.w - 4, align: 'right', lineBreak: false });
      if (cols.fret) {
        doc.fillColor(C.cyan).font('Helvetica').fontSize(7.5)
          .text(`${row.filledPickup}`, cols.fret.x + 3, ty, { width: cols.fret.w - 4, align: 'right', lineBreak: false });
      }
      doc.fillColor(C.text).font('Helvetica').fontSize(7.5)
        .text(row.bottleBalance != null ? `${row.bottleBalance}` : '—', cols.bal.x + 3, ty, { width: cols.bal.w - 4, align: 'right', lineBreak: false });
      doc.fillColor(C.text).font('Helvetica-Bold').fontSize(7.5)
        .text(this.rs(row.amountDue), cols.due.x + 3, ty, { width: cols.due.w - 6, align: 'right', lineBreak: false });
      if (cols.recv && row.amountReceived > 0) {
        doc.fillColor(C.green).font('Helvetica-Bold').fontSize(7.5)
          .text(this.rs(row.amountReceived), cols.recv.x + 3, ty, { width: cols.recv.w - 6, align: 'right', lineBreak: false });
      }
      if (cols.amt) {
        doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
          .text(this.rs(row.runningBalance), cols.amt.x + 3, ty, { width: cols.amt.w - 10, align: 'right', lineBreak: false });
      }
      return;
    }

    // totals row
    const { rows, openingBalance } = line;
    const totalDue     = openingBalance + rows.reduce((s, r) => s + r.amountDue, 0);
    const totalRecv    = rows.reduce((s, r) => s + r.amountReceived, 0);
    const totalBtl     = rows.reduce((s, r) => s + r.btlDelivered, 0);
    const totalEmpty   = rows.reduce((s, r) => s + r.emptyPickup, 0);
    const totalFilled  = rows.reduce((s, r) => s + r.filledPickup, 0);
    const finalBalance = rows.length ? rows[rows.length - 1].runningBalance : openingBalance;

    doc.moveTo(x + 10, y).lineTo(x + CONTENT_W - 10, y).strokeColor(C.navyText).lineWidth(1).stroke();
    const ty = y + 7;
    doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
      .text('TOTAL', cols.date.x + 6, ty, { width: cols.date.w + cols.trans.w - 6, lineBreak: false });
    doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
      .text(`${totalBtl}`, cols.btl.x + 3, ty, { width: cols.btl.w - 4, align: 'right', lineBreak: false });
    doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
      .text(`${totalEmpty}`, cols.empty.x + 3, ty, { width: cols.empty.w - 4, align: 'right', lineBreak: false });
    if (cols.fret) {
      doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
        .text(`${totalFilled}`, cols.fret.x + 3, ty, { width: cols.fret.w - 4, align: 'right', lineBreak: false });
    }
    doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
      .text(this.rs(totalDue), cols.due.x + 3, ty, { width: cols.due.w - 6, align: 'right', lineBreak: false });
    if (cols.recv) {
      doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
        .text(this.rs(totalRecv), cols.recv.x + 3, ty, { width: cols.recv.w - 6, align: 'right', lineBreak: false });
    }
    if (cols.amt) {
      doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
        .text(this.rs(finalBalance), cols.amt.x + 3, ty, { width: cols.amt.w - 10, align: 'right', lineBreak: false });
    }
  }

  private drawTaxSummary(doc: PDFKit.PDFDocument, lines: Array<{ label: string; value: number }>): void {
    const lineH = 16;
    const h = lines.length * lineH + 8;
    if (doc.y + h > PAGE_H - MARGIN) doc.addPage();
    const y = doc.y;
    this.shadowCard(doc, MARGIN, y, CONTENT_W, h);
    lines.forEach((line, i) => {
      const ty = y + 8 + i * lineH;
      doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(8)
        .text(line.label, MARGIN + 12, ty, { width: CONTENT_W / 2, lineBreak: false });
      doc.text(this.rs(line.value), MARGIN + CONTENT_W / 2, ty, { width: CONTENT_W / 2 - 12, align: 'right', lineBreak: false });
    });
    doc.y = y + h;
  }

  // ── Other transactions card ─────────────────────────────────────────────────
  private drawOtherCard(doc: PDFKit.PDFDocument, rows: OtherRow[]): void {
    this.drawCardTable<OtherRow>(
      doc,
      rows,
      ROW_H,
      (x, y, w) => this.drawOtherTableHeader(doc, x, y, w),
      (row, x, y, index) => this.drawOtherLine(doc, row, x, y, index),
    );
  }

  private drawOtherTableHeader(doc: PDFKit.PDFDocument, x: number, y: number, w: number): void {
    doc.moveTo(x + 10, y + ROW_H).lineTo(x + w - 10, y + ROW_H).strokeColor(C.border).lineWidth(0.75).stroke();
    doc.fillColor(C.muted).font('Helvetica-Bold').fontSize(6.5);
    doc.text('DATE',        OCOL.date.x + 6, y + 7, { width: OCOL.date.w - 4, lineBreak: false });
    doc.text('TYPE',        OCOL.type.x + 3, y + 7, { width: OCOL.type.w - 4, lineBreak: false });
    doc.text('DESCRIPTION', OCOL.desc.x + 3, y + 7, { width: OCOL.desc.w - 4, lineBreak: false });
    doc.text('AMOUNT',      OCOL.amt.x  + 3, y + 7, { width: OCOL.amt.w  - 6, align: 'right', lineBreak: false });
    doc.text('BALANCE',     OCOL.bal.x  + 3, y + 7, { width: OCOL.bal.w  - 10, align: 'right', lineBreak: false });
  }

  private drawOtherLine(doc: PDFKit.PDFDocument, row: OtherRow, x: number, y: number, index: number): void {
    if (index % 2 !== 0) {
      doc.rect(x + 1, y, (OCOL.bal.x + OCOL.bal.w) - MARGIN - 2, ROW_H).fill(C.surface);
    }
    const ty = y + 7;
    const dateStr = new Date(row.date).toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' });
    const typeColor = TYPE_COLOR[row.type] ?? C.muted;

    doc.fillColor(C.textSoft).font('Helvetica').fontSize(7.5)
      .text(dateStr, OCOL.date.x + 6, ty, { width: OCOL.date.w - 4, lineBreak: false });
    doc.fillColor(typeColor).font('Helvetica-Bold').fontSize(7.5)
      .text(row.type, OCOL.type.x + 3, ty, { width: OCOL.type.w - 4, lineBreak: false });
    doc.fillColor(C.text).font('Helvetica').fontSize(7.5)
      .text(row.description, OCOL.desc.x + 3, ty, { width: OCOL.desc.w - 4, lineBreak: false });

    const amtColor = row.amount > 0 ? C.red : C.green;
    doc.fillColor(amtColor).font('Helvetica-Bold').fontSize(7.5)
      .text(this.rs(Math.abs(row.amount)), OCOL.amt.x + 3, ty, { width: OCOL.amt.w - 6, align: 'right', lineBreak: false });
    doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(7.5)
      .text(this.rs(row.runningBalance), OCOL.bal.x + 3, ty, { width: OCOL.bal.w - 10, align: 'right', lineBreak: false });
  }

  /** Generic paginated card-table: draws a shadow card per page, fitting as many lines as remain. */
  private drawCardTable<T>(
    doc: PDFKit.PDFDocument,
    lines: T[],
    headerH: number,
    drawHeader: (x: number, y: number, w: number) => void,
    drawLine: (line: T, x: number, y: number, index: number) => void,
    opts: { watermark?: Buffer | string | null } = {},
  ): void {
    let drawn = 0;
    while (drawn < lines.length) {
      const availH = FOOTER_Y - 16 - doc.y;
      const maxLines = Math.max(1, Math.floor((availH - headerH) / ROW_H));
      const linesThisCard = Math.min(maxLines, lines.length - drawn);
      const cardH = headerH + linesThisCard * ROW_H + 6;
      const cardY = doc.y;

      this.shadowCard(doc, MARGIN, cardY, CONTENT_W, cardH);
      if (opts.watermark && drawn === 0) {
        drawClippedWatermark(doc, opts.watermark, MARGIN, cardY, CONTENT_W, cardH);
      }
      drawHeader(MARGIN, cardY + 6, CONTENT_W);
      for (let li = 0; li < linesThisCard; li++) {
        drawLine(lines[drawn + li], MARGIN, cardY + 6 + headerH + li * ROW_H, drawn + li);
      }

      drawn += linesThisCard;
      doc.y = cardY + cardH;
      if (drawn < lines.length) {
        doc.addPage();
        doc.y = MARGIN;
      }
    }
  }

  // ── Thank-you / payment footer (appears once at end of document) ───────────
  private drawThankYouFooter(doc: PDFKit.PDFDocument, branding: DocBranding): void {
    const accounts = branding.paymentAccounts;
    const contacts = contactLines(branding);
    // 165 = legacy height of the whole block (one row of 78pt cards); other layouts scale from it.
    const need = accounts.length
      ? 165 - PAY_STYLE.cardH + paymentBlockHeight(accounts, PAY_STYLE)
      : 40 + contacts.length * 11 + (branding.footerNote ? 14 : 0);
    if (doc.y + need > FOOTER_Y - 10) { doc.addPage(); doc.y = MARGIN; }
    const y = doc.y;

    doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(10)
      .text('Thank you for your business with us!', MARGIN, y, { width: CONTENT_W, align: 'center' });

    let cy: number;
    if (accounts.length) {
      doc.fillColor(C.muted).font('Helvetica').fontSize(8)
        .text(`Please make all payments to ${branding.payTo}`, MARGIN, doc.y + 3, { width: CONTENT_W, align: 'center' });

      doc.fillColor(C.navyText).font('Helvetica-Bold').fontSize(8.5)
        .text('FOR ONLINE PAYMENTS', MARGIN, doc.y + 16, { width: CONTENT_W, align: 'center', lineBreak: false });

      const bottom = drawPaymentCards(doc, accounts, doc.y + 14, MARGIN, CONTENT_W, PAY_STYLE, {
        navy: C.navy, navyText: C.navyText, muted: C.muted, white: C.white, border: C.border,
        cyan: C.cyan, green: C.green, amber: C.amber, purple: C.purple, radius: RADIUS,
      });
      cy = bottom + 12;
    } else {
      cy = doc.y + 12;
    }

    contacts.forEach((line, i) => {
      doc.fillColor(line.bold ? C.navyText : C.muted).font(line.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.5)
        .text(line.text, MARGIN, cy + i * 11, { width: CONTENT_W, align: 'right', lineBreak: false });
    });
    let end = cy + Math.max(0, contacts.length - 1) * 11 + 10;
    if (branding.footerNote) {
      doc.fillColor(C.muted).font('Helvetica-Oblique').fontSize(7)
        .text(branding.footerNote, MARGIN, end + 2, { width: CONTENT_W, align: 'center', lineBreak: false });
      end += 14;
    }
    doc.y = end;
  }

  // ── Per-page footer (page number + timestamp) ───────────────────────────────
  private drawPageFooter(doc: PDFKit.PDFDocument, pageNum: number, totalPages: number): void {
    const stamp = new Date().toLocaleString('en-PK', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Karachi' });
    doc.fillColor(C.mutedLt).font('Helvetica').fontSize(6.5)
      .text(`Generated ${stamp}`, MARGIN, FOOTER_Y + 6, { lineBreak: false });
    doc.fillColor(C.mutedLt).font('Helvetica-Bold').fontSize(6.5)
      .text(`Page ${pageNum} of ${totalPages}`, MARGIN, FOOTER_Y + 6, { width: CONTENT_W, align: 'right', lineBreak: false });
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────
  private monthBounds(month: string, toMonth?: string): { from: string; to: string } {
    const [year, mon] = month.split('-').map(Number);
    const [endYear, endMon] = (toMonth ?? month).split('-').map(Number);
    const from = new Date(year, mon - 1, 1);
    const to = new Date(endYear, endMon, 0); // last day of endMonth
    const fmt = (d: Date) => d.toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: '2-digit' });
    return { from: fmt(from), to: fmt(to) };
  }

  private rs(n: number): string {
    const sign = n < 0 ? '-' : '';
    return `${sign}Rs.${Math.abs(n).toLocaleString('en-PK', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  }

  private absFmt(n: number): string {
    return Math.abs(n).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
}
