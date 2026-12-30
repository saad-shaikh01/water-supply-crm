import { Injectable } from '@nestjs/common';
import { PrismaService } from '@water-supply-crm/database';
import { CacheInvalidationService, CACHE_KEYS } from '@water-supply-crm/caching';
import { ProductCostKind, TransactionType } from '@prisma/client';
import { ADJUSTMENT_CATEGORY_KEYS, monthRange, round2 } from './profit-loss.util';
import { ProfitLossService } from './profit-loss.service';
import { buildCostLookup } from '../van-cash-ledger/supplier-bill.service';

const CACHE_TTL_SECONDS = 60;

/** Raw additive figures for one bucket of customers. */
interface Figures {
  customers: number;
  delivered: number;
  bottles: number;
  sale: number;
  received: number;
  directCost: number;
  costedBottles: number;
  /** Bottles used to split shared expenses (never negative). */
  shareBottles: number;
}

const emptyFigures = (): Figures => ({
  customers: 0, delivered: 0, bottles: 0, sale: 0, received: 0, directCost: 0, costedBottles: 0, shareBottles: 0,
});

function addFigures(rows: Figures[]): Figures {
  const out = emptyFigures();
  for (const r of rows) for (const k of Object.keys(out) as (keyof Figures)[]) out[k] += r[k];
  return out;
}

/**
 * Profit & Loss split by customer group (docs/features/group-wise-analytics.md §4.4).
 * Separate from ProfitLossService so the company P&L is computed exactly as before.
 *
 * Sale, bottles and received are exact. Shared expenses are an ESTIMATE, split by
 * bottles. Customers are counted under the group they are in today.
 */
@Injectable()
export class GroupProfitLossService {
  constructor(
    private prisma: PrismaService,
    private cache: CacheInvalidationService,
    private profitLoss: ProfitLossService,
  ) {}

