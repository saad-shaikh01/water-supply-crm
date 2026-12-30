'use client';

import {
  Card, CardContent, CardHeader, CardTitle, Skeleton,
} from '@water-supply-crm/ui';
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar,
  PieChart, Pie, Cell, XAxis, YAxis, Tooltip, CartesianGrid, Legend,
} from 'recharts';
import { useTheme } from 'next-themes';
import { useFinancialAnalytics } from '../hooks/use-analytics';
import {
  TrendingUp, TrendingDown, DollarSign, Percent, Landmark, Wallet, Clock, Store, ArrowUpRight, ArrowDownRight,
  Users, ShieldAlert, PackageSearch, AlertTriangle, ShieldCheck,
} from 'lucide-react';
import { cn } from '@water-supply-crm/ui';
import { useCan } from '../../authz/hooks/use-can';
import type { GroupParams } from '../api/analytics.api';
import { HiddenCardsNote } from './group-scope-ui';

const PIE_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

function fmt(n: number) {
  return `₨${n.toLocaleString('en', { maximumFractionDigits: 0 })}`;
}

/** Small "+12% vs last period" chip — green for good news, red for bad, flips for expenses (a rise is bad there). */
function DeltaChip({ pct, invert }: { pct: number | null; invert?: boolean }) {
  if (pct === null) return null;
  const isGood = invert ? pct <= 0 : pct >= 0;
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-[11px] font-bold', isGood ? 'text-emerald-500' : 'text-destructive')}>
      {pct >= 0 ? <ArrowUpRight className="h-3 w-3" /> : <ArrowDownRight className="h-3 w-3" />}
      {Math.abs(pct)}% vs last period
    </span>
  );
}

