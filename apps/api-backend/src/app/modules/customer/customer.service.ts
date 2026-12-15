import { PlanLimitService } from '../billing/plan-limit.service';
import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '@water-supply-crm/database';
import { DamageCaseStatus, DamageCaseType, DeliveryStatus, Prisma, TransactionType } from '@prisma/client';
import type { AuthUser } from '@water-supply-crm/types';
import { QUEUE_NAMES, JOB_NAMES } from '@water-supply-crm/queue';
import {
  CacheInvalidationService,
  CACHE_KEYS,
} from '@water-supply-crm/caching';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { CustomerQueryDto } from './dto/customer-query.dto';
import { SetCustomPriceDto } from './dto/set-custom-price.dto';
import {
  BulkPriceFiltersDto,
  BulkPriceUpdateDto,
} from './dto/bulk-price-update.dto';
import { BulkScheduleUpdateDto } from './dto/bulk-schedule-update.dto';
import { BulkDeactivateDto } from './dto/bulk-deactivate.dto';
import { BulkAssignGroupDto } from './dto/bulk-assign-group.dto';
import { AdjustBottleWalletDto, BottleWalletAdjustmentMode } from './dto/adjust-bottle-wallet.dto';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { paginate } from '../../common/helpers/paginate';
import { vendorMonthRange } from '../../common/helpers/date.util';
import { resolveCustomerGrouping } from '../customer-group/customer-group.helper';
import { CustomerStatementPdfService, totalTaxDeducted } from './pdf/customer-statement-pdf.service';
import { AuditService } from '../audit/audit.service';
import { PermissionService } from '../authz/permission.service';
import { ConsumptionQueryDto } from './dto/consumption-query.dto';
import { CustomerDepositsService } from '../customer-deposits/customer-deposits.service';
import { createCustomerRecords } from './customer-create.helper';
import { VendorBrandingService } from '../vendor-branding/vendor-branding.service';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

@Injectable()
export class CustomerService {
  constructor(
    private prisma: PrismaService,
    private cache: CacheInvalidationService,
    private statementPdf: CustomerStatementPdfService,
    private audit: AuditService,
    private permissions: PermissionService,
    private customerDeposits: CustomerDepositsService,
    @InjectQueue(QUEUE_NAMES.BULK_PRICE_UPDATE)
    private bulkPriceQueue: Queue,
    private vendorBranding: VendorBrandingService,
    // @Optional only so unit-test modules that don't register billing stay constructible.
    @Optional() private planLimits?: PlanLimitService,
  ) {}

