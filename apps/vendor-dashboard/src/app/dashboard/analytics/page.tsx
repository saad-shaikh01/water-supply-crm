'use client';

import { Suspense, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useQueryState, parseAsString } from 'nuqs';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@water-supply-crm/ui';
import { PageHeader } from '../../../components/shared/page-header';
import { DateRangePicker } from '../../../components/shared/date-range-picker';
import { VanFilter } from '../../../components/shared/filters/van-filter';
import { useAllVans } from '../../../features/vans/hooks/use-vans';
import { useFinancialAnalytics, useDeliveryAnalytics, useCustomerAnalytics, useStaffAnalytics } from '../../../features/analytics/hooks/use-analytics';
import { GroupScopeBanner, useGroupSelection } from '../../../features/analytics/components/group-scope-ui';
import { GroupFilters } from '../../../features/customer-groups/components/group-filters';

const OverviewTab = dynamic(
  () => import('../../../features/analytics/components/overview-tab').then((m) => m.OverviewTab),
  { loading: () => <div className="animate-pulse h-96 bg-muted rounded" /> }
);
const FinancialTab = dynamic(
  () => import('../../../features/analytics/components/financial-tab').then((m) => m.FinancialTab),
  { loading: () => <div className="animate-pulse h-96 bg-muted rounded" /> }
);
const DeliveriesTab = dynamic(
  () => import('../../../features/analytics/components/deliveries-tab').then((m) => m.DeliveriesTab),
  { loading: () => <div className="animate-pulse h-96 bg-muted rounded" /> }
);
const CustomersTab = dynamic(
  () => import('../../../features/analytics/components/customers-tab').then((m) => m.CustomersTab),
  { loading: () => <div className="animate-pulse h-96 bg-muted rounded" /> }
);
const StaffTab = dynamic(
  () => import('../../../features/analytics/components/staff-tab').then((m) => m.StaffTab),
  { loading: () => <div className="animate-pulse h-96 bg-muted rounded" /> }
);
const OperationsTab = dynamic(
  () => import('../../../features/analytics/components/operations-tab').then((m) => m.OperationsTab),
  { loading: () => <div className="animate-pulse h-96 bg-muted rounded" /> }
);
const ProfitLossWithGroups = dynamic(
  () => import('../../../features/analytics/components/group-profit-loss').then((m) => m.ProfitLossWithGroups),
  { loading: () => <div className="animate-pulse h-96 bg-muted rounded" /> }
);
const ExportSection = dynamic(
  () => import('../../../features/analytics/components/export-section').then((m) => m.ExportSection),
  { loading: () => <div className="animate-pulse h-10 bg-muted rounded" /> }
);

function thisMonthRange() {
  const d = new Date();
  const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  const to = d.toISOString().slice(0, 10);
  return { from, to };
}