  async getByGroup(vendorId: string, monthInput?: string) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id: vendorId },
      select: { customerGroupingEnabled: true },
    });
    if (!vendor?.customerGroupingEnabled) return { enabled: false as const };

    // Company figures come from the unchanged cash-basis P&L (it also validates the month).
    const company: any = await this.profitLoss.getProfitLoss(vendorId, monthInput);
    const month: string = company.month;

    const cacheKey = this.cache.vendorKey(vendorId, `${CACHE_KEYS.DASHBOARD}:analytics:profit-loss-group:v1:${month}`);
    const cached = await this.cache.get<any>(cacheKey);
    if (cached) return cached;

    const { start, end } = monthRange(month);
    const range = { gte: start, lte: end };

    const [groups, customers, sales, payments, items, costRows] = await Promise.all([
      this.prisma.customerGroup.findMany({
        where: { vendorId },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, parentId: true, deletedAt: true },
      }),
      this.prisma.customer.findMany({
        where: { vendorId },
        select: { id: true, groupId: true, subGroupId: true, isActive: true },
      }),
      // Same row sets as the company P&L, only grouped by customer.
      this.prisma.transaction.groupBy({
        by: ['customerId'],
        where: { vendorId, type: TransactionType.DELIVERY, dailySheet: { date: range } },
        _sum: { amount: true, filledDropped: true, filledReceived: true },
      }),
      this.prisma.transaction.groupBy({
        by: ['customerId'],
        where: { vendorId, type: TransactionType.PAYMENT, createdAt: range },
        _sum: { amount: true },
      }),
      this.prisma.dailySheetItem.findMany({
        where: { status: { not: 'VOIDED' }, filledDropped: { gt: 0 }, dailySheet: { vendorId, date: range } },
        select: { customerId: true, productId: true, filledDropped: true, dailySheet: { select: { date: true } } },
      }),
      this.prisma.productCost.findMany({
        where: { vendorId, voidedAt: null },
        orderBy: { effectiveFrom: 'asc' },
      }),
    ]);

    // Leaf buckets: (group, sub-group). '' = none. A customer-less row lands in "No group".
    const leafKey = (groupId: string | null | undefined, subGroupId: string | null | undefined) =>
      `${groupId ?? ''}|${groupId ? subGroupId ?? '' : ''}`;
    const leaves = new Map<string, Figures>();
    const leaf = (key: string) => {
      let row = leaves.get(key);
      if (!row) leaves.set(key, (row = emptyFigures()));
      return row;
    };
    const keyByCustomer = new Map<string, string>();
    for (const c of customers) {
      const key = leafKey(c.groupId, c.subGroupId);
      keyByCustomer.set(c.id, key);
      if (c.isActive) leaf(key).customers += 1;
    }
    const of = (customerId: string | null) => leaf((customerId && keyByCustomer.get(customerId)) || leafKey(null, null));

    for (const s of sales) {
      const row = of(s.customerId);
      row.sale += s._sum.amount ?? 0;
      row.bottles += (s._sum.filledDropped ?? 0) - (s._sum.filledReceived ?? 0);
    }
    // PAYMENT rows are stored negative.
    for (const p of payments) of(p.customerId).received -= p._sum.amount ?? 0;

    const bottleCost = buildCostLookup(costRows.filter((c) => c.kind === ProductCostKind.BOTTLE));
    const capCost = buildCostLookup(costRows.filter((c) => c.kind === ProductCostKind.CAP));
    for (const item of items) {
      const row = of(item.customerId);
      row.delivered += item.filledDropped;
      const date = item.dailySheet.date;
      const bottle = bottleCost(item.productId, date);
      if (bottle) {
        row.directCost += item.filledDropped * bottle.costPerUnit;
        row.costedBottles += item.filledDropped;
      }
      const cap = capCost(item.productId, date);
      if (cap) row.directCost += item.filledDropped * cap.costPerUnit;
    }
    for (const row of leaves.values()) row.shareBottles = Math.max(row.bottles, 0);

    // Plant and caps are already charged as direct cost, so their payments are not shared again.
    const directKeys = new Set<string>([...ADJUSTMENT_CATEGORY_KEYS.PLANT, ...ADJUSTMENT_CATEGORY_KEYS.CAPS]);
    const plantCapsPaid = (company.domains as Array<{ categories: Array<{ key: string; amount: number }> }>)
      .flatMap((d) => d.categories)
      .filter((c) => directKeys.has(c.key))
      .reduce((s, c) => s + c.amount, 0);
    const sharedExpenses = round2(company.summary.totalExpenses - plantCapsPaid);

    const total = addFigures([...leaves.values()]);

    const present = (f: Figures) => {
      // No cost on file at all: show nothing rather than a profit that ignores cost.
      const uncosted = f.delivered > 0 && f.costedBottles === 0;
      const share = total.shareBottles > 0 ? f.shareBottles / total.shareBottles : null;
      const directProfit = uncosted ? null : round2(f.sale - f.directCost);
      const sharedExpense = share === null ? null : round2(sharedExpenses * share);
      return {
        customers: f.customers,
        bottles: f.bottles,
        sale: round2(f.sale),
        received: round2(f.received),
        directCost: uncosted ? null : round2(f.directCost),
        costCoverage: f.delivered > 0 ? Math.round((f.costedBottles / f.delivered) * 100) : null,
        directProfit,
        sharePercent: share === null ? null : round2(share * 100),
        sharedExpense,
        estimatedNet: directProfit === null || sharedExpense === null ? null : round2(directProfit - sharedExpense),
      };
    };

    const hasData = (f: Figures) => f.customers > 0 || f.sale !== 0 || f.received !== 0 || f.delivered > 0;
    const segment = (groupId: string) => {
      const own = [...leaves.entries()].filter(([k]) => k.startsWith(`${groupId}|`));
      return { figures: addFigures(own.map(([, f]) => f)), own: new Map(own) };
    };

    const segments = groups
      .filter((g) => !g.parentId)
      .map((g) => {
        const { figures, own } = segment(g.id);
        const children = groups.filter((s) => s.parentId === g.id);
        const subRows = children.length
          ? [
              ...children.map((s) => ({ id: s.id, name: s.name, deleted: !!s.deletedAt, figures: own.get(`${g.id}|${s.id}`) ?? emptyFigures() })),
              { id: 'none', name: 'No sub-group', deleted: false, figures: own.get(`${g.id}|`) ?? emptyFigures() },
            ].filter((s) => hasData(s.figures) || (s.id !== 'none' && !s.deleted))
          : [];
        return {
          id: g.id,
          name: g.name,
          deleted: !!g.deletedAt,
          figures,
          subSegments: subRows.map(({ figures: f, ...s }) => ({ ...s, ...present(f) })),
        };
      })
      .filter((g) => hasData(g.figures) || !g.deleted)
      .map(({ figures, ...g }) => ({ ...g, ...present(figures) }));

    const ungrouped = leaves.get(leafKey(null, null)) ?? emptyFigures();

    const result = {
      enabled: true as const,
      month,
      segments: [...segments, { id: 'none', name: 'No group', deleted: false, subSegments: [], ...present(ungrouped) }],
      total: present(total),
      company: {
        sale: company.summary.saleAmount,
        totalExpenses: company.summary.totalExpenses,
        saleProfit: company.summary.saleProfit,
        plantCapsPaid: round2(plantCapsPaid),
        plantCapsCost: round2(total.directCost),
        sharedExpenses,
      },
    };

    await this.cache.set(cacheKey, result, CACHE_TTL_SECONDS);
    return result;
  }
}