  /** Follow a Google Maps short URL and extract lat/lng from the resolved full URL */
  private async resolveGoogleMapsLatLng(url: string): Promise<{ latitude?: number; longitude?: number }> {
    try {
      // Only attempt resolution for known short URLs
      if (!url.includes('goo.gl') && !url.includes('maps.app')) return {};

      const res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
      const finalUrl = res.url;

      // Try @lat,lng pattern
      const atMatch = finalUrl.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
      if (atMatch) return { latitude: parseFloat(atMatch[1]), longitude: parseFloat(atMatch[2]) };

      // Try ?q=lat,lng pattern
      const qMatch = finalUrl.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/);
      if (qMatch) return { latitude: parseFloat(qMatch[1]), longitude: parseFloat(qMatch[2]) };
    } catch {
      // Non-fatal — just skip lat/lng if resolution fails
    }
    return {};
  }

  /**
   * MONTHLY customers' previous-month outstanding = opening balance of the
   * current month (live balance minus everything booked this month), netted
   * against this month's payments. Single source of truth for the three call
   * sites that need this figure (list sort, outstanding-balance filter, and
   * the "Pending Amount" column data).
   */
  private async computePrevMonthOutstanding(
    vendorId: string,
    customers: Array<{ id: string; financialBalance: number | null }>,
  ): Promise<Map<string, number>> {
    const ids = customers.map((c) => c.id);
    if (ids.length === 0) return new Map();
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const [txns, payments] = await Promise.all([
      this.prisma.transaction.groupBy({
        by: ['customerId'],
        where: { customerId: { in: ids }, vendorId, createdAt: { gte: monthStart } },
        _sum: { amount: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['customerId'],
        where: {
          customerId: { in: ids },
          vendorId,
          type: { in: [TransactionType.PAYMENT, TransactionType.TAX_DEDUCTION] },
          createdAt: { gte: monthStart, lt: nextMonthStart },
        },
        _sum: { amount: true },
      }),
    ]);
    const txnMap = new Map(txns.map((t) => [t.customerId, t._sum.amount ?? 0]));
    const paidMap = new Map(payments.map((t) => [t.customerId, Math.abs(t._sum.amount ?? 0)]));
    return new Map(
      customers.map((c) => {
        const opening = (c.financialBalance ?? 0) - (txnMap.get(c.id) ?? 0);
        return [c.id, Math.max(0, opening - (paidMap.get(c.id) ?? 0))];
      }),
    );
  }

  /**
   * AND a new id-restriction into a `where` clause that may already carry one
   * from an earlier in-memory-computed filter (e.g. outstanding-balance,
   * bottle-rate) — intersects rather than overwrites so multiple such filters
   * combine correctly instead of the later one clobbering the earlier one.
   */
  private intersectWhereIds(where: { id?: { in: string[] } }, ids: string[]): void {
    if (where.id?.in) {
      const existing = new Set(where.id.in);
      where.id = { in: ids.filter((id) => existing.has(id)) };
    } else {
      where.id = { in: ids };
    }
  }

  /** Trailing digits of a customer code as a number (L0100 → 100); null if none. */
  private trailingNumber(code: string): number | null {
    const m = /(\d+)\s*$/.exec(code);
    return m ? parseInt(m[1], 10) : null;
  }

  private async generateCustomerCode(vendorId: string, tx: Prisma.TransactionClient): Promise<string> {
    // Use raw SQL to get the max numeric value from L#### codes — avoids string sort issues
    const result = await tx.$queryRaw<{ maxnum: number | null }[]>`
      SELECT MAX(CAST(SUBSTRING("customerCode", 2) AS INTEGER)) as maxnum
      FROM "Customer"
      WHERE "vendorId" = ${vendorId} AND "customerCode" ~ '^L[0-9]+$'
    `;
    const maxNum = result[0]?.maxnum ?? 0;
    return `L${maxNum + 1}`;
  }

  async create(vendorId: string, dto: CreateCustomerDto) {
    await this.planLimits?.assertCanCreate(vendorId, 'CUSTOMER');
    // If customerCode provided manually, check uniqueness (codes are unique per vendor)
    if (dto.customerCode) {
      const existing = await this.prisma.customer.findUnique({
        where: { vendorId_customerCode: { vendorId, customerCode: dto.customerCode } },
      });
      if (existing) throw new ConflictException('Customer code already exists');
    }

    // Resolve lat/lng from Google Maps URL if not explicitly provided
    let resolvedCoords: { latitude?: number; longitude?: number } = {};
    if (dto.googleMapsUrl && (dto.latitude == null || dto.longitude == null)) {
      resolvedCoords = await this.resolveGoogleMapsLatLng(dto.googleMapsUrl);
    }

    const { deliverySchedule, defaultProductId, defaultPrice, groupId, subGroupId, ...customerFields } = dto;
    const grouping = await resolveCustomerGrouping(this.prisma, vendorId, groupId, subGroupId);

    const customer = await this.prisma.$transaction(async (tx) => {
      const customerCode = dto.customerCode ?? (await this.generateCustomerCode(vendorId, tx));

      // Customer + schedule + per-product wallets + optional custom price: shared with the
      // vendor data-import executor (customer-create.helper.ts) so the rules cannot drift.
      return createCustomerRecords(tx, {
        vendorId,
        customerCode,
        customer: {
          ...customerFields,
          ...grouping,
          latitude: dto.latitude ?? resolvedCoords.latitude,
          longitude: dto.longitude ?? resolvedCoords.longitude,
        },
        deliverySchedule,
        defaultProductId,
        defaultPrice,
      });
    });

    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);

    await this.audit.log({
      vendorId,
      action: 'CREATE',
      entity: 'Customer',
      entityId: customer.id,
      changes: { after: { name: customer.name, customerCode: customer.customerCode } },
    });

    return customer;
  }

  /**
   * Builds the Prisma `where` for the customer list from the query filters.
   * Shared by the paginated list and the list-wide stats so both always
   * describe exactly the same set of customers.
   */
  private async buildCustomerWhere(vendorId: string, query: CustomerQueryDto): Promise<any> {
    const { search, routeId, groupId, subGroupId, ungrouped, paymentType, vanId, dayOfWeek, isActive, hasPortalAccess, balanceMin, balanceMax, notDeliveredInDays, notPaidInDays, outstandingMonthly, outstandingCash, minPendingAmount, rateProductId, rateAbove, rateBelow, rateAmount, codeRef, createdDateRef, rangeDir } = query;

    // Filter by status only when explicitly requested. When no isActive param is
    // sent (the "All Status" option in the UI), return both active and inactive
    // so the list count matches reality instead of silently hiding inactive ones.
    const where: any = { vendorId };
    if (isActive !== undefined) where.isActive = isActive;
    if (hasPortalAccess !== undefined) {
      where.userId = hasPortalAccess ? { not: null } : null;
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { customerCode: { contains: search, mode: 'insensitive' } },
        { phoneNumber: { contains: search } },
      ];
    }

    if (routeId) {
      where.routeId = routeId;
    }

    // Grouping filters. Matched by id only (not by deletedAt) so a voided group can still be
    // used to look up its historical members.
    if (ungrouped) {
      where.groupId = null;
    } else {
      if (groupId) where.groupId = groupId;
      if (subGroupId) where.subGroupId = subGroupId;
    }

    if (paymentType) {
      where.paymentType = paymentType;
    }

    // Van/day filters match against the per-day delivery schedule. When both
    // are set, require a single schedule entry satisfying both (that van on
    // that day), not separate entries.
    if (vanId || dayOfWeek !== undefined) {
      where.deliverySchedules = {
        some: {
          ...(vanId ? { vanId } : {}),
          ...(dayOfWeek !== undefined ? { dayOfWeek } : {}),
        },
      };
    }

    if (balanceMin !== undefined || balanceMax !== undefined) {
      where.financialBalance = {};
      if (balanceMin !== undefined) where.financialBalance.gte = balanceMin;
      if (balanceMax !== undefined) where.financialBalance.lte = balanceMax;
    }

    // "Not delivered in the last N days" — keep only customers that have NO
    // successful delivery item stamped after the cutoff. Customers with zero
    // delivery history are kept too (they trivially satisfy `none`).
    if (notDeliveredInDays !== undefined && notDeliveredInDays > 0) {
      const cutoff = new Date();
      cutoff.setHours(0, 0, 0, 0);
      cutoff.setDate(cutoff.getDate() - notDeliveredInDays);
      where.sheetItems = {
        none: {
          status: { in: [DeliveryStatus.COMPLETED, DeliveryStatus.EMPTY_ONLY] },
          deliveredAt: { gte: cutoff },
        },
      };
    }

    // "No payment received in the last N days" — keep only customers with no
    // PAYMENT transaction stamped after the cutoff. This covers payments
    // collected during a delivery as well as ones logged via Record Payment
    // (both write the same PAYMENT transaction). Customers who have never
    // paid are kept too (they trivially satisfy `none`).
    if (notPaidInDays !== undefined && notPaidInDays > 0) {
      const cutoff = new Date();
      cutoff.setHours(0, 0, 0, 0);
      cutoff.setDate(cutoff.getDate() - notPaidInDays);
      where.transactions = {
        none: {
          type: TransactionType.PAYMENT,
          createdAt: { gte: cutoff },
        },
      };
    }

    // Outstanding-balance filter (the two checkboxes in the customer list
    // "Filters" panel) — MONTHLY customers whose previous-month figure is
    // still unpaid and/or CASH customers whose live balance isn't clear,
    // OR'd together when both are checked. `minPendingAmount` raises the bar
    // from "any amount owed" (default) to a specific threshold, applied to
    // whichever type-specific pending figure is in play.
    if (outstandingMonthly || outstandingCash) {
      const threshold = minPendingAmount && minPendingAmount > 0 ? minPendingAmount : 0.01;
      const idSets: string[][] = [];

      if (outstandingCash) {
        const cashRows = await this.prisma.customer.findMany({
          where: {
            ...where,
            paymentType: 'CASH',
            financialBalance: { ...(where.financialBalance ?? {}), gte: threshold },
          },
          select: { id: true },
        });
        idSets.push(cashRows.map((c) => c.id));
      }

      if (outstandingMonthly) {
        const monthlyRows = await this.prisma.customer.findMany({
          where: { ...where, paymentType: 'MONTHLY' },
          select: { id: true, financialBalance: true },
        });
        const prevOutstandingMap = await this.computePrevMonthOutstanding(vendorId, monthlyRows);
        idSets.push(
          monthlyRows
            .filter((c) => (prevOutstandingMap.get(c.id) ?? 0) >= threshold)
            .map((c) => c.id),
        );
      }

      this.intersectWhereIds(where, [...new Set(idSets.flat())]);
    }

    // Bottle-rate filter (the Above/Below checkboxes in the customer list
    // "Filters" panel) — the given product's resolved price for each customer
    // (their CustomerProductPrice override, or the product's basePrice)
    // compared against rateAmount. Above = strictly greater, Below = strictly
    // less (an exact match at the typed amount matches neither).
    if ((rateAbove || rateBelow) && rateProductId && rateAmount !== undefined) {
      const rateProduct = await this.prisma.product.findFirst({
        where: { id: rateProductId, vendorId },
        select: { basePrice: true },
      });
      if (!rateProduct) {
        this.intersectWhereIds(where, []);
      } else {
        const candidates = await this.prisma.customer.findMany({
          where,
          select: {
            id: true,
            customPrices: { where: { productId: rateProductId }, select: { productId: true, customPrice: true } },
          },
        });
        const matchIds = candidates
          .filter((c) => {
            const rate = this.resolveCustomerPrice(c, rateProductId, rateProduct.basePrice);
            return (rateAbove && rate > rateAmount) || (rateBelow && rate < rateAmount);
          })
          .map((c) => c.id);
        this.intersectWhereIds(where, matchIds);
      }
    }

    // Position filter — customers after/before a given customer code (by the
    // code's trailing number) or a given created-on date. Both bounds strict.
    if (rangeDir && createdDateRef) {
      const day = new Date(`${createdDateRef}T00:00:00`);
      if (!isNaN(day.getTime())) {
        if (rangeDir === 'after') {
          const next = new Date(day);
          next.setDate(next.getDate() + 1);
          where.createdAt = { gte: next };
        } else {
          where.createdAt = { lt: day };
        }
      }
    } else if (rangeDir && codeRef) {
      const refNum = this.trailingNumber(codeRef);
      if (refNum === null) {
        this.intersectWhereIds(where, []);
      } else {
        const candidates = await this.prisma.customer.findMany({ where, select: { id: true, customerCode: true } });
        const matchIds = candidates
          .filter((c) => {
            const n = this.trailingNumber(c.customerCode);
            return n !== null && (rangeDir === 'after' ? n > refNum : n < refNum);
          })
          .map((c) => c.id);
        this.intersectWhereIds(where, matchIds);
      }
    }

    return where;
  }

  async findAllPaginated(vendorId: string, query: CustomerQueryDto) {
    const { page = 1, limit = 20, rateProductId, sort = 'name', sortDir = 'asc' } = query;
    const where = await this.buildCustomerWhere(vendorId, query);

    const listInclude = {
      route: { select: { id: true, name: true } },
      group: { select: { id: true, name: true } },
      subGroup: { select: { id: true, name: true } },
      wallets: { include: { product: { select: { id: true, name: true } } } },
      deliverySchedules: {
        include: { van: { select: { id: true, plateNumber: true } } },
        orderBy: { dayOfWeek: 'asc' as const },
      },
      // Customer Flags (owner-requested 2026-09-29): only OPEN flags ride
      // along with every customer fetch so the badge can render wherever the
      // customer is displayed — resolved history is fetched separately via
      // GET /customers/:id/flags.
      flags: {
        where: { status: 'OPEN' as const },
        include: { category: true },
        orderBy: { createdAt: 'asc' as const },
      },
    };

    let data: any[];
    let total: number;

    if (sort === 'pendingAmount') {
      // "Pending Amount" is type-dependent and (for MONTHLY) a netted, computed
      // figure — not a column Prisma can `orderBy`. Fetch every matching id with
      // just paymentType + financialBalance, compute the figure in memory
      // (MONTHLY → remaining previous-month outstanding; CASH → live balance),
      // order, then hydrate only the page — same shape as the bottleBalance path.
      const [allRows, count] = await Promise.all([
        this.prisma.customer.findMany({
          where,
          select: { id: true, paymentType: true, financialBalance: true },
          orderBy: { name: 'asc' },
        }),
        this.prisma.customer.count({ where }),
      ]);
      const monthlyRows = allRows.filter((c) => c.paymentType === 'MONTHLY');
      const prevOutstandingMap = await this.computePrevMonthOutstanding(vendorId, monthlyRows);
      const pendingByCustomer = new Map(
        allRows.map((c) => [
          c.id,
          c.paymentType === 'MONTHLY' ? (prevOutstandingMap.get(c.id) ?? 0) : (c.financialBalance ?? 0),
        ]),
      );
      const ids = allRows.map((c) => c.id);
      const dir = sortDir === 'desc' ? -1 : 1;
      const sortedIds = [...ids].sort(
        (a, b) => ((pendingByCustomer.get(a) ?? 0) - (pendingByCustomer.get(b) ?? 0)) * dir,
      );
      const pageIds = sortedIds.slice((page - 1) * limit, page * limit);
      const rows = pageIds.length
        ? await this.prisma.customer.findMany({ where: { id: { in: pageIds } }, include: listInclude })
        : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      data = pageIds.map((id) => byId.get(id)).filter((r): r is (typeof rows)[number] => !!r);
      total = count;
    } else if (sort === 'bottleBalance') {
      // "Bottle Balance" is Σ of the customer's per-product BottleWallet.balance
      // rows — not a scalar column, and Prisma can't `orderBy` a relation _sum.
      // Fetch every matching id (name-ordered for a stable tiebreak), sum the
      // wallets in one grouped query, order in memory, then hydrate just the page.
      const [allRows, count] = await Promise.all([
        this.prisma.customer.findMany({ where, select: { id: true }, orderBy: { name: 'asc' } }),
        this.prisma.customer.count({ where }),
      ]);
      const ids = allRows.map((c) => c.id);
      const sums = ids.length
        ? await this.prisma.bottleWallet.groupBy({
            by: ['customerId'],
            where: { customerId: { in: ids } },
            _sum: { balance: true },
          })
        : [];
      const sumByCustomer = new Map(sums.map((s) => [s.customerId, s._sum.balance ?? 0]));
      const dir = sortDir === 'desc' ? -1 : 1;
      const sortedIds = [...ids].sort(
        (a, b) => ((sumByCustomer.get(a) ?? 0) - (sumByCustomer.get(b) ?? 0)) * dir,
      );
      const pageIds = sortedIds.slice((page - 1) * limit, page * limit);
      const rows = pageIds.length
        ? await this.prisma.customer.findMany({ where: { id: { in: pageIds } }, include: listInclude })
        : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      data = pageIds.map((id) => byId.get(id)).filter((r): r is (typeof rows)[number] => !!r);
      total = count;
    } else {
      [data, total] = await Promise.all([
        this.prisma.customer.findMany({
          where,
          include: listInclude,
          orderBy: { [sort]: sortDir },
          skip: (page - 1) * limit,
          take: limit,
        }),
        this.prisma.customer.count({ where }),
      ]);
    }

    // Attach each customer's most recent successful delivery date (one grouped
    // query for the whole page) so the list can show a "Last Delivery" column.
    const customerIds = data.map((c) => c.id);
    // MONTHLY customers on this page — the only ones that need the prev-month
    // outstanding netting; CASH customers show their live financialBalance as-is.
    const monthlyRowsOnPage = data.filter((c) => c.paymentType === 'MONTHLY');

    // Prisma handles an empty `in: []` gracefully (matches nothing), so these can
    // run unconditionally even when the page has no rows / no MONTHLY customers.
    // Bottles sold (filled bottles dropped on DELIVERY transactions) for the
    // current and previous calendar month — same source as the statement's
    // consumption figure, one grouped query per month for the whole page.
    const nowForSold = new Date();
    const thisMonthStart = new Date(nowForSold.getFullYear(), nowForSold.getMonth(), 1);
    const prevMonthStart = new Date(nowForSold.getFullYear(), nowForSold.getMonth() - 1, 1);
    const soldWhere = (gte: Date, lt?: Date) => ({
      customerId: { in: customerIds },
      vendorId,
      type: TransactionType.DELIVERY,
      createdAt: lt ? { gte, lt } : { gte },
    });

    const [lastDeliveries, lastPayments, prevOutstandingMap, soldThisMonth, soldPrevMonth, receivedThisMonth] = await Promise.all([
      this.prisma.dailySheetItem.groupBy({
        by: ['customerId'],
        where: {
          customerId: { in: customerIds },
          status: { in: [DeliveryStatus.COMPLETED, DeliveryStatus.EMPTY_ONLY] },
          deliveredAt: { not: null },
        },
        _max: { deliveredAt: true },
      }),
      // Most recent PAYMENT transaction per customer — covers both delivery-time
      // cash collection and manually recorded payments; drives the "last cash
      // collected N days ago" line under the pending-amount column.
      this.prisma.transaction.groupBy({
        by: ['customerId'],
        where: { customerId: { in: customerIds }, vendorId, type: TransactionType.PAYMENT },
        _max: { createdAt: true },
      }),
      this.computePrevMonthOutstanding(vendorId, monthlyRowsOnPage),
      this.prisma.transaction.groupBy({
        by: ['customerId'],
        where: soldWhere(thisMonthStart),
        _sum: { filledDropped: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['customerId'],
        where: soldWhere(prevMonthStart, thisMonthStart),
        _sum: { filledDropped: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['customerId'],
        where: {
          customerId: { in: customerIds },
          vendorId,
          type: TransactionType.PAYMENT,
          createdAt: vendorMonthRange(nowForSold),
        },
        _sum: { amount: true },
      }),
    ]);

    const soldThisMonthMap = new Map(soldThisMonth.map((g) => [g.customerId, g._sum.filledDropped ?? 0]));
    const soldPrevMonthMap = new Map(soldPrevMonth.map((g) => [g.customerId, g._sum.filledDropped ?? 0]));
    const receivedThisMonthMap = new Map(receivedThisMonth.map((g) => [g.customerId, Math.abs(g._sum.amount ?? 0)]));

    const lastDeliveryMap = new Map(
      lastDeliveries.map((g) => [g.customerId, g._max.deliveredAt]),
    );
    const lastPaymentMap = new Map(
      lastPayments.map((g) => [g.customerId, g._max.createdAt]),
    );

    // Current bottle rate per customer for the selected product (their
    // CustomerProductPrice override, else the product's basePrice) — feeds the
    // "Bottle Rate" column. Only resolved when a rate product is selected.
    let bottleRateMap: Map<string, number> | null = null;
    if (rateProductId) {
      const rateProduct = await this.prisma.product.findFirst({
        where: { id: rateProductId, vendorId },
        select: { basePrice: true },
      });
      if (rateProduct) {
        const overrides = customerIds.length
          ? await this.prisma.customerProductPrice.findMany({
              where: { productId: rateProductId, customerId: { in: customerIds } },
              select: { customerId: true, customPrice: true },
            })
          : [];
        const overrideMap = new Map(overrides.map((o) => [o.customerId, o.customPrice]));
        bottleRateMap = new Map(customerIds.map((id) => [id, overrideMap.get(id) ?? rateProduct.basePrice]));
      }
    }

    const dataWithLastDelivery = data.map((c) => {
      const isMonthly = c.paymentType === 'MONTHLY';
      const previousMonthOutstanding = isMonthly ? (prevOutstandingMap.get(c.id) ?? 0) : null;
      return {
        ...c,
        bottleRate: bottleRateMap?.get(c.id) ?? null,
        lastDeliveryAt: lastDeliveryMap.get(c.id) ?? null,
        lastPaymentAt: lastPaymentMap.get(c.id) ?? null,
        receivedThisMonth: receivedThisMonthMap.get(c.id) ?? 0,
        previousMonthOutstanding,
        soldThisMonth: soldThisMonthMap.get(c.id) ?? 0,
        soldPrevMonth: soldPrevMonthMap.get(c.id) ?? 0,
      };
    });

    return paginate(dataWithLastDelivery, total, page, limit);
  }

  /**
   * Column totals for the customer list footer, computed over EVERY customer
   * matching the list filters (not just the current page). Uses the same
   * `where` as `findAllPaginated`, and the same figure definitions as its
   * columns: pending = MONTHLY → previous-month outstanding, CASH → live
   * financialBalance; sold = filled bottles dropped on DELIVERY transactions.
   */
  async getListStats(vendorId: string, query: CustomerQueryDto) {
    const where = await this.buildCustomerWhere(vendorId, query);

    const customers = await this.prisma.customer.findMany({
      where,
      select: { id: true, paymentType: true, financialBalance: true },
    });
    const ids = customers.map((c) => c.id);

    // Bottle rate averages over one product. Use the selected one, else the
    // vendor's only active product (mirrors the list's single-product auto-select).
    let rateProduct: { id: string; name: string; basePrice: number } | null = null;
    if (query.rateProductId) {
      rateProduct = await this.prisma.product.findFirst({
        where: { id: query.rateProductId, vendorId },
        select: { id: true, name: true, basePrice: true },
      });
    } else {
      const active = await this.prisma.product.findMany({
        where: { vendorId, isActive: true },
        select: { id: true, name: true, basePrice: true },
        take: 2,
      });
      if (active.length === 1) rateProduct = active[0];
    }

    const now = new Date();
    const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const soldAgg = (gte: Date, lt?: Date) =>
      this.prisma.transaction.aggregate({
        where: {
          customerId: { in: ids },
          vendorId,
          type: TransactionType.DELIVERY,
          createdAt: lt ? { gte, lt } : { gte },
        },
        _sum: { filledDropped: true },
      });

    const monthlyRows = customers.filter((c) => c.paymentType === 'MONTHLY');
    const [prevOutstandingMap, walletAgg, soldThis, soldPrev, overrides] = await Promise.all([
      this.computePrevMonthOutstanding(vendorId, monthlyRows),
      this.prisma.bottleWallet.aggregate({
        where: { customerId: { in: ids } },
        _sum: { balance: true },
      }),
      soldAgg(thisMonthStart),
      soldAgg(prevMonthStart, thisMonthStart),
      rateProduct && ids.length
        ? this.prisma.customerProductPrice.findMany({
            where: { productId: rateProduct.id, customerId: { in: ids } },
            select: { customerId: true, customPrice: true },
          })
        : Promise.resolve([] as Array<{ customerId: string; customPrice: number }>),
    ]);

    let owed = 0;
    let credit = 0;
    let pendingMonthly = 0;
    let pendingCash = 0;
    for (const c of customers) {
      const bal = c.financialBalance ?? 0;
      if (bal > 0) owed += bal;
      else credit += -bal;
      if (c.paymentType === 'MONTHLY') pendingMonthly += prevOutstandingMap.get(c.id) ?? 0;
      else pendingCash += bal;
    }

    let rate: { avg: number; min: number; max: number; productName: string } | null = null;
    if (rateProduct && ids.length) {
      const overrideMap = new Map(overrides.map((o) => [o.customerId, o.customPrice]));
      const rates = ids.map((id) => overrideMap.get(id) ?? rateProduct!.basePrice);
      rate = {
        avg: rates.reduce((s, r) => s + r, 0) / rates.length,
        min: Math.min(...rates),
        max: Math.max(...rates),
        productName: rateProduct.name,
      };
    }

    return {
      count: customers.length,
      payment: { total: owed - credit, owed, credit },
      bottleBalance: { total: walletAgg._sum.balance ?? 0 },
      sold: { thisMonth: soldThis._sum.filledDropped ?? 0, prevMonth: soldPrev._sum.filledDropped ?? 0 },
      rate,
      pending: { total: pendingMonthly + pendingCash, monthly: pendingMonthly, cash: pendingCash },
    };
  }

  async findOne(vendorId: string, id: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id, vendorId },
      include: {
        route: { select: { id: true, name: true } },
        group: { select: { id: true, name: true } },
        subGroup: { select: { id: true, name: true } },
        wallets: {
          select: {
            id: true,
            balance: true,
            productId: true,
            product: { select: { id: true, name: true } },
          },
        },
        customPrices: {
          select: {
            id: true,
            productId: true,
            customPrice: true,
            product: { select: { id: true, name: true, basePrice: true } },
          },
        },
        deliverySchedules: {
          include: { van: { select: { id: true, plateNumber: true } } },
          orderBy: { dayOfWeek: 'asc' },
        },
        flags: {
          where: { status: 'OPEN' },
          include: { category: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    return customer;
  }

  async update(vendorId: string, id: string, dto: UpdateCustomerDto) {
    const customer = await this.prisma.customer.findFirst({
      where: { id, vendorId },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    // Resolve lat/lng from Google Maps URL if URL changed and coords not provided
    let resolvedCoords: { latitude?: number; longitude?: number } = {};
    if (dto.googleMapsUrl && dto.googleMapsUrl !== customer.googleMapsUrl && dto.latitude == null && dto.longitude == null) {
      resolvedCoords = await this.resolveGoogleMapsLatLng(dto.googleMapsUrl);
    }

    const { deliverySchedule, groupId, subGroupId, ...customerFields } = dto;

    // Grouping is only touched when the request mentions it. Moving to a different group without
    // naming a sub-group clears the old sub-group (it belonged to the previous group).
    let groupingData: { groupId: string | null; subGroupId: string | null } | undefined;
    if (groupId !== undefined || subGroupId !== undefined) {
      const nextGroupId = groupId !== undefined ? groupId : customer.groupId;
      const groupChanged = groupId !== undefined && groupId !== customer.groupId;
      const nextSubGroupId = subGroupId !== undefined ? subGroupId : groupChanged ? null : customer.subGroupId;
      groupingData = await resolveCustomerGrouping(this.prisma, vendorId, nextGroupId, nextSubGroupId);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      // Replace schedule if provided (delete-then-recreate)
      if (deliverySchedule !== undefined) {
        await tx.customerDeliverySchedule.deleteMany({ where: { customerId: id } });
        if (deliverySchedule.length > 0) {
          await tx.customerDeliverySchedule.createMany({
            data: deliverySchedule.map((s) => ({
              customerId: id,
              vanId: s.vanId,
              dayOfWeek: s.dayOfWeek,
              routeSequence: s.routeSequence ?? null,
            })),
          });
        }
      }

      return tx.customer.update({
        where: { id },
        data: {
          ...customerFields,
          ...groupingData,
          latitude: dto.latitude ?? resolvedCoords.latitude,
          longitude: dto.longitude ?? resolvedCoords.longitude,
        },
        include: {
          route: { select: { id: true, name: true } },
          group: { select: { id: true, name: true } },
          subGroup: { select: { id: true, name: true } },
          wallets: { include: { product: { select: { id: true, name: true } } } },
          deliverySchedules: {
            include: { van: { select: { id: true, plateNumber: true } } },
            orderBy: { dayOfWeek: 'asc' },
          },
        },
      });
    });

    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);

    await this.audit.log({
      vendorId,
      action: 'UPDATE',
      entity: 'Customer',
      entityId: id,
    });

    return updated;
  }

  async updateLocation(vendorId: string, id: string, latitude: number, longitude: number) {
    const customer = await this.prisma.customer.findFirst({ where: { id, vendorId } });
    if (!customer) throw new NotFoundException('Customer not found');

    const updated = await this.prisma.customer.update({
      where: { id },
      data: {
        latitude,
        longitude,
        googleMapsUrl: `https://www.google.com/maps?q=${latitude},${longitude}`,
      },
    });

    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);

    await this.audit.log({ vendorId, action: 'UPDATE', entity: 'Customer', entityId: id });

    return updated;
  }

  async remove(vendorId: string, id: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id, vendorId },
      include: {
        _count: {
          select: {
            transactions: true,
            paymentRequests: { where: { status: { in: ['PENDING', 'PROCESSING'] } } },
            orders: { where: { status: { in: ['PENDING', 'APPROVED'] } } },
            damageCases: { where: { status: { in: ['REPORTED', 'UNDER_REVIEW', 'CHARGED'] } } },
          },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    if (customer._count.transactions > 0) {
      throw new ConflictException(
        'Cannot delete customer with transaction history. Deactivate instead.',
      );
    }
    if (customer._count.paymentRequests > 0) {
      throw new ConflictException('Cannot delete customer with open payment requests. Resolve them first.');
    }
    if (customer._count.orders > 0) {
      throw new ConflictException('Cannot delete customer with open orders. Resolve them first.');
    }
    if (customer._count.damageCases > 0) {
      throw new ConflictException('Cannot delete customer with active damage cases. Resolve them first.');
    }

    await this.prisma.customer.delete({ where: { id } });
    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);

    await this.audit.log({
      vendorId,
      action: 'DELETE',
      entity: 'Customer',
      entityId: id,
    });

    return { deleted: true };
  }

  async setCustomPrice(vendorId: string, customerId: string, dto: SetCustomPriceDto) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId, vendorId },
    });
    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const result = await this.prisma.customerProductPrice.upsert({
      where: {
        customerId_productId: {
          customerId,
          productId: dto.productId,
        },
      },
      create: {
        customerId,
        productId: dto.productId,
        customPrice: dto.price,
      },
      update: {
        customPrice: dto.price,
      },
      include: { product: { select: { id: true, name: true, basePrice: true } } },
    });

    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);
    return result;
  }

  async removeCustomPrice(vendorId: string, customerId: string, productId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    await this.prisma.customerProductPrice.delete({
      where: {
        customerId_productId: {
          customerId,
          productId,
        },
      },
    });

    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);
    return { deleted: true };
  }

  async removePortalAccount(vendorId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found');
    }
    if (!customer.userId) {
      throw new NotFoundException('Customer has no portal account');
    }

    await this.prisma.customer.update({
      where: { id: customerId },
      data: { userId: null },
    });
    await this.prisma.user.delete({ where: { id: customer.userId } });

    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);
    return { message: 'Portal account removed' };
  }

  async getTransactionHistory(
    vendorId: string,
    customerId: string,
    pagination: PaginationQueryDto,
  ) {
    const { page = 1, limit = 20 } = pagination;

    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    const where = { customerId, vendorId };

    const [data, total] = await Promise.all([
      this.prisma.transaction.findMany({
        where,
        include: {
          product: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.transaction.count({ where }),
    ]);

    return paginate(data, total, page, limit);
  }

  /**
   * `toMonth` (>= month, same year-window not required) turns this into a
   * multi-month statement: one continuous ledger spanning month..toMonth with
   * a single opening balance (start of `month`) and closing balance (end of
   * `toMonth`), rather than one PDF per month. Omit it for the pre-existing
   * single-month behaviour.
   */
  async getMonthlyStatement(vendorId: string, customerId: string, month?: string, toMonth?: string) {
    const targetMonth = month ?? new Date().toISOString().slice(0, 7);
    const endMonth = toMonth ?? targetMonth;
    const [year, mon] = targetMonth.split('-').map(Number);
    const [endYear, endMon] = endMonth.split('-').map(Number);
    if (endYear * 12 + endMon < year * 12 + mon) {
      throw new BadRequestException('toMonth must not be earlier than month');
    }
    const startDate = new Date(year, mon - 1, 1);
    const endDate = new Date(endYear, endMon, 1); // exclusive, end of endMonth

    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
      include: {
        customPrices: { select: { productId: true, customPrice: true } },
      },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const transactions = await this.prisma.transaction.findMany({
      where: {
        customerId,
        vendorId,
        createdAt: { gte: startDate, lt: endDate },
      },
      include: {
        product: { select: { name: true, basePrice: true } },
        // id/pricePerBottle/status/voidedAt/dailySheet.isClosed feed the Bulk
        // Closed Delivery Repricing "select rows to reprice" UI — buildRows()
        // derives a repriceEligible flag from these so the frontend never has
        // to re-derive eligibility rules (the bulk endpoint re-validates
        // regardless; this is a UX hint only, not the security boundary).
        dailySheetItem: {
          select: {
            id: true,
            bottleBalanceAfter: true,
            pricePerBottle: true,
            status: true,
            voidedAt: true,
            dailySheet: { select: { isClosed: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    // Actual rate for this customer: their custom price if one is set for the
    // product they're delivered, otherwise the product's base price — not an
    // average derived from amounts charged (which can be skewed by adjustments).
    // Falls back past this month's window since a month with zero deliveries
    // (e.g. a MONTHLY customer skipped this period) still has an assigned rate.
    let ratePerBottle = 0;
    const lastDeliveryInPeriod = [...transactions].reverse().find((t) => t.type === 'DELIVERY' && t.productId && t.product);
    if (lastDeliveryInPeriod) {
      ratePerBottle = this.resolveCustomerPrice(customer, lastDeliveryInPeriod.productId as string, lastDeliveryInPeriod.product!.basePrice);
    } else {
      const lastDeliveryEver = await this.prisma.transaction.findFirst({
        where: { customerId, vendorId, type: 'DELIVERY', productId: { not: null } },
        orderBy: { createdAt: 'desc' },
        include: { product: { select: { basePrice: true } } },
      });
      if (lastDeliveryEver?.productId && lastDeliveryEver.product) {
        ratePerBottle = this.resolveCustomerPrice(customer, lastDeliveryEver.productId, lastDeliveryEver.product.basePrice);
      } else if (customer.customPrices.length > 0) {
        ratePerBottle = customer.customPrices[0].customPrice;
      }
    }

    const periodActivity = transactions.reduce((sum, t) => sum + (t.amount ?? 0), 0);

    // Subtract transactions that occurred AFTER the selected month so that
    // closingBalance reflects the balance at the END of the selected month,
    // not today's live balance.
    const laterTxs = await this.prisma.transaction.findMany({
      where: { customerId, vendorId, createdAt: { gte: endDate } },
      select: { amount: true },
    });
    const laterActivity = laterTxs.reduce((sum, t) => sum + (t.amount ?? 0), 0);
    const closingBalance = customer.financialBalance - laterActivity;
    const openingBalance = closingBalance - periodActivity;

    const fmtMonth = (y: number, m: number) => new Date(y, m - 1, 1).toLocaleString('en-PK', { month: 'long', year: 'numeric' });
    const period = targetMonth === endMonth
      ? fmtMonth(year, mon)
      : `${fmtMonth(year, mon)} – ${fmtMonth(endYear, endMon)}`;

    return {
      customer,
      transactions,
      openingBalance,
      closingBalance,
      period,
      month: targetMonth,
      toMonth: endMonth,
      ratePerBottle,
    };
  }

  async getMonthlyStatementPdf(
    vendorId: string,
    customerId: string,
    month?: string,
    toMonth?: string,
    periodOnly?: boolean,
  ): Promise<Buffer> {
    const data = await this.getMonthlyStatement(vendorId, customerId, month, toMonth);
    const branding = await this.vendorBranding.resolveForDocs(vendorId);
    return this.statementPdf.generate({ ...data, periodOnly, branding });
  }

  /**
   * Same statement, shaped for on-screen rendering (no PDF): the grouped
   * delivery / other-transaction rows with running balances the PDF draws,
   * plus period + opening/closing figures and the totals row.
   *
   * `periodOnly` strips the carried-forward opening balance out of the
   * delivery rows/totals (no "Previous Balance" row, running balance is this
   * period's own activity only) — `openingBalance`/`closingBalance` in the
   * response are always the true historical figures regardless, so the
   * Balance Due tile stays correct even when the table is period-only.
   */
  async getMonthlyStatementData(
    vendorId: string,
    customerId: string,
    month?: string,
    toMonth?: string,
    periodOnly = false,
  ) {
    const data = await this.getMonthlyStatement(vendorId, customerId, month, toMonth);
    const rowsOpeningBalance = periodOnly ? 0 : data.openingBalance;
    const { deliveryRows, otherRows } = this.statementPdf.buildRows(data.transactions, rowsOpeningBalance);

    const totals = {
      totalBtl: deliveryRows.reduce((s, r) => s + r.btlDelivered, 0),
      totalEmpty: deliveryRows.reduce((s, r) => s + r.emptyPickup, 0),
      totalFilled: deliveryRows.reduce((s, r) => s + r.filledPickup, 0),
      totalDue: rowsOpeningBalance + deliveryRows.reduce((s, r) => s + r.amountDue, 0),
      totalRecv: deliveryRows.reduce((s, r) => s + r.amountReceived, 0),
      totalTax: totalTaxDeducted(data.transactions),
      finalBalance: deliveryRows.length
        ? deliveryRows[deliveryRows.length - 1].runningBalance
        : rowsOpeningBalance,
    };

    return {
      customer: {
        id: data.customer.id,
        name: data.customer.name,
        customerCode: data.customer.customerCode,
        address: data.customer.address,
        phoneNumber: data.customer.phoneNumber,
        paymentType: data.customer.paymentType,
      },
      period: data.period,
      month: data.month,
      toMonth: data.toMonth,
      openingBalance: data.openingBalance,
      closingBalance: data.closingBalance,
      ratePerBottle: data.ratePerBottle,
      periodOnly,
      deliveryRows,
      otherRows,
      totals,
    };
  }

  /**
   * Soft-disable a customer, preserving all history.
   *
   * Two blockers stop a plain deactivate — the customer still owes money
   * (`financialBalance > 0`) or is still holding company bottles (any
   * `BottleWallet.balance ≠ 0`). Either one throws a `DEACTIVATE_BLOCKED` 409
   * unless `opts.force` is set, and force is gated per-blocker:
   *   - writing the balance off  → `customers:force_deactivate`
   *   - writing the bottles off  → `customers:force_deactivate_bottles`
   * (VENDOR_ADMIN holds both by default; they are separate so a vendor can allow
   * one and still require the other to be physically resolved.) The forced path
   * posts one ADJUSTMENT per write-off — `amount: -owed` for the balance,
   * `bottleCount: -balance` per product for the bottles — a visible company loss,
   * and audits it as `FORCE_DEACTIVATE`.
   *
   * The customer's still-PENDING delivery items on open (non-closed) sheets are
   * auto-CANCELLED as part of the deactivation — nothing has been delivered or
   * collected on a PENDING item, so it carries no ledger effect and a pending
   * stop must never block closing the account. The count comes back as
   * `cancelledDeliveries` and is recorded on the audit entry.
   */
  async deactivate(
    vendorId: string,
    id: string,
    opts: { force?: boolean } = {},
    actor?: AuthUser,
  ) {
    const customer = await this.prisma.customer.findFirst({ where: { id, vendorId } });
    if (!customer) throw new NotFoundException('Customer not found');

    const outstandingWallets = await this.prisma.bottleWallet.findMany({
      where: { customerId: id, balance: { not: 0 } },
      select: { balance: true, productId: true, product: { select: { name: true } } },
    });
    // Customer Deposits — Closure Settlement (owner-requested 2026-09-29): a
    // third blocker, same treatment as balance/bottles. `not: 0` covers a
    // (should-never-happen) negative deposit balance too, same defensiveness
    // as the bottle-wallet query above.
    const activeDeposits = await this.prisma.customerDeposit.findMany({
      where: { customerId: id, vendorId, balance: { not: 0 } },
      select: { id: true, customerId: true, type: true, productId: true, balance: true, product: { select: { name: true } } },
    });
    const owed = Number(customer.financialBalance ?? 0);
    const hasBottles = outstandingWallets.length > 0;
    const hasBalance = owed > 0;
    const hasDeposits = activeDeposits.length > 0;
    const bottleSummary = outstandingWallets
      .map((w) => `${w.product.name}: ${w.balance}`)
      .join(', ');
    const bottlesWrittenOff = outstandingWallets.map((w) => ({
      product: w.product.name,
      balance: w.balance,
    }));
    const depositSummary = activeDeposits
      .map((d) => `${d.type === 'CASH' ? 'Cash deposit' : `${d.product?.name ?? 'Bottle'} deposit`}: ${d.balance}`)
      .join(', ');
    const depositsWrittenOff = activeDeposits.map((d) => ({
      id: d.id,
      type: d.type,
      productId: d.productId,
      productName: d.product?.name ?? null,
      balance: d.balance,
    }));

    // Blocked unless forced. One structured 409 carries every blocker so the
    // client can offer the right escalation in a single step.
    if ((hasBalance || hasBottles || hasDeposits) && !opts.force) {
      const parts: string[] = [];
      if (hasBalance) parts.push(`owes ₨${owed.toLocaleString()}`);
      if (hasBottles) parts.push(`is holding company bottles (${bottleSummary})`);
      if (hasDeposits) parts.push(`is still holding a security deposit (${depositSummary})`);
      throw new ConflictException({
        code: 'DEACTIVATE_BLOCKED',
        message:
          `${customer.name} ${parts.join(' and ')}. Collect / recover / settle first, or Force Deactivate to ` +
          `write ${[hasBalance, hasBottles, hasDeposits].filter(Boolean).length > 1 ? 'them' : 'it'} off as a company loss.`,
        customerName: customer.name,
        financialBalance: hasBalance ? owed : 0,
        outstandingBottles: bottlesWrittenOff,
        // Customer Deposits — Closure Settlement (2026-09-29). Settle via
        // POST /customer-deposits/:id/{refund,apply-to-balance,write-off}
        // (Deposits tab) before retrying, or Force Deactivate to write it off.
        outstandingDeposits: depositsWrittenOff,
      });
    }

    // Still-PENDING stops on open sheets are cancelled as part of the close —
    // nothing has posted to the ledger for a PENDING item, so this is a pure
    // status flip (mirrors the RESCHEDULED→CANCELLED sweep in daily-sheet.service).
    const pendingWhere: Prisma.DailySheetItemWhereInput = {
      customerId: id,
      status: DeliveryStatus.PENDING,
      dailySheet: { isClosed: false },
    };

    if (opts.force && (hasBalance || hasBottles || hasDeposits)) {
      if (!actor) {
        throw new ForbiddenException('Force deactivate requires an authenticated actor.');
      }
      if (hasBalance && !(await this.permissions.can(actor.userId, 'customers:force_deactivate'))) {
        throw new ForbiddenException(
          'You do not have permission to force-deactivate a customer with an outstanding balance.',
        );
      }
      if (
        hasBottles &&
        !(await this.permissions.can(actor.userId, 'customers:force_deactivate_bottles'))
      ) {
        throw new ForbiddenException(
          'You do not have permission to force-deactivate a customer still holding company bottles.',
        );
      }
      // Customer Deposits — Closure Settlement (owner-requested 2026-09-29):
      // gated on the deposit resource's own write_off permission (same
      // Accountant/Vendor-Admin tier as a manual write-off) rather than a new
      // customers:force_deactivate_deposits permission.
      if (hasDeposits && !(await this.permissions.can(actor.userId, 'customer_deposits:write_off'))) {
        throw new ForbiddenException(
          'You do not have permission to force-deactivate a customer still holding a security deposit.',
        );
      }

      const by = actor.name ?? actor.userId;
      const balanceNote = `Bad-debt write-off on account closure — company loss (force deactivate by ${by})`;
      const bottleNote = `Bottle write-off on account closure — company loss (force deactivate by ${by})`;
      // A deposit write-off is NEVER a company loss, for CASH or BOTTLE alike —
      // in both cases the CUSTOMER handed something of value to the company as
      // security, so writing it off means the company simply keeps what it was
      // already holding. The customer forfeits it. This is the opposite
      // direction from `bottleNote` above, which writes off the company's OWN
      // circulating BottleWallet stock the customer never returned — that one
      // genuinely is a company loss.
      const depositNote = (type: 'CASH' | 'BOTTLE') =>
        `${type === 'CASH' ? 'Cash' : 'Bottle'} deposit forfeited on account closure — kept by the company, not refunded (force deactivate by ${by})`;

      const updated = await this.prisma.$transaction(async (tx) => {
        const { count: cancelledDeliveries } = await tx.dailySheetItem.updateMany({
          where: pendingWhere,
          data: { status: DeliveryStatus.CANCELLED },
        });

        if (hasBalance) {
          await tx.transaction.create({
            data: {
              type: TransactionType.ADJUSTMENT,
              vendorId,
              customerId: id,
              amount: -owed,
              description: balanceNote,
            },
          });
          await tx.customer.update({
            where: { id },
            data: { financialBalance: { increment: -owed } },
          });
        }

        for (const w of outstandingWallets) {
          await tx.transaction.create({
            data: {
              type: TransactionType.ADJUSTMENT,
              vendorId,
              customerId: id,
              productId: w.productId,
              bottleCount: -w.balance,
              amount: 0,
              description: `${bottleNote} — ${w.product.name}: ${w.balance}`,
            },
          });
          await tx.bottleWallet.update({
            where: { customerId_productId: { customerId: id, productId: w.productId } },
            data: { balance: { increment: -w.balance } },
          });
        }

        for (const d of activeDeposits) {
          await this.customerDeposits.writeOffTx(tx, actor, d, depositNote(d.type));
        }

        const c = await tx.customer.update({
          where: { id },
          data: { isActive: false },
          select: { id: true, name: true, customerCode: true, isActive: true },
        });
        return { ...c, cancelledDeliveries };
      });

      await Promise.all([
        this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS),
        this.cache.invalidateOverview(vendorId),
        this.cache.invalidateAnalytics(vendorId),
        this.cache.invalidateCustomerWallets(vendorId, id),
        ...(updated.cancelledDeliveries > 0 ? [this.cache.invalidateDailyDashboard(vendorId)] : []),
      ]);
      await this.audit.log({
        vendorId,
        userId: actor.userId,
        userName: actor.name,
        action: 'FORCE_DEACTIVATE',
        entity: 'Customer',
        entityId: id,
        changes: {
          before: {
            financialBalance: owed,
            bottleBalances: bottlesWrittenOff,
            depositBalances: depositsWrittenOff,
            isActive: true,
          },
          after: {
            financialBalance: hasBalance ? 0 : owed,
            isActive: false,
            writtenOff: hasBalance ? owed : 0,
            bottlesWrittenOff,
            depositsWrittenOff,
            cancelledDeliveries: updated.cancelledDeliveries,
          },
        },
      });
      return { ...updated, writtenOff: hasBalance ? owed : 0, bottlesWrittenOff, depositsWrittenOff };
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const { count: cancelledDeliveries } = await tx.dailySheetItem.updateMany({
        where: pendingWhere,
        data: { status: DeliveryStatus.CANCELLED },
      });
      const c = await tx.customer.update({
        where: { id },
        data: { isActive: false },
        select: { id: true, name: true, customerCode: true, isActive: true },
      });
      return { ...c, cancelledDeliveries };
    });
    await Promise.all([
      this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS),
      ...(updated.cancelledDeliveries > 0 ? [this.cache.invalidateDailyDashboard(vendorId)] : []),
    ]);
    await this.audit.log({
      vendorId,
      userId: actor?.userId,
      userName: actor?.name,
      action: 'DEACTIVATE',
      entity: 'Customer',
      entityId: id,
      changes: { after: { isActive: false, cancelledDeliveries: updated.cancelledDeliveries } },
    });
    return updated;
  }

  async reactivate(vendorId: string, id: string) {
    const customer = await this.prisma.customer.findFirst({ where: { id, vendorId } });
    if (!customer) throw new NotFoundException('Customer not found');

    const updated = await this.prisma.customer.update({
      where: { id },
      data: { isActive: true },
      select: { id: true, name: true, customerCode: true, isActive: true },
    });
    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);
    // Ensure wallet records exist for all active products (customer may have missed product creation while inactive)
    const activeProducts = await this.prisma.product.findMany({
      where: { vendorId, isActive: true },
      select: { id: true },
    });
    if (activeProducts.length > 0) {
      await this.prisma.bottleWallet.createMany({
        data: activeProducts.map((p) => ({ customerId: id, productId: p.id, balance: 0 })),
        skipDuplicates: true,
      });
    }
    await this.audit.log({ vendorId, action: 'REACTIVATE', entity: 'Customer', entityId: id });
    return updated;
  }

  /**
   * Pure inventory correction: overwrite/nudge a customer's `BottleWallet.balance`
   * for one product to fix a miscount (theft, breakage, data-entry error). Writes
   * ONLY `BottleWallet.balance` inside a single transaction — never a Transaction,
   * Payment, Expense, Ledger, Daily Sheet or Delivery row, and never touches
   * `Customer.financialBalance` — so it cannot move any financial figure or
   * analytics. Gated by `customers:bottle_wallet_adjust` (ADMIN-only; see
   * permissions.ts). Every call is audited with the old/new balance, mode,
   * delta and mandatory reason.
   */
  async adjustBottleWallet(
    vendorId: string,
    customerId: string,
    dto: AdjustBottleWalletDto,
    actor: AuthUser,
  ) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
      select: { id: true, name: true },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId, vendorId },
      select: { id: true, name: true },
    });
    if (!product) throw new NotFoundException('Product not found');

    const { oldBalance, newBalance } = await this.prisma.$transaction(async (tx) => {
      const wallet = await tx.bottleWallet.findUnique({
        where: { customerId_productId: { customerId, productId: dto.productId } },
        select: { balance: true },
      });
      const oldBalance = wallet?.balance ?? 0;
      const newBalance =
        dto.mode === BottleWalletAdjustmentMode.SET ? dto.newBalance! : oldBalance + (dto.delta ?? 0);

      if (newBalance < 0) {
        throw new BadRequestException(
          `Resulting balance cannot be negative (current balance is ${oldBalance}).`,
        );
      }

      const updated = await tx.bottleWallet.upsert({
        where: { customerId_productId: { customerId, productId: dto.productId } },
        create: { customerId, productId: dto.productId, balance: newBalance },
        update: { balance: newBalance },
        select: { balance: true },
      });

      return { oldBalance, newBalance: updated.balance };
    });

    await this.audit.log({
      vendorId,
      userId: actor.userId,
      userName: actor.name,
      action: 'BOTTLE_WALLET_ADJUSTED',
      entity: 'BottleWallet',
      entityId: customerId,
      changes: {
        before: { balance: oldBalance },
        after: {
          balance: newBalance,
          customerId,
          customerName: customer.name,
          productId: product.id,
          productName: product.name,
          mode: dto.mode,
          delta: dto.mode === BottleWalletAdjustmentMode.DELTA ? dto.delta : undefined,
          reason: dto.reason,
        },
      },
    });

    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);

    return {
      customerId,
      productId: product.id,
      productName: product.name,
      oldBalance,
      newBalance,
      mode: dto.mode,
      reason: dto.reason,
    };
  }

  async getConsumptionStats(vendorId: string, customerId: string, query: ConsumptionQueryDto) {
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const r1 = (n: number) => Math.round(n * 10) / 10;
    // Local-date formatting — toISOString() would shift dates across UTC boundaries
    const toDateStr = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
      include: {
        wallets: { include: { product: { select: { id: true, name: true } } } },
      },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    let startDate: Date;
    let endExclusive: Date;
    let periodAllTime = false;

    if (query.allTime === 'true') {
      // Earliest DELIVERY transaction for this customer, fallback to customer.createdAt
      const earliest = await this.prisma.transaction.findFirst({
        where: { customerId, vendorId, type: 'DELIVERY' },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      startDate = earliest ? earliest.createdAt : customer.createdAt;
      startDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate());
      endExclusive = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      periodAllTime = true;
    } else if (query.from || query.to) {
      const toDate = query.to ? new Date(query.to) : new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const fromDate = query.from
        ? new Date(query.from)
        : new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate() - 29);
      startDate = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
      endExclusive = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate() + 1);
    } else if (query.month) {
      const [year, mon] = query.month.split('-').map(Number);
      startDate = new Date(year, mon - 1, 1);
      endExclusive = new Date(year, mon, 1);
    } else {
      // Default: last 30 days (today included)
      const toDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const fromDate = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate() - 29);
      startDate = fromDate;
      endExclusive = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate() + 1);
    }

    const effectiveEnd = endExclusive <= now ? endExclusive : now;
    const periodDays = Math.max(1, Math.ceil((effectiveEnd.getTime() - startDate.getTime()) / 86_400_000));
    // period.to = last inclusive day (endExclusive - 1 day)
    const periodTo = new Date(endExclusive.getTime() - 86_400_000);

    const deliveries = await this.prisma.transaction.findMany({
      where: {
        customerId,
        vendorId,
        type: 'DELIVERY',
        createdAt: { gte: startDate, lt: endExclusive },
      },
      select: {
        filledDropped: true,
        emptyReceived: true,
        createdAt: true,
        product: { select: { id: true, name: true } },
      },
    });

    const deliveryCount = deliveries.length;
    const totalFilled = deliveries.reduce((sum, t) => sum + (t.filledDropped ?? 0), 0);
    const totalEmpty = deliveries.reduce((sum, t) => sum + (t.emptyReceived ?? 0), 0);
    const avgPerDelivery = deliveryCount > 0 ? r2(totalFilled / deliveryCount) : 0;
    const bottlesPerDay = r2(totalFilled / periodDays);
    const avgDaysBetweenDeliveries = deliveryCount > 0 ? r1(periodDays / deliveryCount) : null;

    // Period includes present when effectiveEnd >= now (i.e. endExclusive is in the future or now)
    const periodIncludesNow = endExclusive.getTime() > now.getTime();

    // Per-wallet stats with periodEndWalletBalance reconstruction
    const walletStats = await Promise.all(
      customer.wallets.map(async (w) => {
        const walletDeliveries = deliveries.filter((d) => d.product?.id === w.productId);
        const walletFilled = walletDeliveries.reduce((sum, d) => sum + (d.filledDropped ?? 0), 0);
        const walletEmpty = walletDeliveries.reduce((sum, d) => sum + (d.emptyReceived ?? 0), 0);
        const walletAvg = walletDeliveries.length > 0 ? r2(walletFilled / walletDeliveries.length) : 0;

        let periodEndWalletBalance: number;
        if (periodIncludesNow) {
          periodEndWalletBalance = w.balance;
        } else {
          // Reconstruct balance at period end by reversing changes made after endExclusive
          const [txAgg, damageAgg] = await Promise.all([
            this.prisma.transaction.aggregate({
              where: {
                customerId,
                vendorId,
                productId: w.productId,
                type: { in: ['DELIVERY', 'ADJUSTMENT', 'HISTORICAL'] }, // HISTORICAL = imported history (Data Import): moves the wallet like a delivery
                bottleCount: { not: null },
                createdAt: { gte: endExclusive },
              },
              _sum: { bottleCount: true },
            }),
            this.prisma.damageCase.aggregate({
              where: {
                customerId,
                productId: w.productId,
                caseType: DamageCaseType.LOST,
                status: { in: [DamageCaseStatus.CHARGED, DamageCaseStatus.WAIVED] },
                reviewedAt: { gte: endExclusive },
              },
              _sum: { bottleCount: true },
            }),
          ]);
          const txDeltaAfter = txAgg._sum.bottleCount ?? 0;
          // LOST damage cases DECREMENT the wallet at review time, so add them back
          const damageBottlesAfter = damageAgg._sum.bottleCount ?? 0;
          periodEndWalletBalance = w.balance - txDeltaAfter + damageBottlesAfter;
        }

        const rateNum = periodEndWalletBalance > 0 ? r2((walletAvg / periodEndWalletBalance) * 100) : null;
        const consumptionRate = rateNum !== null ? `${rateNum}%` : 'N/A';

        let rateStatus: 'ON_TARGET' | 'ATTENTION' | 'ACTION' | null = null;
        if (rateNum !== null) {
          if (rateNum >= 70 && rateNum <= 90) rateStatus = 'ON_TARGET';
          else if ((rateNum >= 50 && rateNum < 70) || (rateNum > 90 && rateNum <= 100)) rateStatus = 'ATTENTION';
          else rateStatus = 'ACTION';
        }

        // Use days since first delivery (not full period window) so a new customer
        // with 1 delivery doesn't get their rate diluted across 30 empty days.
        const firstDeliveryAt = walletDeliveries.length > 0
          ? walletDeliveries.reduce((min, d) => (d.createdAt < min ? d.createdAt : min), walletDeliveries[0].createdAt)
          : null;
        const activeDays = firstDeliveryAt
          ? Math.max(1, Math.ceil((effectiveEnd.getTime() - firstDeliveryAt.getTime()) / 86_400_000))
          : periodDays;
        const walletBottlesPerDay = r2(walletFilled / activeDays);

        const includesToday = effectiveEnd.getTime() >= startOfToday.getTime();
        // Require at least 2 deliveries: with only 1 we can't know the cycle yet.
        const estStockDaysLeft =
          includesToday && walletDeliveries.length >= 2 && walletBottlesPerDay > 0
            ? r1(w.balance / walletBottlesPerDay)
            : null;

        return {
          product: w.product,
          currentWalletBalance: w.balance,
          periodEndWalletBalance,
          deliveryCount: walletDeliveries.length,
          totalConsumed: walletFilled,
          totalEmptyReceived: walletEmpty,
          avgPerDelivery: walletAvg,
          bottlesPerDay: walletBottlesPerDay,
          estStockDaysLeft,
          consumptionRate,
          rateStatus,
        };
      }),
    );

    // Trend: previous adjacent window of equal length (null when allTime)
    let trend: {
      prevFrom: string;
      prevTo: string;
      prevBottlesPerDay: number;
      changePct: number | null;
    } | null = null;

    if (!periodAllTime) {
      const windowMs = effectiveEnd.getTime() - startDate.getTime();
      const prevStart = new Date(startDate.getTime() - windowMs);
      const prevEndExclusive = startDate;

      const prevAgg = await this.prisma.transaction.aggregate({
        where: {
          customerId,
          vendorId,
          type: 'DELIVERY',
          createdAt: { gte: prevStart, lt: prevEndExclusive },
        },
        _sum: { filledDropped: true },
      });

      const prevFilled = prevAgg._sum.filledDropped ?? 0;
      const prevBottlesPerDay = r2(prevFilled / periodDays);
      const prevTo = new Date(prevEndExclusive.getTime() - 86_400_000);
      const changePct =
        prevBottlesPerDay > 0 ? r2(((bottlesPerDay - prevBottlesPerDay) / prevBottlesPerDay) * 100) : null;

      trend = {
        prevFrom: toDateStr(prevStart),
        prevTo: toDateStr(prevTo),
        prevBottlesPerDay,
        changePct,
      };
    }

    return {
      customerId: customer.id,
      customerName: customer.name,
      period: {
        from: toDateStr(startDate),
        to: toDateStr(periodTo),
        days: periodDays,
        allTime: periodAllTime,
      },
      summary: {
        deliveryCount,
        totalFilledDropped: totalFilled,
        totalEmptyReceived: totalEmpty,
        avgFilledPerDelivery: avgPerDelivery,
        bottlesPerDay,
        avgDaysBetweenDeliveries,
      },
      byProduct: walletStats,
      trend,
    };
  }

  async getDeliverySchedule(
    vendorId: string,
    customerId: string,
    from: string,
    to: string,
  ) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    // Get customer's delivery schedules (convention: 1=Mon, ..., 7=Sun)
    const schedules = await this.prisma.customerDeliverySchedule.findMany({
      where: { customerId },
      select: { dayOfWeek: true, vanId: true },
    });
    const scheduledDays = new Set(schedules.map((s) => s.dayOfWeek));

    // Use UTC for consistent date range iteration
    const fromDate = new Date(from);
    const toDate = new Date(to);

    // Fetch actual delivery records for the date range
    const sheetItems = await this.prisma.dailySheetItem.findMany({
      where: {
        customerId,
        dailySheet: {
          vendorId,
          date: { gte: fromDate, lte: toDate },
        },
      },
      include: {
        dailySheet: { select: { date: true } },
      },
    });

    // Map date string (YYYY-MM-DD) → actual status
    const actualStatus = new Map<string, string>();
    for (const item of sheetItems) {
      const dateStr = item.dailySheet.date.toISOString().slice(0, 10);
      actualStatus.set(dateStr, item.status);
    }

    // Build schedule by iterating each day in range using UTC methods
    const schedule: { date: string; dayName: string; status: string }[] = [];
    const current = new Date(fromDate);
    while (current <= toDate) {
      const utcDOW = current.getUTCDay();
      const dayOfWeek = utcDOW === 0 ? 7 : utcDOW; // Normalize Sunday (0 -> 7)
      
      if (scheduledDays.has(dayOfWeek)) {
        const dateStr = current.toISOString().slice(0, 10);
        schedule.push({
          date: dateStr,
          dayName: DAY_NAMES[utcDOW],
          status: actualStatus.get(dateStr) ?? 'SCHEDULED',
        });
      }
      current.setUTCDate(current.getUTCDate() + 1);
    }

    return schedule;
  }

  private buildPricingWhere(vendorId: string, dto: BulkPriceFiltersDto) {
    const where: any = { vendorId, isActive: true };

    if (dto.area) {
      where.address = { contains: dto.area, mode: 'insensitive' };
    }

    if (dto.billingType) {
      where.paymentType = dto.billingType;
    }

    if (dto.vanId) {
      where.deliverySchedules = { some: { vanId: dto.vanId } };
    }

    return where;
  }

  private resolveCustomerPrice(
    customer: { customPrices: { productId: string; customPrice: number }[] },
    productId: string,
    basePrice: number,
  ): number {
    const cp = customer.customPrices.find((p) => p.productId === productId);
    return cp ? cp.customPrice : basePrice;
  }

  async previewBulkPricing(vendorId: string, dto: BulkPriceFiltersDto) {
    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId, vendorId },
      select: { basePrice: true },
    });
    if (!product) throw new NotFoundException('Product not found');

    const where = this.buildPricingWhere(vendorId, dto);

    const customers = await this.prisma.customer.findMany({
      where,
      select: {
        id: true,
        name: true,
        address: true,
        customPrices: {
          where: { productId: dto.productId },
          select: { productId: true, customPrice: true },
        },
      },
    });

    const rows = customers
      .map((c) => ({
        id: c.id,
        name: c.name,
        area: c.address,
        currentPrice: this.resolveCustomerPrice(c, dto.productId, product.basePrice),
      }))
      .filter((r) => {
        if (dto.priceFrom !== undefined && r.currentPrice < dto.priceFrom) return false;
        if (dto.priceTo !== undefined && r.currentPrice > dto.priceTo) return false;
        return true;
      });

    // Accurate total count, but only return 50 rows for display to keep payload small.
    // Do NOT add a take limit on the findMany — that would make count inaccurate.
    return { count: rows.length, customers: rows.slice(0, 50) };
  }

  /**
   * Resolve the matched customers for a bulk price update and enqueue a background
   * BullMQ job to perform the (potentially large) set of upserts in batches.
   * Returns immediately with the job id so the request never times out.
   */
  async enqueueBulkPriceUpdate(vendorId: string, dto: BulkPriceUpdateDto) {
    const product = await this.prisma.product.findFirst({
      where: { id: dto.filters.productId, vendorId },
      select: { basePrice: true },
    });
    if (!product) throw new NotFoundException('Product not found');

    const where = this.buildPricingWhere(vendorId, dto.filters);

    const customers = await this.prisma.customer.findMany({
      where,
      select: {
        id: true,
        customPrices: {
          where: { productId: dto.filters.productId },
          select: { productId: true, customPrice: true },
        },
      },
    });

    const customerIds: string[] = [];
    const currentPrices: Record<string, number> = {};

    for (const c of customers) {
      const currentPrice = this.resolveCustomerPrice(c, dto.filters.productId, product.basePrice);
      if (dto.filters.priceFrom !== undefined && currentPrice < dto.filters.priceFrom) continue;
      if (dto.filters.priceTo !== undefined && currentPrice > dto.filters.priceTo) continue;
      customerIds.push(c.id);
      currentPrices[c.id] = currentPrice;
    }

    if (customerIds.length === 0) {
      return { jobId: null, totalCustomers: 0 };
    }

    const job = await this.bulkPriceQueue.add(
      JOB_NAMES.BULK_PRICE_UPDATE,
      {
        vendorId,
        productId: dto.filters.productId,
        customerIds,
        currentPrices,
        action: dto.action,
      },
      { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
    );

    return { jobId: job.id, totalCustomers: customerIds.length };
  }

  async getBulkUpdateJobStatus(vendorId: string, jobId: string) {
    const job = await this.bulkPriceQueue.getJob(jobId);
    if (!job) throw new NotFoundException('Job not found');

    // Multi-tenant security: verify the job belongs to the requesting vendor.
    if (job.data.vendorId !== vendorId) throw new NotFoundException('Job not found');

    const state = await job.getState();
    const progress = (job.progress as number) ?? 0;
    const result = job.returnvalue as { updatedCount: number } | null;

    return {
      jobId: job.id,
      state,
      progress,
      totalCustomers: job.data.customerIds.length,
      updatedCount: result?.updatedCount ?? 0,
    };
  }

  /**
   * Bulk-reassign the delivery schedule (van and/or day) for an explicit set of
   * selected customers, in a single interactive transaction.
   *  - vanId only: keep each customer's existing day(s), repoint their schedule rows to the new van.
   *  - dayOfWeek only: replace each customer's entire schedule with one entry on that
   *    day, keeping their existing van (skipped if they have no van to carry over).
   *  - both: replace each customer's entire schedule with one entry on that day/van.
   */
  async bulkUpdateSchedule(vendorId: string, dto: BulkScheduleUpdateDto) {
    if (!dto.vanId && dto.dayOfWeek === undefined) {
      throw new BadRequestException('Provide a van, a delivery day, or both');
    }

    const customers = await this.prisma.customer.findMany({
      where: { id: { in: dto.customerIds }, vendorId },
      select: {
        id: true,
        name: true,
        deliverySchedules: { select: { vanId: true } },
      },
    });

    if (customers.length === 0) {
      throw new NotFoundException('No matching customers found');
    }

    if (dto.vanId) {
      const van = await this.prisma.van.findFirst({
        where: { id: dto.vanId, vendorId, isActive: true },
        select: { id: true },
      });
      if (!van) throw new NotFoundException('Van not found or inactive');
    }

    const skipped: Array<{ customerId: string; name: string; reason: string }> = [];

    await this.prisma.$transaction(async (tx) => {
      for (const customer of customers) {
        if (dto.dayOfWeek !== undefined) {
          const vanId = dto.vanId ?? customer.deliverySchedules[0]?.vanId;
          if (!vanId) {
            skipped.push({ customerId: customer.id, name: customer.name, reason: 'No van assigned' });
            continue;
          }
          await tx.customerDeliverySchedule.deleteMany({ where: { customerId: customer.id } });
          await tx.customerDeliverySchedule.create({
            data: { customerId: customer.id, vanId, dayOfWeek: dto.dayOfWeek },
          });
        } else if (dto.vanId) {
          await tx.customerDeliverySchedule.updateMany({
            where: { customerId: customer.id },
            data: { vanId: dto.vanId },
          });
        }
      }
    });

    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);

    const updatedCount = customers.length - skipped.length;

    await this.audit.log({
      vendorId,
      action: 'BULK_UPDATE',
      entity: 'CustomerDeliverySchedule',
      changes: {
        after: {
          customerIds: dto.customerIds,
          vanId: dto.vanId,
          dayOfWeek: dto.dayOfWeek,
          updatedCount,
        },
      },
    });

    return {
      requestedCount: dto.customerIds.length,
      updatedCount,
      skippedCount: skipped.length,
      skipped,
    };
  }

  /**
   * Deactivate many customers in one call. A customer with a still-PENDING
   * delivery is never skipped — those stops are auto-CANCELLED for every
   * deactivated customer, exactly as the single flow does.
   *
   * A customer with an outstanding balance and/or bottles is skipped UNLESS
   * `dto.force` is set, in which case it is written off exactly like the
   * single-customer force path — gated per-blocker by the same permissions
   * (`customers:force_deactivate` / `customers:force_deactivate_bottles`).
   * A customer whose blocker the caller isn't permitted to force still lands
   * in `skipped` (with a reason naming the missing permission), so one
   * under-permissioned or blocked account never fails the whole batch.
   */
  /**
   * Assign (or, with no group, clear) the group of many customers at once. The same validation as
   * a single edit applies; customers not in this vendor are silently ignored by the vendorId scope.
   */
  async bulkAssignGroup(vendorId: string, dto: BulkAssignGroupDto) {
    const grouping = await resolveCustomerGrouping(this.prisma, vendorId, dto.groupId, dto.subGroupId);
    const { count } = await this.prisma.customer.updateMany({
      where: { id: { in: dto.customerIds }, vendorId },
      data: grouping,
    });
    await this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS);
    await this.audit.log({
      vendorId,
      action: 'UPDATE',
      entity: 'Customer',
      changes: { after: { bulkAssignGroup: { ...grouping, customerCount: count } } },
    });
    return { updated: count };
  }

  async bulkDeactivate(vendorId: string, dto: BulkDeactivateDto, actor?: AuthUser) {
    const force = dto.force ?? false;
    const customers = await this.prisma.customer.findMany({
      where: { id: { in: dto.customerIds }, vendorId, isActive: true },
      select: { id: true, name: true, financialBalance: true },
    });

    if (customers.length === 0) {
      throw new NotFoundException('No matching active customers found');
    }

    let canForceBalance = false;
    let canForceBottles = false;
    let canForceDeposits = false;
    if (force) {
      if (!actor) {
        throw new ForbiddenException('Force deactivate requires an authenticated actor.');
      }
      [canForceBalance, canForceBottles, canForceDeposits] = await Promise.all([
        this.permissions.can(actor.userId, 'customers:force_deactivate'),
        this.permissions.can(actor.userId, 'customers:force_deactivate_bottles'),
        this.permissions.can(actor.userId, 'customer_deposits:write_off'),
      ]);
    }

    const skipped: Array<{ customerId: string; name: string; reason: string }> = [];
    const toDeactivate: string[] = [];
    const toForceDeactivate: Array<{
      id: string;
      owed: number;
      wallets: Array<{ productId: string; balance: number; name: string }>;
      deposits: Array<{ id: string; customerId: string; type: 'CASH' | 'BOTTLE'; productId: string | null; balance: number }>;
    }> = [];

    for (const customer of customers) {
      const outstandingWallets = await this.prisma.bottleWallet.findMany({
        where: { customerId: customer.id, balance: { not: 0 } },
        select: { balance: true, productId: true, product: { select: { name: true } } },
      });
      // Customer Deposits — Closure Settlement (owner-requested 2026-09-29):
      // same third blocker as the single-customer deactivate() above.
      const activeDeposits = await this.prisma.customerDeposit.findMany({
        where: { customerId: customer.id, vendorId, balance: { not: 0 } },
        select: { id: true, customerId: true, type: true, productId: true, balance: true, product: { select: { name: true } } },
      });
      const owed = Number(customer.financialBalance ?? 0);
      const hasBottles = outstandingWallets.length > 0;
      const hasBalance = owed > 0;
      const hasDeposits = activeDeposits.length > 0;

      if (!hasBottles && !hasBalance && !hasDeposits) {
        toDeactivate.push(customer.id);
        continue;
      }

      const balanceCovered = !hasBalance || canForceBalance;
      const bottlesCovered = !hasBottles || canForceBottles;
      const depositsCovered = !hasDeposits || canForceDeposits;
      if (force && balanceCovered && bottlesCovered && depositsCovered) {
        toForceDeactivate.push({
          id: customer.id,
          owed: hasBalance ? owed : 0,
          wallets: outstandingWallets.map((w) => ({
            productId: w.productId,
            balance: w.balance,
            name: w.product.name,
          })),
          deposits: activeDeposits.map((d) => ({
            id: d.id,
            customerId: d.customerId,
            type: d.type,
            productId: d.productId,
            balance: d.balance,
          })),
        });
        continue;
      }

      const reasons: string[] = [];
      if (hasBalance) {
        reasons.push(
          `Outstanding balance ₨${owed.toLocaleString()}` +
            (force && !canForceBalance ? ' (missing customers:force_deactivate)' : ''),
        );
      }
      if (hasBottles) {
        const summary = outstandingWallets.map((w) => `${w.product.name}: ${w.balance}`).join(', ');
        reasons.push(
          `Outstanding bottles (${summary})` +
            (force && !canForceBottles ? ' (missing customers:force_deactivate_bottles)' : ''),
        );
      }
      if (hasDeposits) {
        const summary = activeDeposits
          .map((d) => `${d.type === 'CASH' ? 'Cash deposit' : `${d.product?.name ?? 'Bottle'} deposit`}: ${d.balance}`)
          .join(', ');
        reasons.push(
          `Outstanding deposit (${summary})` +
            (force && !canForceDeposits ? ' (missing customer_deposits:write_off)' : ''),
        );
      }
      skipped.push({
        customerId: customer.id,
        name: customer.name,
        reason: force
          ? reasons.join(' and ')
          : `${reasons.join(' and ')} — deactivate individually or with Force to write off`,
      });
    }

    const allIds = [...toDeactivate, ...toForceDeactivate.map((c) => c.id)];
    let cancelledDeliveries = 0;
    let writtenOff = 0;
    let bottlesWrittenOff = 0;
    let depositsWrittenOff = 0;

    if (allIds.length > 0) {
      await this.prisma.$transaction(async (tx) => {
        const cancelled = await tx.dailySheetItem.updateMany({
          where: {
            customerId: { in: allIds },
            status: DeliveryStatus.PENDING,
            dailySheet: { isClosed: false },
          },
          data: { status: DeliveryStatus.CANCELLED },
        });
        cancelledDeliveries = cancelled.count;

        if (toDeactivate.length > 0) {
          await tx.customer.updateMany({
            where: { id: { in: toDeactivate } },
            data: { isActive: false },
          });
        }

        const by = actor?.name ?? actor?.userId ?? 'unknown';
        for (const c of toForceDeactivate) {
          if (c.owed > 0) {
            await tx.transaction.create({
              data: {
                type: TransactionType.ADJUSTMENT,
                vendorId,
                customerId: c.id,
                amount: -c.owed,
                description: `Bad-debt write-off on account closure — company loss (bulk force deactivate by ${by})`,
              },
            });
            await tx.customer.update({
              where: { id: c.id },
              data: { financialBalance: { increment: -c.owed } },
            });
            writtenOff += c.owed;
          }
          for (const w of c.wallets) {
            await tx.transaction.create({
              data: {
                type: TransactionType.ADJUSTMENT,
                vendorId,
                customerId: c.id,
                productId: w.productId,
                bottleCount: -w.balance,
                amount: 0,
                description: `Bottle write-off on account closure — company loss (bulk force deactivate by ${by}) — ${w.name}: ${w.balance}`,
              },
            });
            await tx.bottleWallet.update({
              where: { customerId_productId: { customerId: c.id, productId: w.productId } },
              data: { balance: { increment: -w.balance } },
            });
            bottlesWrittenOff += 1;
          }
          for (const d of c.deposits) {
            // Never a company loss, for CASH or BOTTLE alike — same reasoning
            // as the single-customer deactivate() above: the customer handed
            // something of value to the company as security, so writing it
            // off just means the company keeps what it already held.
            const note = `${d.type === 'CASH' ? 'Cash' : 'Bottle'} deposit forfeited on account closure — kept by the company, not refunded (bulk force deactivate by ${by})`;
            await this.customerDeposits.writeOffTx(tx, actor as AuthUser, d, note);
            depositsWrittenOff += 1;
          }
          await tx.customer.update({ where: { id: c.id }, data: { isActive: false } });
        }
      });

      await Promise.all([
        this.cache.invalidateVendorEntity(vendorId, CACHE_KEYS.CUSTOMERS),
        ...(cancelledDeliveries > 0 ? [this.cache.invalidateDailyDashboard(vendorId)] : []),
        ...(toForceDeactivate.length > 0
          ? [
              this.cache.invalidateOverview(vendorId),
              this.cache.invalidateAnalytics(vendorId),
              ...toForceDeactivate.map((c) => this.cache.invalidateCustomerWallets(vendorId, c.id)),
            ]
          : []),
      ]);
      await this.audit.log({
        vendorId,
        userId: actor?.userId,
        userName: actor?.name,
        action: toForceDeactivate.length > 0 ? 'BULK_FORCE_DEACTIVATE' : 'BULK_DEACTIVATE',
        entity: 'Customer',
        changes: {
          after: {
            customerIds: allIds,
            deactivatedCount: allIds.length,
            cancelledDeliveries,
            forceDeactivatedCount: toForceDeactivate.length,
            writtenOff,
            bottlesWrittenOff,
            depositsWrittenOff,
          },
        },
      });
    }

    return {
      requestedCount: dto.customerIds.length,
      deactivatedCount: allIds.length,
      forceDeactivatedCount: toForceDeactivate.length,
      writtenOff,
      bottlesWrittenOff,
      depositsWrittenOff,
      cancelledDeliveries,
      skippedCount: skipped.length,
      skipped,
    };
  }

  async getFinancialSummary(vendorId: string, customerId: string) {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, vendorId },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const now = new Date();
    const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const currentMonthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
    const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const lastMonthEnd = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);

    const [currentTxns, lastTxns, lastMonthItems, lastDelivery] = await Promise.all([
      // Current month transactions
      this.prisma.transaction.findMany({
        where: { customerId, vendorId, createdAt: { gte: currentMonthStart, lte: currentMonthEnd } },
        select: { type: true, amount: true },
      }),
      // Last month transactions
      this.prisma.transaction.findMany({
        where: { customerId, vendorId, createdAt: { gte: lastMonthStart, lte: lastMonthEnd } },
        select: { type: true, amount: true },
      }),
      // Last month delivery items (for bottle count)
      this.prisma.dailySheetItem.findMany({
        where: {
          customerId,
          status: 'COMPLETED',
          dailySheet: { vendorId, date: { gte: lastMonthStart, lte: lastMonthEnd } },
        },
        select: { filledDropped: true, emptyReceived: true },
      }),
      // Most recent completed delivery
      this.prisma.dailySheetItem.findFirst({
        where: { customerId, status: 'COMPLETED', dailySheet: { vendorId } },
        orderBy: { createdAt: 'desc' },
        include: { dailySheet: { select: { date: true } } },
      }),
    ]);

    const sum = (txns: { type: string; amount: number }[], type: string) =>
      txns.filter((t) => t.type === type).reduce((acc, t) => acc + t.amount, 0);

    const currentMonthDue = sum(currentTxns, 'DELIVERY');
    const currentMonthPaid = sum(currentTxns, 'PAYMENT');
    const lastMonthDue = sum(lastTxns, 'DELIVERY');
    const lastMonthPaid = sum(lastTxns, 'PAYMENT');
    const lastMonthBottles = lastMonthItems.reduce((acc, i) => acc + (i.filledDropped ?? 0), 0);

    return {
      currentMonth: {
        due: currentMonthDue,
        paid: currentMonthPaid,
        outstanding: currentMonthDue - currentMonthPaid,
      },
      lastMonth: {
        due: lastMonthDue,
        paid: lastMonthPaid,
        outstanding: lastMonthDue - lastMonthPaid,
        bottlesDelivered: lastMonthBottles,
      },
      lastDeliveryDate: lastDelivery?.dailySheet?.date ?? null,
      lastDeliveryBottles: lastDelivery?.filledDropped ?? 0,
      runningBalance: customer.financialBalance,
    };
  }
}