function StatCard({
  label, value, icon: Icon, positive, deltaPct, deltaInvert, sublabel,
}: {
  label: string; value: string; icon: any; positive?: boolean; deltaPct?: number | null; deltaInvert?: boolean; sublabel?: string;
}) {
  return (
    <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
      <CardContent className="pt-6">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-primary/10 shrink-0">
            <Icon className="h-5 w-5 text-primary" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground uppercase tracking-widest font-bold">{label}</p>
            <p className={`text-lg sm:text-xl font-bold mt-0.5 break-words ${positive === false ? 'text-destructive' : ''}`}>{value}</p>
            {deltaPct !== undefined && <DeltaChip pct={deltaPct} invert={deltaInvert} />}
            {sublabel && <p className="text-[11px] text-muted-foreground mt-0.5">{sublabel}</p>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function FinancialTab({ from, to, vanId, group }: { from: string; to: string; vanId?: string; group?: GroupParams }) {
  const { data, isLoading } = useFinancialAnalytics(from, to, vanId, group);
  // Historical Product Cost & COGS (docs/features/product-cost-history-and-cogs.md
  // §7.6/§8) — gates the new COGS/Gross-Profit section and the new revenue-by-product
  // cost/margin columns. Plain `analytics:view` (already gating this whole tab) is
  // unaffected; someone without `view_margins` sees this tab exactly as it looked
  // before this feature shipped — nothing new rendered, no gap.
  const canViewMargins = useCan('analytics:view_margins');
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const gridColor = isDark ? '#333' : '#eee';
  const tooltipStyle = {
    backgroundColor: isDark ? '#18181b' : '#ffffff',
    border: '1px solid rgba(128,128,128,0.2)',
    borderRadius: '12px',
    fontSize: '12px',
    fontWeight: 'bold',
    color: isDark ? '#fff' : '#111',
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-[2rem]" />)}
        </div>
        <Skeleton className="h-[300px] w-full rounded-2xl" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-[300px] rounded-2xl" />
          <Skeleton className="h-[300px] rounded-2xl" />
        </div>
      </div>
    );
  }

  const d = data as any;
  if (!d) return null;

  const revenue = d.revenue?.total ?? 0;
  const expenses = d.expenses?.total ?? 0;
  const profit = d.profit?.total ?? 0;
  const profitMargin = d.profitMargin ?? 0;
  const collectionRate = d.collectionRate ?? 0;
  const momGrowth = d.momGrowth as { revenueChangePct: number | null; profitChangePct: number | null } | null;
  const payrollCost = d.payrollCost ?? 0;
  const netProfit = d.netProfit ?? profit;
  const netProfitMargin = d.netProfitMargin ?? profitMargin;
  const discrepancyWriteOff = d.discrepancyWriteOff ?? { total: 0, details: [] };
  const revenueByProduct = d.revenueByProduct ?? [];

  // Historical Product Cost & COGS — additive fields only, §5 of the design doc.
  // grossProfit/grossProfitMargin are `null` (never a fabricated 0/100%) when there's
  // no cost data at all for the period; cogs.isPartial is the single flag to key any
  // caveat UI off (never re-derive it from coverage !== 100 here).
  const cogs = d.cogs ?? { total: 0, byProduct: [], uncostedBottles: 0, coverage: null, isPartial: false };
  const grossProfit: number | null = d.grossProfit ?? null;
  const grossProfitMargin: number | null = d.grossProfitMargin ?? null;

  // Caps as a separate cost stream (owner request 2026-09-22) — same shape
  // as `cogs`/`grossProfit` above, purely additive; `grossProfit` above stays
  // the bottle-only figure it always was, `grossProfitAfterCaps` is the new
  // one that also deducts cap cost.
  const capCogs = d.capCogs ?? { total: 0, byProduct: [], uncostedBottles: 0, coverage: null, isPartial: false };
  const grossProfitAfterCaps: number | null = d.grossProfitAfterCaps ?? null;
  const grossProfitAfterCapsMargin: number | null = d.grossProfitAfterCapsMargin ?? null;

  // Plant Balance (owner-requested 2026-09-15 follow-up) — ALL-TIME, never
  // scoped by the page's from/to filter (mirrors officeCash.available below):
  // this is a running "how much do we still owe the plant" liability, not a
  // period P&L number. `outstanding` can be negative (an advance/credit paid
  // ahead of cost incurred) — that's a valid state, not an error.
  const plantBalance = d.plantBalance ?? { totalCogs: 0, totalPaid: 0, outstanding: 0 };
  // Cap Balance (owner request 2026-09-22) — same shape, reconciled against
  // the CAPS_PURCHASED expense category instead.
  const capBalance = d.capBalance ?? { totalCogs: 0, totalPaid: 0, outstanding: 0 };

  // Group view: company-wide figures come back null and their sections are hidden, never shown as 0.
  const scoped = !!d.scoped;
  const onDeliveryRate: number | null = d.onDeliveryCollectionRate ?? null;

  const profitByDay = ((scoped ? d.revenue?.byDay?.map((r: any) => ({ date: r.date, revenue: r.amount })) : d.profit?.byDay) ?? []).map((p: any) => ({
    date: p.date.slice(5), // MM-DD
    Revenue: p.revenue,
    Expenses: p.expenses,
    Profit: p.profit,
  }));

  const expensesByCategory = d.expenses?.byCategory ?? [];
  const revenueByRoute = (d.revenueByRoute ?? []).slice(0, 8);
  const { CASH = 0, MONTHLY = 0 } = d.revenueByPaymentType ?? {};

  const vanBreakdown = d.cashByVan ?? [];
  const walkInCash = d.walkInCash ?? { collected: 0, expected: 0, sheetCount: 0 };
  const officeCash = d.officeCash ?? {
    scope: 'OFFICE', available: 0, periodExpense: 0, periodCashIn: 0, periodRemitted: 0, pendingHandoverCount: 0, pendingRemittanceCount: 0,
  };
  const deposits = d.deposits ?? {
    heldCash: 0, heldBottles: 0, cashHolders: 0, bottleHolders: 0,
    period: { collected: 0, refunded: 0, appliedToBalance: 0, writtenOff: 0 },
  };
  const hasDeposits =
    deposits.heldCash > 0 || deposits.heldBottles > 0 || Object.values(deposits.period as Record<string, number>).some((v) => v > 0);
  // A single van is already selected — the per-van table below would just
  // repeat that one row, so it's skipped in favor of the summary cards above.
  const isVanScoped = !!vanId;
  const cashLabel = isVanScoped ? 'Van Cash on Hand' : 'Office Cash Available';
  const cashSublabel = isVanScoped ? 'not yet handed to office' : 'as of now';

  return (
    <div className="space-y-4">
      {scoped && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <StatCard label="Total Revenue" value={fmt(revenue)} icon={TrendingUp} deltaPct={momGrowth?.revenueChangePct} />
            <StatCard
              label="On-delivery Collection"
              value={onDeliveryRate === null ? '—' : `${onDeliveryRate}%`}
              icon={Percent}
              sublabel="cash customers: paid at the door ÷ billed"
            />
          </div>
          {canViewMargins && (
            <div className="space-y-4">
              {cogs.coverage !== null && cogs.coverage > 0 && (cogs.isPartial || capCogs.isPartial) && (
                <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex items-start gap-3">
                  <AlertTriangle className="h-5 w-5 text-amber-500 mt-0.5 flex-shrink-0" />
                  <p className="text-xs text-muted-foreground min-w-0">
                    Bottle cost is known for {cogs.coverage}% of bottles and cap cost for {capCogs.coverage ?? 0}%.
                    Direct profit may be overstated.
                  </p>
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {grossProfitAfterCaps === null ? (
                  <StatCard label="Direct Profit" value="—" icon={DollarSign} sublabel={cogs.coverage === 0 ? 'Add product cost' : 'no deliveries in this period'} />
                ) : (
                  <>
                    <StatCard label="COGS (Cost of Goods Sold)" value={fmt(cogs.total)} icon={PackageSearch} positive={false} />
                    <StatCard label="Cap COGS" value={fmt(capCogs.total)} icon={PackageSearch} positive={false} />
                    <StatCard label="Direct Profit" value={fmt(grossProfitAfterCaps)} icon={DollarSign} positive={grossProfitAfterCaps >= 0} sublabel="revenue − bottle and cap cost" />
                    <StatCard label="Direct Profit Margin" value={grossProfitAfterCapsMargin === null ? '—' : `${grossProfitAfterCapsMargin}%`} icon={Percent} positive={(grossProfitAfterCapsMargin ?? 0) >= 0} />
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Summary cards */}
      {!scoped && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Total Revenue" value={fmt(revenue)} icon={TrendingUp} deltaPct={momGrowth?.revenueChangePct} />
        <StatCard label="Total Expenses" value={fmt(expenses)} icon={TrendingDown} positive={false} />
        {/* Legacy pre-COGS figure (`profitTotal` = revenue - expenses, no cost of
            goods). Relabeled 2026-09-15 polish pass to resolve the duplicate-"Gross
            Profit" naming confusion flagged in design doc §6/D8: the COGS-aware
            figure below is now the one titled "Gross Profit" (the accounting-correct
            meaning of that term), so this legacy figure is named for what it actually
            is instead of competing for the same label. Backend value unchanged. */}
        <StatCard label="Profit (Pre-COGS)" value={fmt(profit)} icon={DollarSign} positive={profit >= 0} deltaPct={momGrowth?.profitChangePct} />
        <StatCard label="Profit Margin (Pre-COGS)" value={`${profitMargin}%`} icon={Percent} positive={profitMargin >= 0} />
        <StatCard label="Collection Rate" value={`${collectionRate}%`} icon={Percent} />
      </div>}

      {/* Gross Profit / COGS (docs/features/product-cost-history-and-cogs.md §5-§7.6)
          — additive waterfall step: Revenue → COGS → Gross Profit, sitting between the
          top summary row and the Payroll/Net Profit row below. Hidden entirely (not
          disabled/greyed) for a viewer without `analytics:view_margins`. */}
      {!scoped && canViewMargins && (
        <div className="space-y-4">
          {cogs.isPartial && (
            <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-500 mt-0.5 flex-shrink-0" />
              <div className="flex-1 min-w-0 space-y-1">
                <p className="text-sm font-bold text-amber-700 dark:text-amber-400">Gross Profit May Be Understated</p>
                <p className="text-xs text-muted-foreground">
                  {cogs.uncostedBottles.toLocaleString()} bottle{cogs.uncostedBottles === 1 ? '' : 's'} delivered this period had no recorded plant cost on file
                  {cogs.coverage !== null ? ` (${cogs.coverage}% cost coverage)` : ''}. Add a Cost History entry for the affected product(s) to include them in COGS.
                </p>
              </div>
            </div>
          )}

          {grossProfit === null ? (
            <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
              <CardContent className="pt-6 flex flex-col items-center justify-center gap-2 py-10 text-center">
                <PackageSearch className="h-8 w-8 text-muted-foreground" />
                <p className="text-sm font-bold text-muted-foreground">No cost history recorded yet for this period</p>
                <p className="text-xs text-muted-foreground max-w-sm">
                  Add a plant cost entry under a product&apos;s Cost History to start tracking Gross Profit and margin.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              <StatCard
                label="COGS (Cost of Goods Sold)"
                value={fmt(cogs.total)}
                icon={PackageSearch}
                positive={false}
                sublabel={cogs.coverage !== null ? `${cogs.coverage}% of bottles costed` : undefined}
              />
              {/* The accounting-correct Gross Profit (Revenue - COGS). Carries the
                  plain "Gross Profit" label as of the 2026-09-15 polish pass — the
                  legacy pre-COGS figure in the top summary row was relabeled
                  "Profit (Pre-COGS)" instead, resolving design doc §6/D8's flagged
                  naming ambiguity. Backend value unchanged (still `grossProfit`). */}
              <StatCard label="Gross Profit" value={fmt(grossProfit)} icon={DollarSign} positive={grossProfit >= 0} />
              <StatCard
                label="Gross Profit Margin"
                value={grossProfitMargin === null ? '—' : `${grossProfitMargin}%`}
                icon={Percent}
                positive={(grossProfitMargin ?? 0) >= 0}
              />
            </div>
          )}
        </div>
      )}

      {/* Cap Cost (owner request 2026-09-22) — caps are purchased separately from
          the plant, on their own payment, so their cost is tracked and shown as its
          own line rather than blended into the bottle COGS above. Same gate as
          Gross Profit/COGS since it's the same class of margin-sensitive data. */}
      {!scoped && canViewMargins && grossProfit !== null && (
        <div className="space-y-4">
          {capCogs.isPartial && (
            <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-500 mt-0.5 flex-shrink-0" />
              <div className="flex-1 min-w-0 space-y-1">
                <p className="text-sm font-bold text-amber-700 dark:text-amber-400">Gross Profit After Caps May Be Understated</p>
                <p className="text-xs text-muted-foreground">
                  {capCogs.uncostedBottles.toLocaleString()} bottle{capCogs.uncostedBottles === 1 ? '' : 's'} delivered this
                  period had no recorded cap cost on file
                  {capCogs.coverage !== null ? ` (${capCogs.coverage}% cap cost coverage)` : ''}. Add a Cap Cost History
                  entry for the affected product(s) to include them here.
                </p>
              </div>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard
              label="Cap COGS"
              value={fmt(capCogs.total)}
              icon={PackageSearch}
              positive={false}
              sublabel={capCogs.coverage !== null ? `${capCogs.coverage}% of bottles cap-costed` : 'no cap cost recorded yet'}
            />
            <StatCard
              label="Gross Profit After Caps"
              value={grossProfitAfterCaps === null ? '—' : fmt(grossProfitAfterCaps)}
              icon={DollarSign}
              positive={(grossProfitAfterCaps ?? 0) >= 0}
            />
            <StatCard
              label="Gross Profit After Caps Margin"
              value={grossProfitAfterCapsMargin === null ? '—' : `${grossProfitAfterCapsMargin}%`}
              icon={Percent}
              positive={(grossProfitAfterCapsMargin ?? 0) >= 0}
            />
          </div>
        </div>
      )}

      {/* Plant Balance (owner-requested 2026-09-15 follow-up) — ALL-TIME, not
          scoped by this page's date range (same reasoning as `officeCash`
          below: this is a running liability, not a period figure). Gated by
          the same `analytics:view_margins` permission as COGS/Gross Profit
          above, since it's the same class of margin/cost-sensitive data. */}
      {!scoped && canViewMargins && (
        <div className="grid gap-4 sm:grid-cols-3">
          <StatCard
            label="Plant Cost Incurred (All-Time)"
            value={fmt(plantBalance.totalCogs)}
            icon={PackageSearch}
            positive={false}
            sublabel="every delivered bottle, all-time"
          />
          <StatCard
            label="Paid to Plant (All-Time)"
            value={fmt(plantBalance.totalPaid)}
            icon={Landmark}
            sublabel="sum of Bottle Purchased expenses"
          />
          <StatCard
            label={plantBalance.outstanding < 0 ? 'Plant Credit / Advance' : 'Outstanding to Plant'}
            value={fmt(Math.abs(plantBalance.outstanding))}
            icon={Wallet}
            positive={plantBalance.outstanding <= 0}
            sublabel={plantBalance.outstanding < 0 ? 'paid ahead of cost incurred' : 'not yet paid to the plant'}
          />
        </div>
      )}

      {/* Cap Balance (owner request 2026-09-22) — same shape as Plant Balance
          above, reconciled against CAPS_PURCHASED expenses instead. */}
      {!scoped && canViewMargins && (
        <div className="grid gap-4 sm:grid-cols-3">
          <StatCard
            label="Cap Cost Incurred (All-Time)"
            value={fmt(capBalance.totalCogs)}
            icon={PackageSearch}
            positive={false}
            sublabel="every delivered bottle, all-time"
          />
          <StatCard
            label="Paid for Caps (All-Time)"
            value={fmt(capBalance.totalPaid)}
            icon={Landmark}
            sublabel="sum of Caps Purchased expenses"
          />
          <StatCard
            label={capBalance.outstanding < 0 ? 'Cap Supplier Credit / Advance' : 'Outstanding to Cap Supplier'}
            value={fmt(Math.abs(capBalance.outstanding))}
            icon={Wallet}
            positive={capBalance.outstanding <= 0}
            sublabel={capBalance.outstanding < 0 ? 'paid ahead of cost incurred' : 'not yet paid for caps'}
          />
        </div>
      )}

      {/* Net Profit — Gross Profit above is pre-payroll (Total Expenses never
          included staff salaries); this row is the truer bottom line. */}
      {!scoped && <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Payroll Cost" value={fmt(payrollCost)} icon={Users} positive={false} sublabel="approved + settled" />
        <StatCard label="Net Profit (after payroll)" value={fmt(netProfit)} icon={DollarSign} positive={netProfit >= 0} />
        <StatCard label="Net Profit Margin" value={`${netProfitMargin}%`} icon={Percent} positive={netProfitMargin >= 0} />
      </div>}

      {/* Revenue vs Expenses area chart */}
      <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
        <CardHeader>
          <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">{scoped ? 'Revenue' : 'Revenue vs Expenses'}</CardTitle>
        </CardHeader>
        <CardContent>
          {profitByDay.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-12">No data for selected period</p>
          ) : (
            <ResponsiveContainer width="100%" height={300}>
              <AreaChart data={profitByDay}>
                <defs>
                  <linearGradient id="gradRevenue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="gradExpenses" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#ef4444" stopOpacity={0.3} />
                    <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                <XAxis dataKey="date" stroke="#888" fontSize={11} tickLine={false} axisLine={false} />
                <YAxis stroke="#888" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `₨${(v / 1000).toFixed(0)}k`} />
                <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => fmt(v)} />
                <Legend />
                <Area type="monotone" dataKey="Revenue" stroke="#3b82f6" fill="url(#gradRevenue)" strokeWidth={2} dot={false} />
                {!scoped && <Area type="monotone" dataKey="Expenses" stroke="#ef4444" fill="url(#gradExpenses)" strokeWidth={2} dot={false} />}
              </AreaChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>

      {!scoped && <div className="grid gap-4 md:grid-cols-2">
        {/* Expenses by category */}
        <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
          <CardHeader>
            <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">Expenses by Category</CardTitle>
          </CardHeader>
          <CardContent>
            {expensesByCategory.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-12">No expense data</p>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <PieChart>
                  <Pie data={expensesByCategory} dataKey="amount" nameKey="category" cx="50%" cy="50%" innerRadius={70} outerRadius={110} paddingAngle={3}>
                    {expensesByCategory.map((_: any, i: number) => (
                      <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => fmt(v)} />
                  <Legend formatter={(v) => v.toLowerCase()} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        {/* Revenue by route */}
        <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
          <CardHeader>
            <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">Revenue by Route</CardTitle>
          </CardHeader>
          <CardContent>
            {revenueByRoute.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-12">No route data</p>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={revenueByRoute} layout="vertical" margin={{ left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} horizontal={false} />
                  <XAxis type="number" stroke="#888" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `₨${(v / 1000).toFixed(0)}k`} />
                  <YAxis type="category" dataKey="routeName" stroke="#888" fontSize={11} tickLine={false} axisLine={false} width={80} />
                  <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => fmt(v)} />
                  <Bar dataKey="revenue" fill="#3b82f6" radius={[0, 4, 4, 0]} barSize={18} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>}

      {/* Revenue by product — only worth a chart when there's more than one */}
      {revenueByProduct.length > 1 && (
        <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
          <CardHeader>
            <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">Revenue by Product</CardTitle>
          </CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={Math.max(180, revenueByProduct.length * 44)}>
              <BarChart data={revenueByProduct} layout="vertical" margin={{ left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridColor} horizontal={false} />
                <XAxis type="number" stroke="#888" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `₨${(v / 1000).toFixed(0)}k`} />
                <YAxis type="category" dataKey="productName" stroke="#888" fontSize={11} tickLine={false} axisLine={false} width={100} />
                <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => fmt(v)} />
                <Bar dataKey="revenue" fill="#8b5cf6" radius={[0, 4, 4, 0]} barSize={18} name="revenue" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}

      {/* Revenue by product — cost/margin columns (docs/features/product-cost-history-and-cogs.md
          §6/§7.6). Same `revenueByProduct` data source as the chart above; new table,
          gated entirely behind `view_margins` since it's new UI surfacing cost data —
          a viewer without the permission sees the chart above exactly as before, and
          this table simply doesn't render (no gap, no placeholder). */}
      {canViewMargins && revenueByProduct.length > 0 && (
        <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
          <CardHeader>
            <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">Revenue &amp; Margin by Product</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground uppercase tracking-widest border-b border-border/50">
                    <th className="pb-3 pr-4">Product</th>
                    <th className="pb-3 pr-4 text-right">Bottles</th>
                    <th className="pb-3 pr-4 text-right">Revenue</th>
                    <th className="pb-3 pr-4 text-right">Cost</th>
                    <th className="pb-3 pr-4 text-right">{scoped ? 'Margin (before caps)' : 'Margin'}</th>
                    <th className="pb-3 text-right">Margin %</th>
                  </tr>
                </thead>
                <tbody>
                  {revenueByProduct.map((p: any) => (
                    <tr key={p.productId} className="border-b border-border/30 hover:bg-accent/20 transition-colors">
                      <td className="py-3 pr-4 font-semibold">{p.productName}</td>
                      <td className="py-3 pr-4 text-right font-mono text-muted-foreground">{(p.bottles ?? 0).toLocaleString()}</td>
                      <td className="py-3 pr-4 text-right font-mono">{fmt(p.revenue ?? 0)}</td>
                      <td className="py-3 pr-4 text-right font-mono text-destructive">{fmt(p.cost ?? 0)}</td>
                      <td className={cn('py-3 pr-4 text-right font-mono', (p.margin ?? 0) >= 0 ? 'text-emerald-500' : 'text-destructive')}>
                        {fmt(p.margin ?? 0)}
                      </td>
                      <td className="py-3 text-right font-mono">
                        {p.marginPercent === null || p.marginPercent === undefined ? '—' : `${p.marginPercent}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Payment type split */}
      <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
        <CardHeader>
          <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">Revenue by Payment Type</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-center gap-12">
            <div className="text-center">
              <p className="text-3xl font-bold text-blue-500">{fmt(CASH)}</p>
              <p className="text-xs text-muted-foreground mt-1 uppercase tracking-widest font-bold">Cash</p>
            </div>
            <div className="h-16 w-px bg-border" />
            <div className="text-center">
              <p className="text-3xl font-bold text-emerald-500">{fmt(MONTHLY)}</p>
              <p className="text-xs text-muted-foreground mt-1 uppercase tracking-widest font-bold">Monthly</p>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Cash Ledger snapshot — office/van cash on hand right now, plus walk-in's contribution */}
      {!scoped && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label={cashLabel} value={fmt(officeCash.available)} icon={Landmark} sublabel={cashSublabel} />
        <StatCard label="Cash Ledger Expense" value={fmt(officeCash.periodExpense)} icon={Wallet} positive={false} sublabel="this period" />
        <StatCard label="Pending Handovers" value={String(officeCash.pendingHandoverCount)} icon={Clock} sublabel="awaiting office approval" />
        {!isVanScoped && (
          <StatCard label="Walk-in Cash Collected" value={fmt(walkInCash.collected)} icon={Store} sublabel={`${walkInCash.sheetCount} walk-in day(s)`} />
        )}
      </div>}

      {/* Customer Deposits — a refundable liability owed back to customers, kept
          apart from Outstanding Balance and Revenue. Held figures are live (not
          date-scoped); the movement cards follow the page's date range. */}
      {hasDeposits && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="Cash Deposits Held" value={fmt(deposits.heldCash)} icon={ShieldCheck} sublabel={`${deposits.cashHolders} customer(s) · owed back, as of now`} />
          <StatCard label="Bottle Deposits Held" value={String(deposits.heldBottles)} icon={PackageSearch} sublabel={`${deposits.bottleHolders} customer(s) · as of now`} />
          <StatCard label="Deposits Collected" value={fmt(deposits.period.collected)} icon={TrendingUp} sublabel="cash, this period" />
          <StatCard
            label="Deposits Settled"
            value={fmt(deposits.period.refunded + deposits.period.appliedToBalance + deposits.period.writtenOff)}
            icon={Wallet}
            sublabel={`${fmt(deposits.period.refunded)} refunded · ${fmt(deposits.period.appliedToBalance)} to balance · ${fmt(deposits.period.writtenOff)} forfeited`}
          />
        </div>
      )}

      {/* Discrepancy write-offs — cash/bottle/empty shortfalls resolved as a
          company loss (distinct from the Customers tab's Force-Deactivate
          write-offs — this is route/driver shrinkage, not a customer's debt). */}
      {!scoped && <div className="grid gap-4 sm:grid-cols-1">
        <StatCard label="Discrepancy Write-offs" value={fmt(discrepancyWriteOff.total)} icon={ShieldAlert} positive={discrepancyWriteOff.total <= 0} sublabel="cash/bottle shortfalls written off this period" />
      </div>}
      {discrepancyWriteOff.details.length > 0 && (
        <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
          <CardHeader>
            <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">Discrepancy Write-off Detail</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground uppercase tracking-widest border-b border-border/50">
                    <th className="pb-3 pr-4">Date</th>
                    <th className="pb-3 pr-4">Van</th>
                    <th className="pb-3 pr-4">Salesman</th>
                    <th className="pb-3 pr-4">Type</th>
                    <th className="pb-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {discrepancyWriteOff.details.map((row: any) => (
                    <tr key={row.id} className="border-b border-border/30 hover:bg-accent/20 transition-colors">
                      <td className="py-3 pr-4 text-xs text-muted-foreground">{new Date(row.date).toLocaleDateString()}</td>
                      <td className="py-3 pr-4 font-semibold">{row.vanPlateNumber}</td>
                      <td className="py-3 pr-4">{row.salesmanName}</td>
                      <td className="py-3 pr-4 text-xs text-muted-foreground capitalize">{row.type.toLowerCase()}</td>
                      <td className="py-3 text-right font-mono">{fmt(row.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Van-wise breakdown — skipped when one van is already selected, since
          it would just repeat the summary cards above as a single row. */}
      {!isVanScoped && (
        <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
          <CardHeader>
            <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">{scoped ? 'Van-wise Sale & Cash' : 'Van-wise Cash & Expense Breakdown'}</CardTitle>
          </CardHeader>
          <CardContent>
            {vanBreakdown.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-12">No van data for selected period</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground uppercase tracking-widest border-b border-border/50">
                      <th className="pb-3 pr-4">Van</th>
                      {scoped && <th className="pb-3 pr-4 text-right">Sale</th>}
                      <th className="pb-3 pr-4 text-right">{scoped ? 'Collected on delivery' : 'Collected'}</th>
                      {!scoped && (<>
                      <th className="pb-3 pr-4 text-right">Expected</th>
                      <th className="pb-3 pr-4 text-right">Pending</th>
                      <th className="pb-3 pr-4 text-right">Expenses</th>
                      <th className="pb-3 text-right">Crew Cash</th>
                      </>)}
                    </tr>
                  </thead>
                  <tbody>
                    {vanBreakdown.map((v: any) => (
                      <tr key={v.vanId} className="border-b border-border/30 hover:bg-accent/20 transition-colors">
                        <td className="py-3 pr-4 font-semibold">{v.plateNumber}</td>
                        {scoped && <td className="py-3 pr-4 text-right font-mono">{fmt(v.sale)}</td>}
                        <td className="py-3 pr-4 text-right font-mono text-emerald-500">{fmt(v.cashCollected)}</td>
                        {!scoped && (<>
                        <td className="py-3 pr-4 text-right font-mono text-muted-foreground">{fmt(v.cashExpected)}</td>
                        <td className={cn('py-3 pr-4 text-right font-mono', v.pending > 0 && 'text-amber-500')}>{fmt(v.pending)}</td>
                        <td className="py-3 pr-4 text-right font-mono text-destructive">{fmt(v.expenses)}</td>
                        <td className="py-3 text-right font-mono">{fmt(v.crewCash)}</td>
                        </>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {scoped && <HiddenCardsNote />}
    </div>
  );
}
