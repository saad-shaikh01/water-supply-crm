'use client';

import {
  Card, CardContent, CardHeader, CardTitle, Skeleton, Button,
} from '@water-supply-crm/ui';
import {
  ResponsiveContainer, AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, Tooltip, CartesianGrid, Legend,
} from 'recharts';
import { useTheme } from 'next-themes';
import {
  useFinancialAnalytics, useDeliveryAnalytics, useCustomerAnalytics, useStaffAnalytics,
} from '../hooks/use-analytics';
import type { GroupParams } from '../api/analytics.api';
import { HiddenCardsNote } from './group-scope-ui';
import { useCan } from '../../authz/hooks/use-can';
import {
  TrendingUp, TrendingDown, DollarSign, Percent, Package, CheckCircle2, Users, Wallet, ArrowRight,
  Landmark, Tag, PackageX, AlertOctagon, Info, ShieldCheck,
} from 'lucide-react';
import { cn } from '@water-supply-crm/ui';

function fmt(n: number) {
  return `₨${n.toLocaleString('en', { maximumFractionDigits: 0 })}`;
}

function StatCard({
  label, value, icon: Icon, positive, tooltip,
}: { label: string; value: string; icon: any; positive?: boolean; tooltip?: string }) {
  return (
    <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
      <CardContent className="pt-6">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-primary/10 shrink-0">
            <Icon className="h-5 w-5 text-primary" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground uppercase tracking-widest font-bold flex items-center gap-1">
              {label}
              {tooltip && (
                <span title={tooltip} className="inline-flex shrink-0">
                  <Info className="h-3 w-3 text-muted-foreground/60" />
                </span>
              )}
            </p>
            <p className={cn('text-lg sm:text-xl font-bold mt-0.5 break-words', positive === false && 'text-destructive')}>{value}</p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function KpiGroupTitle({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-black uppercase tracking-widest text-muted-foreground pt-1">{children}</p>;
}

function SectionCard({ title, onViewAll, children }: { title: string; onViewAll?: () => void; children: React.ReactNode }) {
  return (
    <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">{title}</CardTitle>
        {onViewAll && (
          <Button variant="ghost" size="sm" onClick={onViewAll} className="text-xs font-semibold gap-1 h-7 px-2">
            View full <ArrowRight className="h-3 w-3" />
          </Button>
        )}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export function OverviewTab({
  from, to, vanId, group, onNavigate,
}: { from: string; to: string; vanId?: string; group?: GroupParams; onNavigate: (tab: string) => void }) {
  const { data: financial, isLoading: loadingFinancial } = useFinancialAnalytics(from, to, vanId, group);
  const { data: deliveries, isLoading: loadingDeliveries } = useDeliveryAnalytics(from, to, vanId, group);
  const { data: customers, isLoading: loadingCustomers } = useCustomerAnalytics(from, to, vanId, group);
  const canViewMargins = useCan('analytics:view_margins');
  const { data: staff, isLoading: loadingStaff } = useStaffAnalytics(from, to, vanId);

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

  const isLoading = loadingFinancial || loadingDeliveries || loadingCustomers || loadingStaff;

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 13 }).map((_, i) => <Skeleton key={i} className="h-24 rounded-[2rem]" />)}
        </div>
        <Skeleton className="h-[300px] w-full rounded-2xl" />
        <div className="grid gap-4 md:grid-cols-2">
          <Skeleton className="h-[300px] rounded-2xl" />
          <Skeleton className="h-[300px] rounded-2xl" />
        </div>
      </div>
    );
  }

  const f = financial as any;
  const d = deliveries as any;
  const c = customers as any;
  const s = staff as any;
  // Group view: company-wide figures come back null and their cards are hidden, never shown as 0.
  const scoped = !!f?.scoped;
  const directProfit: number | null = f?.grossProfitAfterCaps ?? null;
  const costCoverage: number | null = f?.cogs?.coverage ?? null;

  const revenue = f?.revenue?.total ?? 0;
  const expenses = f?.expenses?.total ?? 0;
  const profit = f?.profit?.total ?? 0;
  const collectionRate = f?.collectionRate ?? 0;
  const cashByVan = f?.cashByVan ?? [];

  const totalDeliveries = d?.summary?.total ?? 0;
  const completionRate = d?.summary?.completionRate ?? 0;

  const totalCustomers = c?.summary?.total ?? 0;
  const outstandingBalance = f?.outstandingBalance ?? 0;
  const topCustomers = (c?.topByRevenue ?? []).slice(0, 5);

  const profitMargin = f?.profitMargin ?? 0;
  const officeCashAvailable = f?.officeCash?.available ?? 0;
  const depositsHeldCash = f?.deposits?.heldCash ?? 0;
  const depositsHeldBottles = f?.deposits?.heldBottles ?? 0;
  const bottlesOutstanding = d?.bottleStats?.outstandingWithCustomers ?? 0;
  const bottlesDelivered = d?.bottleStats?.delivered ?? 0;
  // Weighted average selling price per bottle — same formula as the home
  // dashboard's Monthly Summary widget (dashboard.service.ts averageRate):
  // Revenue ÷ Bottles Delivered, not revenue divided by a customer count.
  const avgRatePerBottle = bottlesDelivered > 0 ? Math.round(revenue / bottlesDelivered) : 0;
  const companyLoss = c?.companyLosses?.balanceWriteOffTotal ?? 0;

  const { CASH: cashCustomerCount = 0, MONTHLY: monthlyCustomerCount = 0 } = c?.paymentTypeBreakdown ?? {};
  const cashByPaymentType = f?.cashByPaymentType ?? {
    CASH: { expected: 0, collected: 0 },
    MONTHLY: { expected: 0, collected: 0 },
  };
  const collectionsByType = [
    { label: 'Cash', Expected: cashByPaymentType.CASH.expected, Collected: cashByPaymentType.CASH.collected },
    { label: 'Monthly', Expected: cashByPaymentType.MONTHLY.expected, Collected: cashByPaymentType.MONTHLY.collected },
  ];

  const staffLeaderboard = (s?.staff ?? []).slice(0, 5);

  const profitByDay = ((scoped ? f?.revenue?.byDay?.map((r: any) => ({ date: r.date, revenue: r.amount })) : f?.profit?.byDay) ?? []).map((p: any) => ({
    date: p.date.slice(5),
    Revenue: p.revenue,
    Expenses: p.expenses,
    Profit: p.profit,
  }));

  const deliveryStatus = [
    { label: 'Completed', value: d?.summary?.completed ?? 0 },
    { label: 'Missed', value: d?.summary?.missed ?? 0 },
    { label: 'Pending', value: d?.summary?.pending ?? 0 },
  ];

  return (
    <div className="space-y-4">
      {/* KPI strip — grouped so it scans as Financial / Operations / Customers
          instead of one flat wall of 13 cards. */}
      <KpiGroupTitle>Financial</KpiGroupTitle>
      {scoped && canViewMargins && costCoverage !== null && costCoverage > 0 && costCoverage < 100 && (
        <p className="text-xs text-amber-600 dark:text-amber-400">Only {costCoverage}% of bottles have a known cost, so direct profit may be overstated.</p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Revenue" value={fmt(revenue)} icon={TrendingUp} />
        {scoped && canViewMargins && (
          <StatCard
            label="Direct Profit"
            value={directProfit === null ? '—' : fmt(directProfit)}
            icon={DollarSign}
            positive={(directProfit ?? 0) >= 0}
            tooltip={directProfit === null ? 'Add product cost history to see direct profit.' : 'Revenue minus bottle cost and cap cost. Company-wide expenses are not deducted.'}
          />
        )}
        {!scoped && (<>
        <StatCard label="Total Expenses" value={fmt(expenses)} icon={TrendingDown} positive={false} />
        <StatCard label="Gross Profit" value={fmt(profit)} icon={DollarSign} positive={profit >= 0} tooltip="Revenue minus operational expenses, before staff payroll — see the Financial tab for Net Profit (after payroll)." />
        <StatCard label="Profit Margin" value={`${profitMargin}%`} icon={Percent} positive={profitMargin >= 0} tooltip="Gross Profit ÷ Revenue, before payroll." />
        <StatCard label="Collection Rate" value={`${collectionRate}%`} icon={Percent} />
        </>)}
        <StatCard label="Outstanding Balance" value={fmt(outstandingBalance)} icon={Wallet} positive={outstandingBalance <= 0} />
        {!scoped && <StatCard label="Office Cash Available" value={fmt(officeCashAvailable)} icon={Landmark} tooltip="Live cash currently in office custody (Van Cash Ledger) — not scoped to the selected date range." />}
        {(depositsHeldCash > 0 || depositsHeldBottles > 0) && (
          <StatCard label="Deposits Held" value={fmt(depositsHeldCash)} icon={ShieldCheck} tooltip={`Refundable security deposits the company holds (${depositsHeldBottles} bottle(s) held too). A liability owed back to customers — not part of Outstanding Balance or Revenue. Live, not date-scoped.`} />
        )}
        <StatCard label="Avg Rate / Bottle Sold" value={fmt(avgRatePerBottle)} icon={Tag} tooltip="Weighted average selling price: Revenue ÷ Bottles Delivered." />
      </div>

      <KpiGroupTitle>Operations</KpiGroupTitle>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Deliveries" value={String(totalDeliveries)} icon={Package} />
        <StatCard label="Completion Rate" value={`${completionRate}%`} icon={CheckCircle2} />
        <StatCard label="Bottles Pending Recovery" value={String(bottlesOutstanding)} icon={PackageX} tooltip="Live balance — empty bottles currently with customers, awaiting pickup." />
      </div>

      <KpiGroupTitle>Customers</KpiGroupTitle>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total Customers" value={String(totalCustomers)} icon={Users} />
        <StatCard label="Company Loss (Write-offs)" value={fmt(companyLoss)} icon={AlertOctagon} positive={companyLoss <= 0} tooltip="Balance written off when a customer was Force Deactivated still owing money — see the Customers tab for detail." />
      </div>

      {/* Revenue vs Expenses trend */}
      <SectionCard title={scoped ? 'Revenue' : 'Revenue vs Expenses'} onViewAll={() => onNavigate('financial')}>
        {profitByDay.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-12">No data for selected period</p>
        ) : (
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart data={profitByDay}>
              <defs>
                <linearGradient id="ovGradRevenue" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="ovGradExpenses" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#ef4444" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
              <XAxis dataKey="date" stroke="#888" fontSize={11} tickLine={false} axisLine={false} />
              <YAxis stroke="#888" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `₨${(v / 1000).toFixed(0)}k`} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => fmt(v)} />
              <Legend />
              <Area type="monotone" dataKey="Revenue" stroke="#3b82f6" fill="url(#ovGradRevenue)" strokeWidth={2} dot={false} />
              {!scoped && <Area type="monotone" dataKey="Expenses" stroke="#ef4444" fill="url(#ovGradExpenses)" strokeWidth={2} dot={false} />}
            </AreaChart>
          </ResponsiveContainer>
        )}
      </SectionCard>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Cash collected by van */}
        {!scoped && <SectionCard title="Cash Collected by Van" onViewAll={() => onNavigate('financial')}>
          {cashByVan.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-12">No van data for selected period</p>
          ) : (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={cashByVan} layout="vertical" margin={{ left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridColor} horizontal={false} />
                <XAxis type="number" stroke="#888" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `₨${(v / 1000).toFixed(0)}k`} />
                <YAxis type="category" dataKey="plateNumber" stroke="#888" fontSize={11} tickLine={false} axisLine={false} width={70} />
                <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => fmt(v)} />
                <Legend />
                <Bar dataKey="cashExpected" fill="#94a3b8" radius={[0, 4, 4, 0]} barSize={10} name="Expected" />
                <Bar dataKey="cashCollected" fill="#10b981" radius={[0, 4, 4, 0]} barSize={10} name="Collected" />
              </BarChart>
            </ResponsiveContainer>
          )}
        </SectionCard>}

        {/* Delivery status breakdown */}
        <SectionCard title="Delivery Status" onViewAll={() => onNavigate('deliveries')}>
          {totalDeliveries === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-12">No delivery data for selected period</p>
          ) : (
            <ResponsiveContainer width="100%" height={260}>
              <BarChart data={deliveryStatus} layout="vertical" margin={{ left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={gridColor} horizontal={false} />
                <XAxis type="number" stroke="#888" fontSize={11} tickLine={false} axisLine={false} />
                <YAxis type="category" dataKey="label" stroke="#888" fontSize={11} tickLine={false} axisLine={false} width={70} />
                <Tooltip contentStyle={tooltipStyle} />
                <Bar dataKey="value" fill="#3b82f6" radius={[0, 4, 4, 0]} barSize={18} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </SectionCard>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Customer payment mix */}
        <SectionCard title="Active Customer Payment Mix" onViewAll={() => onNavigate('customers')}>
          <div className="flex items-center justify-center gap-12 py-6">
            <div className="text-center">
              <p className="text-3xl font-bold text-blue-500">{cashCustomerCount}</p>
              <p className="text-xs text-muted-foreground mt-1 uppercase tracking-widest font-bold">Cash Customers</p>
            </div>
            <div className="h-16 w-px bg-border" />
            <div className="text-center">
              <p className="text-3xl font-bold text-emerald-500">{monthlyCustomerCount}</p>
              <p className="text-xs text-muted-foreground mt-1 uppercase tracking-widest font-bold">Monthly Customers</p>
            </div>
          </div>
        </SectionCard>

        {/* Cash collected vs expected by payment type */}
        <SectionCard title="Collections by Payment Type" onViewAll={() => onNavigate('financial')}>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={collectionsByType} layout="vertical" margin={{ left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} horizontal={false} />
              <XAxis type="number" stroke="#888" fontSize={11} tickLine={false} axisLine={false} tickFormatter={(v) => `₨${(v / 1000).toFixed(0)}k`} />
              <YAxis type="category" dataKey="label" stroke="#888" fontSize={11} tickLine={false} axisLine={false} width={70} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v: any) => fmt(v)} />
              <Legend />
              <Bar dataKey="Expected" fill="#94a3b8" radius={[0, 4, 4, 0]} barSize={16} />
              <Bar dataKey="Collected" fill="#10b981" radius={[0, 4, 4, 0]} barSize={16} />
            </BarChart>
          </ResponsiveContainer>
        </SectionCard>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Top customers */}
        <SectionCard title="Top 5 Customers by Revenue" onViewAll={() => onNavigate('customers')}>
          {topCustomers.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-12">No customer data for selected period</p>
          ) : (
            <table className="w-full text-sm">
              <tbody>
                {topCustomers.map((tc: any, i: number) => (
                  <tr key={tc.id ?? i} className="border-b border-border/30 last:border-0">
                    <td className="py-2 pr-3 font-bold text-muted-foreground">{i + 1}</td>
                    <td className="py-2 pr-3 font-semibold">{tc.name}</td>
                    <td className="py-2 pr-3 text-xs text-muted-foreground">{tc.customerCode}</td>
                    <td className="py-2 text-right font-mono">{fmt(tc.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SectionCard>

        {/* Staff leaderboard */}
        {!scoped && <SectionCard title="Staff Leaderboard (Top 5)" onViewAll={() => onNavigate('staff')}>
          {staffLeaderboard.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-12">No staff data for selected period</p>
          ) : (
            <table className="w-full text-sm">
              <tbody>
                {staffLeaderboard.map((st: any, i: number) => (
                  <tr key={i} className="border-b border-border/30 last:border-0">
                    <td className="py-2 pr-3 font-bold text-muted-foreground">{i + 1}</td>
                    <td className="py-2 pr-3 font-semibold">{st.name}</td>
                    <td className="py-2 pr-3 text-right font-mono">{st.deliveries} del</td>
                    <td className="py-2 text-right font-mono">{fmt(st.cashCollected)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </SectionCard>}
      </div>

      {scoped && <HiddenCardsNote />}
    </div>
  );
}