function AnalyticsContent() {
  const [from, setFrom] = useQueryState('from', parseAsString.withDefault(''));
  const [to, setTo] = useQueryState('to', parseAsString.withDefault(''));
  const [vanId] = useQueryState('vanId', parseAsString.withDefault(''));
  const [activeTab, setActiveTab] = useState('overview');

  // Default to "This Month" on a fresh page load (no from/to in the URL yet).
  // Runs once on mount only — explicitly clearing the range afterwards (the
  // date picker's "Clear" button, for an "All Dates" view) is a deliberate
  // in-session choice and must not be silently reverted.
  useEffect(() => {
    if (!from && !to) {
      const range = thisMonthRange();
      setFrom(range.from);
      setTo(range.to);
    }
    // Intentionally mount-only — see comment above.
  }, []);

  const selection = useGroupSelection();
  const group = selection.params;

  const { data: financialData } = useFinancialAnalytics(from, to, vanId, group);
  const { data: deliveriesData } = useDeliveryAnalytics(from, to, vanId, group);
  const { data: customersData } = useCustomerAnalytics(from, to, vanId, group);
  const { data: staffData } = useStaffAnalytics(from, to, vanId, group);

  // Confirms which van is being viewed right in the page header — the
  // dropdown alone is easy to miss once you're scrolled down a tab.
  const { data: vansData } = useAllVans();
  const selectedVanPlate = vanId ? (vansData?.data ?? []).find((v: any) => v.id === vanId)?.plateNumber : undefined;
  const scopeNames = [
    selectedVanPlate && `Van ${selectedVanPlate}`,
    selection.label && `group ${selection.label}`,
  ].filter(Boolean);
  const headerDescription = scopeNames.length
    ? `Showing data for ${scopeNames.join(', ')} only`
    : 'In-depth insights into revenue, deliveries, customers and staff';

  return (
    <div className="space-y-6 min-w-0">
      <PageHeader title="Analytics" description={headerDescription} />

      {/* Profit & Loss is company-wide and month-based (own month picker), so the
          van / date-range filters and export do not apply to it. */}
      {activeTab !== 'profit-loss' && (
        <>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-3 bg-card/30 p-3 sm:p-4 rounded-2xl border border-border">
            <div className="flex-1 min-w-0">
              <VanFilter />
            </div>
            {selection.available && (
              <GroupFilters allowNoSubGroup options={selection.groups} itemClassName="flex-1 min-w-0" />
            )}
            <div className="flex-1 min-w-0">
              <DateRangePicker className="w-full sm:w-auto sm:min-w-64" />
            </div>
          </div>

          <ExportSection
            activeTab={activeTab}
            financialData={financialData}
            deliveriesData={deliveriesData}
            customersData={customersData}
            staffData={staffData}
            from={from}
            to={to}
            groupLabel={selection.label}
          />
        </>
      )}

      {selection.label && (
        <GroupScopeBanner
          label={selection.label}
          profitLoss={activeTab === 'profit-loss'}
          empty={activeTab !== 'profit-loss' && (deliveriesData as any)?.scoped && (deliveriesData as any).summary?.total === 0}
          onClear={selection.clear}
        />
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab} className="min-w-0 [&_.grid]:min-w-0 [&_.grid>*]:min-w-0">
        <div className="overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <TabsList className="bg-card/40 backdrop-blur-xl border border-white/10 rounded-2xl p-1 h-auto w-max justify-start">
          <TabsTrigger value="overview" className="rounded-xl data-[state=active]:bg-primary data-[state=active]:text-primary-foreground font-semibold">
            Overview
          </TabsTrigger>
          <TabsTrigger value="financial" className="rounded-xl data-[state=active]:bg-primary data-[state=active]:text-primary-foreground font-semibold">
            Financial
          </TabsTrigger>
          <TabsTrigger value="deliveries" className="rounded-xl data-[state=active]:bg-primary data-[state=active]:text-primary-foreground font-semibold">
            Deliveries
          </TabsTrigger>
          <TabsTrigger value="customers" className="rounded-xl data-[state=active]:bg-primary data-[state=active]:text-primary-foreground font-semibold">
            Customers
          </TabsTrigger>
          <TabsTrigger value="staff" className="rounded-xl data-[state=active]:bg-primary data-[state=active]:text-primary-foreground font-semibold">
            Staff
          </TabsTrigger>
          <TabsTrigger value="operations" className="rounded-xl data-[state=active]:bg-primary data-[state=active]:text-primary-foreground font-semibold">
            Operations
          </TabsTrigger>
          <TabsTrigger value="profit-loss" className="rounded-xl data-[state=active]:bg-primary data-[state=active]:text-primary-foreground font-semibold">
            Profit &amp; Loss
          </TabsTrigger>
        </TabsList>
        </div>

        <TabsContent value="overview" className="mt-4">
          <OverviewTab from={from} to={to} vanId={vanId} group={group} onNavigate={setActiveTab} />
        </TabsContent>
        <TabsContent value="financial" className="mt-4">
          <FinancialTab from={from} to={to} vanId={vanId} group={group} />
        </TabsContent>
        <TabsContent value="deliveries" className="mt-4">
          <DeliveriesTab from={from} to={to} vanId={vanId} group={group} />
        </TabsContent>
        <TabsContent value="customers" className="mt-4">
          <CustomersTab from={from} to={to} vanId={vanId} group={group} />
        </TabsContent>
        <TabsContent value="staff" className="mt-4">
          <StaffTab from={from} to={to} vanId={vanId} group={group} />
        </TabsContent>
        <TabsContent value="operations" className="mt-4">
          <OperationsTab from={from} to={to} vanId={vanId} group={group} />
        </TabsContent>
        <TabsContent value="profit-loss" className="mt-4">
          <ProfitLossWithGroups selection={selection} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default function AnalyticsPage() {
  return (
    <Suspense>
      <AnalyticsContent />
    </Suspense>
  );
}
