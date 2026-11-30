'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useQueryState, parseAsString, parseAsInteger } from 'nuqs';
import { Layers, MoreHorizontal, Pencil, Trash2, Eye, MapPin, Phone, PowerOff, Power, SlidersHorizontal, X, ChevronUp, ChevronDown, ChevronsUpDown, CalendarClock, MessageSquare, StickyNote, Flag } from 'lucide-react';
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuTrigger, Badge, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  Sheet, SheetContent, SheetHeader, SheetTitle, Label, Input,
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from '@water-supply-crm/ui';
import { DataTable } from '../../../components/shared/data-table';
import { ConfirmDialog } from '../../../components/shared/confirm-dialog';
import { SearchInput } from '../../../components/shared/filters/search-input';
import { RouteFilter } from '../../../components/shared/filters/route-filter';
import { VanFilter } from '../../../components/shared/filters/van-filter';
import { toast } from 'sonner';
import { useCustomers, useCustomerStats, useDeleteCustomer, useDeactivateCustomer, useReactivateCustomer, useBulkDeactivateCustomers, isDeactivateBlockedError } from '../hooks/use-customers';
import { productsApi } from '../../products/api/products.api';
import { CustomerForm } from './customer-form';
import { BulkScheduleUpdateDialog } from './bulk-schedule-update-dialog';
// Same Communication Center feature as the Daily Sheet detail / Delivery
// Issues pages — a customer-list entry point that resolves its own anchor
// delivery item server-side (see CustomerConversationThread).
import { CustomerConversationThread } from '../../communication/components/customer-conversation-thread';
import { CustomerFlagIcons, flagRingStyle, flagRowStripeStyle } from './customer-flag-badge';
import { CustomerFlagsDialog } from './customer-flags-dialog';
import { ManageCustomerFlagCategoriesDialog } from './manage-customer-flag-categories-dialog';
import { cn } from '@water-supply-crm/ui';
import { useCan } from '../../authz/hooks/use-can';
import { useGroupingEnabled, useCustomerGroups } from '../../customer-groups/hooks/use-customer-groups';
import { GroupFilters } from '../../customer-groups/components/group-filters';
import { BulkAssignGroupDialog } from '../../customer-groups/components/bulk-assign-group-dialog';
import { ManageCustomerGroupsDialog } from '../../customer-groups/components/manage-customer-groups-dialog';

interface CustomerListProps {
  onAdd?: () => void;
}

export function CustomerList({ onAdd: _ }: CustomerListProps) {
  const canUpdate = useCan('customers:update');
  const canDeactivate = useCan('customers:deactivate');
  const canForceDeactivate = useCan('customers:force_deactivate');
  const canForceDeactivateBottles = useCan('customers:force_deactivate_bottles');
  // Customer Deposits — Closure Settlement (owner-requested 2026-09-29): force
  // write-off of a remaining deposit is gated on the deposit resource's own
  // permission, same as force_deactivate/force_deactivate_bottles above.
  const canForceDeactivateDeposits = useCan('customer_deposits:write_off');
  const canRestore = useCan('customers:restore');
  const canDelete = useCan('customers:delete');
  const canViewChats = useCan('conversations:view');
  const canManageFlagCategories = useCan('customer_flags:manage_categories');
  const { enabled: groupingEnabled } = useGroupingEnabled();
  const { data: customerGroups } = useCustomerGroups(groupingEnabled, true);
  const canCreateCustomer = useCan('customers:create');
  const [manageGroupsOpen, setManageGroupsOpen] = useState(false);
  const [groupId, setGroupId] = useQueryState('groupId', parseAsString.withDefault(''));
  const [subGroupId, setSubGroupId] = useQueryState('subGroupId', parseAsString.withDefault(''));
  const {
    data, isLoading, page, setPage, limit, setLimit, isActive, setIsActive, hasPortalAccess, setHasPortalAccess,
    outstandingMonthly, setOutstandingMonthly, outstandingCash, setOutstandingCash, minPendingAmount, setMinPendingAmount,
    rateProductId, setRateProductId, rateAbove, setRateAbove, rateBelow, setRateBelow, rateAmount, setRateAmount,
    codeRef, setCodeRef, createdDateRef, setCreatedDateRef, rangeDir, setRangeDir,
    sort, setSort, sortDir, setSortDir, params: listParams,
  } = useCustomers();
  // Expandable column-totals row — remembered per browser; stats are only fetched while open.
  const [totalsOpen, setTotalsOpen] = useState(false);
  useEffect(() => {
    try { setTotalsOpen(window.localStorage.getItem('wsc:customers-totals-open') === '1'); } catch { /* ignore */ }
  }, []);
  const toggleTotals = () => {
    setTotalsOpen((prev) => {
      const next = !prev;
      try { window.localStorage.setItem('wsc:customers-totals-open', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };
  const { data: stats, isLoading: statsLoading } = useCustomerStats(listParams, totalsOpen);
  const { mutate: deleteCustomer, isPending: isDeleting } = useDeleteCustomer();
  const { mutate: deactivateCustomer, isPending: isDeactivating } = useDeactivateCustomer();
  const { mutate: reactivateCustomer, isPending: isReactivating } = useReactivateCustomer();
  const { mutate: bulkDeactivate, isPending: isBulkDeactivating } = useBulkDeactivateCustomers();
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deactivateId, setDeactivateId] = useState<string | null>(null);
  // Set only after a normal deactivate is rejected with DEACTIVATE_BLOCKED AND
  // the current user holds the force permission(s) for every blocker — drives
  // the write-off escalation dialog.
  const [forceTarget, setForceTarget] = useState<
    {
      id: string;
      name: string;
      balance: number;
      bottles: Array<{ product: string; balance: number }>;
      deposits: Array<{ type: 'CASH' | 'BOTTLE'; productName: string | null; balance: number }>;
    } | null
  >(null);
  const [reactivateId, setReactivateId] = useState<string | null>(null);
  const [chatCustomer, setChatCustomer] = useState<{ id: string; name: string } | null>(null);
  const [flagCustomer, setFlagCustomer] = useState<{ id: string; name: string } | null>(null);
  const [manageFlagCategoriesOpen, setManageFlagCategoriesOpen] = useState(false);
  const [editCustomer, setEditCustomer] = useState<Record<string, unknown> | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkScheduleOpen, setBulkScheduleOpen] = useState(false);
  const [bulkGroupOpen, setBulkGroupOpen] = useState(false);
  const [bulkDeactivateOpen, setBulkDeactivateOpen] = useState(false);
  // Set after a normal bulk deactivate leaves some customers skipped (outstanding
  // balance/bottles) AND the current user holds at least one force permission —
  // drives the bulk write-off escalation dialog.
  const [bulkForceTarget, setBulkForceTarget] = useState<
    { ids: string[]; skipped: Array<{ customerId: string; name: string; reason: string }> } | null
  >(null);
  const [paymentType, setPaymentType] = useQueryState('paymentType', parseAsString.withDefault(''));
  const [vanId, setVanId] = useQueryState('vanId', parseAsString.withDefault(''));
  const [dayOfWeek, setDayOfWeek] = useQueryState('dayOfWeek', parseAsInteger.withDefault(0));
  const [notDeliveredInDays, setNotDeliveredInDays] = useQueryState('notDeliveredInDays', parseAsInteger.withDefault(0));
  const [notDeliveredInput, setNotDeliveredInput] = useState<string>(notDeliveredInDays > 0 ? String(notDeliveredInDays) : '');
  const [notPaidInDays, setNotPaidInDays] = useQueryState('notPaidInDays', parseAsInteger.withDefault(0));
  const [notPaidInput, setNotPaidInput] = useState<string>(notPaidInDays > 0 ? String(notPaidInDays) : '');
  const [minPendingInput, setMinPendingInput] = useState<string>(
    !isNaN(minPendingAmount) && minPendingAmount > 0 ? String(minPendingAmount) : '',
  );
  const [rateAmountInput, setRateAmountInput] = useState<string>(
    !isNaN(rateAmount) && rateAmount > 0 ? String(rateAmount) : '',
  );

  // "Customers after/before a code or date" — draft state, committed by Apply
  const [posMode, setPosMode] = useState<'code' | 'date'>(createdDateRef ? 'date' : 'code');
  const [posInput, setPosInput] = useState<string>(createdDateRef || codeRef);
  const [posDir, setPosDir] = useState<'after' | 'before' | ''>(
    rangeDir === 'after' || rangeDir === 'before' ? rangeDir : '',
  );

  const applyPosition = () => {
    const value = posInput.trim();
    resetPage();
    if (!value || !posDir) {
      setCodeRef(null);
      setCreatedDateRef(null);
      setRangeDir(null);
      return;
    }
    setRangeDir(posDir);
    if (posMode === 'code') {
      setCodeRef(value);
      setCreatedDateRef(null);
    } else {
      setCreatedDateRef(value);
      setCodeRef(null);
    }
  };

  const clearPosition = () => {
    setCodeRef(null);
    setCreatedDateRef(null);
    setRangeDir(null);
    setPosInput('');
    setPosDir('');
  };

  const { data: productsData } = useQuery({
    queryKey: ['products', 'all-active'],
    queryFn: () => productsApi.getAll({ limit: 100, isActive: true }).then((r) => r.data),
  });
  const products = ((productsData as { data?: unknown[] } | undefined)?.data ?? []) as Array<{ id: string; name: string }>;

  // Most vendors run a single bottle product — auto-select it so the rate
  // filter works without an extra dropdown; multi-product vendors still pick
  // explicitly via the Select shown below.
  useEffect(() => {
    if (products.length === 1 && !rateProductId) {
      setRateProductId(products[0].id);
    }
  }, [products, rateProductId, setRateProductId]);

  const DAY_NAMES: Record<number, string> = { 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday' };

  // Reset to page 1 whenever any filter changes
  const resetPage = () => setPage(1);

  const handleSort = (field: string) => {
    resetPage();
    if (sort !== field) {
      setSort(field);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSort(null);
      setSortDir(null);
    }
  };

  const rateProductName = products.find((p) => p.id === rateProductId)?.name;

  const activeFilters = [
    groupingEnabled && groupId ? { label: groupId === 'none' ? 'No group' : `Group: ${customerGroups?.find((g) => g.id === groupId)?.name ?? '…'}`, clear: () => { resetPage(); setGroupId(null); setSubGroupId(null); } } : null,
    groupingEnabled && groupId && groupId !== 'none' && subGroupId ? { label: `Sub-group: ${customerGroups?.find((g) => g.id === groupId)?.subGroups.find((s) => s.id === subGroupId)?.name ?? '…'}`, clear: () => { resetPage(); setSubGroupId(null); } } : null,
    paymentType ? { label: `Type: ${paymentType}`, clear: () => { resetPage(); setPaymentType(null); } } : null,
    isActive !== 'all' ? { label: isActive === 'true' ? 'Active' : 'Inactive', clear: () => { resetPage(); setIsActive('all'); } } : null,
    hasPortalAccess !== 'all' ? { label: hasPortalAccess === 'true' ? 'Portal: Activated' : 'Portal: Not Activated', clear: () => { resetPage(); setHasPortalAccess('all'); } } : null,
    dayOfWeek ? { label: `Day: ${DAY_NAMES[dayOfWeek] ?? dayOfWeek}`, clear: () => { resetPage(); setDayOfWeek(null); } } : null,
    vanId ? { label: 'Van filter', clear: () => { resetPage(); setVanId(null); } } : null,
    notDeliveredInDays > 0 ? { label: `No delivery in ${notDeliveredInDays}d`, clear: () => { resetPage(); setNotDeliveredInDays(null); setNotDeliveredInput(''); } } : null,
    notPaidInDays > 0 ? { label: `No payment in ${notPaidInDays}d`, clear: () => { resetPage(); setNotPaidInDays(null); setNotPaidInput(''); } } : null,
    outstandingMonthly
      ? {
          label: !isNaN(minPendingAmount) && minPendingAmount > 0 ? `Monthly Pending ≥ ₨${minPendingAmount}` : 'Monthly: Prev Month Unpaid',
          clear: () => { resetPage(); setOutstandingMonthly(false); },
        }
      : null,
    outstandingCash
      ? {
          label: !isNaN(minPendingAmount) && minPendingAmount > 0 ? `Cash Pending ≥ ₨${minPendingAmount}` : 'Cash: Balance Not Clear',
          clear: () => { resetPage(); setOutstandingCash(false); },
        }
      : null,
    (rateAbove || rateBelow) && !isNaN(rateAmount) && rateAmount > 0
      ? {
          label: `Rate ${rateAbove ? '>' : '<'} ₨${rateAmount}${rateProductName ? ` (${rateProductName})` : ''}`,
          clear: () => { resetPage(); setRateAbove(false); setRateBelow(false); },
        }
      : null,
    rangeDir && (codeRef || createdDateRef)
      ? {
          label: `${codeRef ? `Code ${rangeDir === 'after' ? '>' : '<'} ${codeRef}` : `Added ${rangeDir} ${createdDateRef}`}`,
          clear: () => { resetPage(); clearPosition(); },
        }
      : null,
  ].filter(Boolean) as Array<{ label: string; clear: () => void }>;

  const clearAllFilters = () => {
    resetPage();
    setPaymentType(null);
    setGroupId(null);
    setSubGroupId(null);
    setIsActive('all');
    setHasPortalAccess('all');
    setDayOfWeek(null);
    setVanId(null);
    setNotDeliveredInDays(null);
    setNotDeliveredInput('');
    setNotPaidInDays(null);
    setNotPaidInput('');
    setOutstandingMonthly(false);
    setOutstandingCash(false);
    setMinPendingAmount(null);
    setMinPendingInput('');
    setRateAbove(false);
    setRateBelow(false);
    setRateAmount(null);
    setRateAmountInput('');
    clearPosition();
  };

  // Commit the free-text days input to the query param (empty / 0 clears it)
  const applyNotDeliveredDays = () => {
    const n = parseInt(notDeliveredInput, 10);
    resetPage();
    setNotDeliveredInDays(Number.isFinite(n) && n > 0 ? n : null);
  };

  // Commit the free-text days input to the query param (empty / 0 clears it)
  const applyNotPaidDays = () => {
    const n = parseInt(notPaidInput, 10);
    resetPage();
    setNotPaidInDays(Number.isFinite(n) && n > 0 ? n : null);
  };

  // Commit the free-text minimum-amount input (empty / 0 clears it, leaving
  // the checked box(es) matching "any amount owed")
  const applyMinPendingAmount = () => {
    const n = parseFloat(minPendingInput);
    resetPage();
    setMinPendingAmount(Number.isFinite(n) && n > 0 ? n : null);
  };

  // Commit the free-text rate-amount input (empty / 0 clears it)
  const applyRateAmount = () => {
    const n = parseFloat(rateAmountInput);
    resetPage();
    setRateAmount(Number.isFinite(n) && n > 0 ? n : null);
  };

  // Above/Below are mutually exclusive — a rate can't be filtered both ways
  // at once, so checking one clears the other (checkbox look, radio behavior).
  const toggleRateAbove = (checked: boolean) => {
    resetPage();
    setRateAbove(checked);
    if (checked) setRateBelow(false);
  };
  const toggleRateBelow = (checked: boolean) => {
    resetPage();
    setRateBelow(checked);
    if (checked) setRateAbove(false);
  };

  const customers = (data as { data?: unknown[]; meta?: { total: number } } | undefined);
  const rows = (customers?.data ?? []) as Array<{
    id: string;
    name: string;
    phoneNumber: string;
    address: string;
    route?: { name: string };
    group?: { id: string; name: string } | null;
    subGroup?: { id: string; name: string } | null;
    financialBalance?: number;
    customerCode: string;
    paymentType?: 'MONTHLY' | 'CASH';
    isActive?: boolean;
    isBillingExempt?: boolean;
    userId?: string | null;
    deliverySchedules?: Array<{ dayOfWeek: number; van?: { plateNumber: string } }>;
    wallets?: Array<{ balance?: number; product?: { name?: string } }>;
    lastDeliveryAt?: string | null;
    lastPaymentAt?: string | null;
    receivedThisMonth?: number;
    previousMonthOutstanding?: number | null;
    soldThisMonth?: number;
    soldPrevMonth?: number;
    bottleRate?: number | null;
    flags?: Array<{ id: string; message: string; category: { name: string; color: string } }>;
  }>;
  const total = customers?.meta?.total ?? 0;

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleAllOnPage = () => {
    const allSelected = rows.length > 0 && rows.every((r) => selectedIds.has(r.id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      rows.forEach((r) => (allSelected ? next.delete(r.id) : next.add(r.id)));
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {/* Primary filter bar */}
      <div className="flex flex-col sm:flex-row items-center gap-2 sm:gap-3 bg-card/30 p-3 sm:p-4 rounded-2xl border border-border">
        <div className="flex-1 w-full">
          <SearchInput placeholder="Search name, phone or code..." onBeforeChange={resetPage} />
        </div>
        <div className="hidden sm:block">
          <RouteFilter onBeforeChange={resetPage} />
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setFiltersOpen(true)}
          className={cn(
            "rounded-xl h-9 sm:h-10 px-3 sm:px-4 gap-2 font-semibold shrink-0 w-full sm:w-auto",
            activeFilters.length > 0 && "border-primary text-primary"
          )}
        >
          <SlidersHorizontal className="h-4 w-4" />
          Filters
          {activeFilters.length > 0 && (
            <Badge className="h-5 w-5 p-0 flex items-center justify-center rounded-full text-[10px] font-black">
              {activeFilters.length}
            </Badge>
          )}
        </Button>
        {groupingEnabled && (canCreateCustomer || canUpdate || canDelete) && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setManageGroupsOpen(true)}
            className="rounded-xl h-9 sm:h-10 px-3 sm:px-4 gap-2 font-semibold shrink-0 w-full sm:w-auto"
          >
            <Layers className="h-4 w-4" />
            Groups
          </Button>
        )}
        {canManageFlagCategories && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setManageFlagCategoriesOpen(true)}
            className="rounded-xl h-9 sm:h-10 px-3 sm:px-4 gap-2 font-semibold shrink-0 w-full sm:w-auto"
          >
            <Flag className="h-4 w-4" />
            Flag Categories
          </Button>
        )}
      </div>

      {/* Active filter chips */}
      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-1">
          {activeFilters.map((f) => (
            <button
              key={f.label}
              onClick={f.clear}
              className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 text-primary text-xs font-semibold hover:bg-primary/20 transition-colors"
            >
              {f.label}
              <X className="h-3 w-3" />
            </button>
          ))}
          <button
            onClick={clearAllFilters}
            className="text-xs text-muted-foreground hover:text-foreground font-semibold underline-offset-2 hover:underline transition-colors"
          >
            Clear all
          </button>
        </div>
      )}

      {/* More Filters drawer */}
      <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
        <SheetContent side="right" className="w-full sm:max-w-sm bg-background/95 backdrop-blur-xl border-l border-border">
          <SheetHeader className="pb-6 border-b border-border">
            <SheetTitle className="flex items-center gap-2 text-lg font-bold">
              <SlidersHorizontal className="h-5 w-5 text-primary" /> More Filters
            </SheetTitle>
          </SheetHeader>
          <div className="space-y-6 py-6">
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Route</Label>
              <RouteFilter onBeforeChange={resetPage} />
            </div>
            {groupingEnabled && (
              <div className="space-y-2">
                <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Group</Label>
                <GroupFilters onBeforeChange={resetPage} />
              </div>
            )}
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Payment Type</Label>
              <Select value={paymentType || 'all'} onValueChange={(v) => { resetPage(); setPaymentType(v === 'all' ? null : v as 'MONTHLY' | 'CASH'); }}>
                <SelectTrigger className="rounded-xl bg-background/50 border-border h-10">
                  <SelectValue placeholder="All Types" />
                </SelectTrigger>
                <SelectContent className="rounded-xl border-border shadow-2xl">
                  <SelectItem value="all">All Types</SelectItem>
                  <SelectItem value="CASH">Cash</SelectItem>
                  <SelectItem value="MONTHLY">Monthly</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Status</Label>
              <Select value={isActive} onValueChange={(v) => { resetPage(); setIsActive(v); }}>
                <SelectTrigger className="rounded-xl bg-background/50 border-border h-10">
                  <SelectValue placeholder="All Status" />
                </SelectTrigger>
                <SelectContent className="rounded-xl border-border shadow-2xl">
                  <SelectItem value="all">All Status</SelectItem>
                  <SelectItem value="true">Active</SelectItem>
                  <SelectItem value="false">Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Portal Access</Label>
              <Select value={hasPortalAccess} onValueChange={(v) => { resetPage(); setHasPortalAccess(v); }}>
                <SelectTrigger className="rounded-xl bg-background/50 border-border h-10">
                  <SelectValue placeholder="All" />
                </SelectTrigger>
                <SelectContent className="rounded-xl border-border shadow-2xl">
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="true">Activated</SelectItem>
                  <SelectItem value="false">Not Activated</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Delivery Day</Label>
              <Select
                value={dayOfWeek ? String(dayOfWeek) : 'all'}
                onValueChange={(v) => { resetPage(); setDayOfWeek(v === 'all' ? null : Number(v)); }}
              >
                <SelectTrigger className="rounded-xl bg-background/50 border-border h-10">
                  <SelectValue placeholder="All Days" />
                </SelectTrigger>
                <SelectContent className="rounded-xl border-border shadow-2xl">
                  <SelectItem value="all">All Days</SelectItem>
                  {Object.entries(DAY_NAMES).map(([val, name]) => (
                    <SelectItem key={val} value={val}>{name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Van</Label>
              <VanFilter onBeforeChange={resetPage} />
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">No Delivery In Last (Days)</Label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  inputMode="numeric"
                  placeholder="e.g. 15"
                  value={notDeliveredInput}
                  onChange={(e) => setNotDeliveredInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') applyNotDeliveredDays(); }}
                  onBlur={applyNotDeliveredDays}
                  className="rounded-xl bg-background/50 border-border h-10"
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-xl h-10 shrink-0"
                  onClick={applyNotDeliveredDays}
                >
                  Apply
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground/70">
                Shows customers with no successful delivery in the last N days (includes customers never delivered to).
              </p>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">No Payment Received In Last (Days)</Label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  inputMode="numeric"
                  placeholder="e.g. 10"
                  value={notPaidInput}
                  onChange={(e) => setNotPaidInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') applyNotPaidDays(); }}
                  onBlur={applyNotPaidDays}
                  className="rounded-xl bg-background/50 border-border h-10"
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-xl h-10 shrink-0"
                  onClick={applyNotPaidDays}
                >
                  Apply
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground/70">
                Shows customers with no payment received in the last N days — whether collected during delivery or via Record Payment (includes customers who never paid).
              </p>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Outstanding Balance</Label>
              <div className="space-y-1.5">
                <label className="flex items-start gap-3 min-h-11 sm:min-h-9 cursor-pointer rounded-lg border border-border/50 px-2.5 py-2 hover:bg-accent/30 transition-colors">
                  <input
                    type="checkbox"
                    checked={outstandingMonthly}
                    onChange={(e) => { resetPage(); setOutstandingMonthly(e.target.checked); }}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-primary"
                  />
                  <span className="text-sm font-semibold">Monthly — Prev Month Not Cleared</span>
                </label>
                <label className="flex items-start gap-3 min-h-11 sm:min-h-9 cursor-pointer rounded-lg border border-border/50 px-2.5 py-2 hover:bg-accent/30 transition-colors">
                  <input
                    type="checkbox"
                    checked={outstandingCash}
                    onChange={(e) => { resetPage(); setOutstandingCash(e.target.checked); }}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-primary"
                  />
                  <span className="text-sm font-semibold">Cash — Balance Not Cleared</span>
                </label>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <Input
                  type="number"
                  min={1}
                  inputMode="numeric"
                  placeholder="Minimum amount (optional)"
                  value={minPendingInput}
                  disabled={!outstandingMonthly && !outstandingCash}
                  onChange={(e) => setMinPendingInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') applyMinPendingAmount(); }}
                  onBlur={applyMinPendingAmount}
                  className="rounded-xl bg-background/50 border-border h-10 disabled:opacity-50"
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-xl h-10 shrink-0"
                  disabled={!outstandingMonthly && !outstandingCash}
                  onClick={applyMinPendingAmount}
                >
                  Apply
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground/70">
                Select Monthly and/or Cash to filter by an unpaid balance. Leave the amount blank to match any amount owed, or set a minimum (e.g. 100) to only show customers owing that much or more.
              </p>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Customer Code / Date Added</Label>
              <Select
                value={posMode}
                onValueChange={(v) => { setPosMode(v as 'code' | 'date'); setPosInput(''); }}
              >
                <SelectTrigger className="rounded-xl bg-background/50 border-border h-10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="rounded-xl border-border shadow-2xl">
                  <SelectItem value="code">Customer Code</SelectItem>
                  <SelectItem value="date">Date Added</SelectItem>
                </SelectContent>
              </Select>
              <div className="flex items-center gap-4 px-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={posDir === 'after'}
                    onChange={(e) => setPosDir(e.target.checked ? 'after' : '')}
                    className="h-4 w-4 shrink-0 rounded border-border accent-primary"
                  />
                  <span className="text-sm font-semibold">After</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={posDir === 'before'}
                    onChange={(e) => setPosDir(e.target.checked ? 'before' : '')}
                    className="h-4 w-4 shrink-0 rounded border-border accent-primary"
                  />
                  <span className="text-sm font-semibold">Before</span>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type={posMode === 'date' ? 'date' : 'text'}
                  placeholder="e.g. L0100"
                  value={posInput}
                  onChange={(e) => setPosInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') applyPosition(); }}
                  className="rounded-xl bg-background/50 border-border h-10"
                />
                <Button size="sm" variant="outline" className="rounded-xl h-10 shrink-0" onClick={applyPosition}>
                  Apply
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground/70">
                Pick a customer code or a date, tick After or Before, then Apply. After L0100 shows L0101 and up; Before shows L0099 and below (the code/date itself is excluded). Date compares the day the customer was added.
              </p>
            </div>
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Bottle Rate</Label>
              {products.length > 1 && (
                <Select value={rateProductId || undefined} onValueChange={(v) => { resetPage(); setRateProductId(v); }}>
                  <SelectTrigger className="rounded-xl bg-background/50 border-border h-10">
                    <SelectValue placeholder="Select product" />
                  </SelectTrigger>
                  <SelectContent className="rounded-xl border-border shadow-2xl">
                    {products.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <div className="flex items-center gap-4 px-1">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rateAbove}
                    onChange={(e) => toggleRateAbove(e.target.checked)}
                    className="h-4 w-4 shrink-0 rounded border-border accent-primary"
                  />
                  <span className="text-sm font-semibold">Above</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rateBelow}
                    onChange={(e) => toggleRateBelow(e.target.checked)}
                    className="h-4 w-4 shrink-0 rounded border-border accent-primary"
                  />
                  <span className="text-sm font-semibold">Below</span>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  inputMode="numeric"
                  placeholder="e.g. 160"
                  value={rateAmountInput}
                  disabled={(!rateAbove && !rateBelow) || !rateProductId}
                  onChange={(e) => setRateAmountInput(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') applyRateAmount(); }}
                  onBlur={applyRateAmount}
                  className="rounded-xl bg-background/50 border-border h-10 disabled:opacity-50"
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="rounded-xl h-10 shrink-0"
                  disabled={(!rateAbove && !rateBelow) || !rateProductId}
                  onClick={applyRateAmount}
                >
                  Apply
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground/70">
                Check Above or Below, then enter an amount — e.g. Above + 160 shows customers whose bottle rate is more than ₨160; Below + 160 shows customers under ₨160. Uses each customer's own price if set, otherwise the product's default price.
              </p>
            </div>
          </div>
          {activeFilters.length > 0 && (
            <div className="border-t pt-4">
              <Button variant="ghost" className="w-full rounded-xl text-muted-foreground" onClick={() => { clearAllFilters(); setFiltersOpen(false); }}>
                <X className="h-4 w-4 mr-2" /> Clear All Filters
              </Button>
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* Bulk action bar */}
      {(canUpdate || canDeactivate) && selectedIds.size > 0 && (
        <div className="flex items-center justify-between gap-3 bg-primary/5 border border-primary/20 rounded-2xl px-4 py-3">
          <span className="text-sm font-semibold text-primary">
            {selectedIds.size} customer{selectedIds.size !== 1 ? 's' : ''} selected
          </span>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
              Clear
            </Button>
            {canDeactivate && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setBulkDeactivateOpen(true)}
                className="gap-1.5 border-orange-500/40 text-orange-500 hover:bg-orange-500/10 hover:text-orange-500"
              >
                <PowerOff className="h-4 w-4" />
                Deactivate
              </Button>
            )}
            {canUpdate && groupingEnabled && (
              <Button variant="outline" size="sm" onClick={() => setBulkGroupOpen(true)} className="gap-1.5">
                <Layers className="h-4 w-4" />
                Assign Group
              </Button>
            )}
            {canUpdate && (
              <Button size="sm" onClick={() => setBulkScheduleOpen(true)} className="gap-1.5">
                <CalendarClock className="h-4 w-4" />
                Bulk Schedule Update
              </Button>
            )}
          </div>
        </div>
      )}

      <DataTable
        data={rows}
        isLoading={isLoading}
        page={page}
        limit={limit}
        total={total}
        onPageChange={setPage}
        onLimitChange={setLimit}
        sortKey={sort}
        sortDir={sortDir}
        onSort={handleSort}
        emptyMessage="No customers found. Start by adding one!"
        selectable={canUpdate || canDeactivate}
        selectedIds={selectedIds}
        onToggleRow={toggleRow}
        onToggleAll={toggleAllOnPage}
        rowStyle={(r) => flagRowStripeStyle(r.flags)}
        tableId="customers-list"
        summary={{
          open: totalsOpen,
          onToggle: toggleTotals,
          isLoading: statsLoading,
          label: `Total · ${stats?.count ?? total} customers`,
          caption: `${total} customers`,
        }}
        columns={[
          {
            key: 'name',
            essential: true,
            label: 'Name / Code',
            header: (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleSort('name')}
                  className={cn(
                    "flex items-center gap-0.5 text-[10px] uppercase tracking-[0.25em] font-bold hover:text-foreground transition-colors",
                    sort === 'name' ? "text-primary" : "text-muted-foreground"
                  )}
                >
                  Name
                  {sort === 'name' && sortDir === 'asc' && <ChevronUp className="h-3 w-3" />}
                  {sort === 'name' && sortDir === 'desc' && <ChevronDown className="h-3 w-3" />}
                  {sort !== 'name' && <ChevronsUpDown className="h-3 w-3 opacity-40" />}
                </button>
                <span className="text-muted-foreground/30">/</span>
                <button
                  onClick={() => handleSort('customerCode')}
                  className={cn(
                    "flex items-center gap-0.5 text-[10px] uppercase tracking-[0.25em] font-bold hover:text-foreground transition-colors",
                    sort === 'customerCode' ? "text-primary" : "text-muted-foreground"
                  )}
                >
                  Code
                  {sort === 'customerCode' && sortDir === 'asc' && <ChevronUp className="h-3 w-3" />}
                  {sort === 'customerCode' && sortDir === 'desc' && <ChevronDown className="h-3 w-3" />}
                  {sort !== 'customerCode' && <ChevronsUpDown className="h-3 w-3 opacity-40" />}
                </button>
              </div>
            ),
            cell: (r) => (
              <div className={cn("flex items-center gap-3 max-w-[220px]", !r.isActive && "opacity-60")}>
                <div
                  className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold shrink-0 text-xs"
                  style={flagRingStyle(r.flags)}
                >
                  {r.name.charAt(0)}
                </div>
                <div className="flex flex-col min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Link href={`/dashboard/customers/${r.id}`} className="font-bold truncate text-sm text-foreground dark:text-white hover:text-primary hover:underline transition-colors">{r.name}</Link>
                    {!r.isActive && (
                      <Badge variant="outline" className="text-[8px] px-1 py-0 h-3.5 text-muted-foreground border-muted-foreground/20 shrink-0">
                        OFF
                      </Badge>
                    )}
                    <CustomerFlagIcons flags={r.flags} />
                  </div>
                  <span className="text-[14px] font-mono font-semibold text-primary/70 truncate">{r.customerCode}</span>
                  {canViewChats && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setChatCustomer({ id: r.id, name: r.name }); }}
                      className="mt-1 flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-muted text-muted-foreground hover:bg-accent transition-colors w-fit"
                    >
                      <StickyNote className="h-2.5 w-2.5" />
                      Chats
                    </button>
                  )}
                </div>
              </div>
            )
          },
          {
            key: 'phone',
            header: 'Contact',
            cell: (r) => (
              <div className="flex items-center gap-2 text-muted-foreground/80 whitespace-nowrap">
                <Phone className="h-3 w-3 shrink-0" />
                <span className="text-xs font-medium tabular-nums">{r.phoneNumber}</span>
              </div>
            )
          },
          ...(groupingEnabled
            ? [
                {
                  key: 'group',
                  header: 'Group',
                  cell: (r: (typeof rows)[number]) =>
                    r.group ? (
                      <div className="text-xs leading-tight whitespace-nowrap">
                        <div className="font-semibold">{r.group.name}</div>
                        {r.subGroup && <div className="text-muted-foreground">{r.subGroup.name}</div>}
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground/50">-</span>
                    ),
                },
              ]
            : []),
          {
            key: 'van',
            header: 'Van',
            cell: (r) => {
              const plates = new Set(
                (r.deliverySchedules ?? []).flatMap(({ van }) =>
                  van?.plateNumber ? [van.plateNumber] : [],
                ),
              );

              if (plates.size === 0) {
                return <span className="text-xs text-muted-foreground/40">—</span>;
              }

              return (
                <div className="flex flex-wrap items-center gap-1">
                  {Array.from(plates, (plate) => (
                    <Badge key={plate} variant="secondary" className="whitespace-nowrap">
                      {plate}
                    </Badge>
                  ))}
                </div>
              );
            },
          },
          {
            key: 'payment',
            header: 'Payment',
            sortable: true,
            sortField: 'financialBalance',
            footer: stats && (
              <div className="flex flex-col gap-0.5 whitespace-nowrap">
                <span className={cn("font-mono font-bold text-xs", stats.payment.total > 0 ? "text-rose-400" : "text-emerald-400")}>
                  ₨ {stats.payment.total.toLocaleString()}
                </span>
                <span className="text-[9px] text-muted-foreground/70">Owed ₨ {stats.payment.owed.toLocaleString()}</span>
                <span className="text-[9px] text-muted-foreground/70">Advance ₨ {stats.payment.credit.toLocaleString()}</span>
              </div>
            ),
            cell: (r) => {
              const balance = Number(r.financialBalance ?? 0);
              const isOwed = balance > 0;
              return (
                <div className={cn(
                  "font-mono font-bold text-xs px-2 py-1 rounded-md inline-block whitespace-nowrap",
                  isOwed ? "text-rose-400 bg-rose-500/10" : "text-emerald-400 bg-emerald-500/10"
                )}>
                  ₨ {balance.toLocaleString()}
                </div>
              );
            }
          },
          {
            key: 'bottleBalance',
            header: 'Bottle Balance',
            sortable: true,
            footer: stats && (
              <div className="flex flex-col gap-0.5 whitespace-nowrap">
                <span className="font-mono font-bold text-xs text-foreground dark:text-white">{stats.bottleBalance.total} btl</span>
                <span className="text-[9px] text-muted-foreground/70">Total balance</span>
              </div>
            ),
            cell: (r) => {
              const wallets = (r.wallets ?? []).filter((w) => Number(w.balance ?? 0) !== 0);
              const total = wallets.reduce((s, w) => s + Number(w.balance ?? 0), 0);
              if (wallets.length === 0) return <span className="text-xs text-muted-foreground/40">—</span>;
              return (
                <div className="flex flex-col gap-0.5">
                  <span className={cn(
                    "font-mono font-bold text-xs",
                    total < 0 ? "text-rose-400" : "text-foreground dark:text-white"
                  )}>
                    {total} btl
                  </span>
                  {wallets.length > 1 && (
                    <span className="text-[9px] text-muted-foreground/60 truncate max-w-[140px]">
                      {wallets.map((w) => `${w.product?.name ?? '—'}: ${Number(w.balance ?? 0)}`).join(', ')}
                    </span>
                  )}
                </div>
              );
            }
          },
          {
            key: 'soldBottles',
            header: 'Sold Bottles',
            footer: stats && (
              <div className="flex flex-col gap-0.5 whitespace-nowrap">
                <span className="text-xs font-mono font-bold text-foreground dark:text-white">
                  {stats.sold.thisMonth} <span className="text-[9px] font-medium text-muted-foreground/70">this month</span>
                </span>
                <span className="text-[10px] font-mono text-muted-foreground">
                  {stats.sold.prevMonth} <span className="text-[9px] text-muted-foreground/60">last month</span>
                </span>
              </div>
            ),
            cell: (r) => (
              <div className="flex flex-col gap-0.5 whitespace-nowrap">
                <span className="text-xs font-mono font-bold text-foreground dark:text-white">
                  {Number(r.soldThisMonth ?? 0)} <span className="text-[9px] font-medium text-muted-foreground/70">this month</span>
                </span>
                <span className="text-[10px] font-mono text-muted-foreground">
                  {Number(r.soldPrevMonth ?? 0)} <span className="text-[9px] text-muted-foreground/60">last month</span>
                </span>
              </div>
            )
          },
          {
            key: 'bottleRate',
            header: 'Bottle Rate',
            footer: stats && (stats.rate ? (
              <div className="flex flex-col gap-0.5 whitespace-nowrap">
                <span className="font-mono font-bold text-xs text-foreground dark:text-white">
                  ₨ {Math.round(stats.rate.avg * 100) / 100} <span className="text-[9px] font-medium text-muted-foreground/70">avg</span>
                </span>
                <span className="text-[9px] text-muted-foreground/70">₨ {stats.rate.min} – ₨ {stats.rate.max}</span>
                <span className="text-[9px] text-muted-foreground/60 truncate max-w-[120px]">{stats.rate.productName}</span>
              </div>
            ) : (
              <span className="text-[9px] text-muted-foreground/60">Select a product in Filters</span>
            )),
            cell: (r) => {
              if (r.bottleRate == null) {
                return <span className="text-xs text-muted-foreground/40">—</span>;
              }
              return (
                <div className="flex flex-col gap-0.5 whitespace-nowrap">
                  <span className="font-mono font-bold text-xs text-foreground dark:text-white">
                    ₨ {Number(r.bottleRate).toLocaleString()}
                  </span>
                  {rateProductName && (
                    <span className="text-[9px] text-muted-foreground/60 truncate max-w-[120px]">{rateProductName}</span>
                  )}
                </div>
              );
            }
          },
          {
            key: 'receivedThisMonth',
            header: 'Received This Month',
            cell: (r) => (
              <span className="font-mono font-bold text-xs whitespace-nowrap">
                ₨ {(r.receivedThisMonth ?? 0).toLocaleString('en-PK', { maximumFractionDigits: 2 })}
              </span>
            ),
          },
          {
            key: 'pendingAmount',
            header: 'Pending Amount',
            sortable: true,
            footer: stats && (
              <div className="flex flex-col gap-0.5 whitespace-nowrap">
                <span className={cn("font-mono font-bold text-xs", stats.pending.total > 0 ? "text-rose-400" : "text-emerald-400")}>
                  ₨ {stats.pending.total.toLocaleString()}
                </span>
                <span className="text-[9px] text-muted-foreground/70">Monthly (prev) ₨ {stats.pending.monthly.toLocaleString()}</span>
                <span className="text-[9px] text-muted-foreground/70">Cash ₨ {stats.pending.cash.toLocaleString()}</span>
              </div>
            ),
            cell: (r) => {
              const isMonthly = r.paymentType === 'MONTHLY';
              // MONTHLY → what's still owed from last month; CASH → live overall balance
              const pending = isMonthly
                ? Number(r.previousMonthOutstanding ?? 0)
                : Number(r.financialBalance ?? 0);
              const isOwed = pending > 0;

              let lastPaid: string;
              if (!r.lastPaymentAt) {
                lastPaid = 'no payments yet';
              } else {
                const d = new Date(r.lastPaymentAt);
                const daysAgo = Math.floor((Date.now() - d.getTime()) / 86400000);
                lastPaid =
                  daysAgo <= 0 ? 'paid today' : daysAgo === 1 ? 'paid yesterday' : `paid ${daysAgo}d ago`;
              }

              return (
                <div className="flex flex-col gap-0.5 whitespace-nowrap">
                  <span className={cn(
                    "font-mono font-bold text-xs px-2 py-1 rounded-md inline-block w-fit",
                    isOwed ? "text-rose-400 bg-rose-500/10" : "text-emerald-400 bg-emerald-500/10"
                  )}>
                    ₨ {pending.toLocaleString()}
                  </span>
                  <span className="text-[9px] font-medium uppercase tracking-wider text-muted-foreground/50">
                    {isMonthly ? 'prev month' : 'overall'}
                  </span>
                  <span className={cn(
                    "text-[10px] font-medium",
                    !r.lastPaymentAt ? "text-rose-400/70" : "text-muted-foreground/60"
                  )}>
                    {lastPaid}
                  </span>
                </div>
              );
            }
          },
          {
            key: 'address',
            header: 'Location',
            defaultVisible: false,
            cell: (r) => (
              <div className="flex items-center gap-2 text-muted-foreground/70 max-w-[180px]">
                <MapPin className="h-3 w-3 shrink-0" />
                <span className="text-xs truncate">{r.address}</span>
              </div>
            )
          },
          {
            key: 'deliveryDays',
            header: 'Delivery Days',
            defaultVisible: false,
            cell: (r) => {
              const DAY_SHORT: Record<number, string> = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' };
              const schedules = r.deliverySchedules ?? [];
              if (schedules.length === 0) return <span className="text-xs text-muted-foreground/40">—</span>;

              return (
                <div className="flex flex-wrap items-center gap-1">
                  {schedules.map((s, i) => (
                    <Badge key={i} variant="secondary" className="text-[9px] font-bold px-1.5 py-0 bg-primary/10 text-primary border-primary/20 rounded-md whitespace-nowrap">
                      {DAY_SHORT[s.dayOfWeek] ?? s.dayOfWeek}
                      {s.van?.plateNumber && <span className="ml-1 text-primary/60">· {s.van.plateNumber}</span>}
                    </Badge>
                  ))}
                </div>
              );
            }
          },
          {
            key: 'lastDelivery',
            header: 'Last Delivery',
            defaultVisible: false,
            cell: (r) => {
              if (!r.lastDeliveryAt) {
                return (
                  <Badge className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border-none whitespace-nowrap bg-rose-500/10 text-rose-400">
                    Never
                  </Badge>
                );
              }
              const d = new Date(r.lastDeliveryAt);
              const daysAgo = Math.floor((Date.now() - d.getTime()) / 86400000);
              return (
                <div className="flex flex-col gap-0.5 whitespace-nowrap">
                  <span className="text-xs font-semibold text-foreground dark:text-white tabular-nums">
                    {d.toLocaleDateString('en-PK', { day: '2-digit', month: 'short', year: 'numeric' })}
                  </span>
                  <span className={cn(
                    "text-[10px] font-medium",
                    daysAgo >= 15 ? "text-amber-500" : "text-muted-foreground/60"
                  )}>
                    {daysAgo === 0 ? 'Today' : daysAgo === 1 ? 'Yesterday' : `${daysAgo}d ago`}
                  </span>
                </div>
              );
            }
          },
          {
            key: 'paymentType',
            header: 'Type',
            defaultVisible: false,
            cell: (r) => (
              <div className="flex flex-col gap-1">
                <Badge className={cn(
                  "text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border-none whitespace-nowrap",
                  r.paymentType === 'MONTHLY'
                    ? "bg-indigo-500/10 text-indigo-400"
                    : "bg-emerald-500/10 text-emerald-400"
                )}>
                  {r.paymentType ?? 'CASH'}
                </Badge>
                {r.isBillingExempt && (
                  <Badge className="text-[9px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border-none whitespace-nowrap bg-amber-500/10 text-amber-500">
                    Free
                  </Badge>
                )}
              </div>
            )
          },
          // Portal column hidden for now — uncomment to restore
          // {
          //   key: 'portal',
          //   header: 'Portal',
          //   cell: (r) => (
          //     <Badge className={cn(
          //       "text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md border-none whitespace-nowrap",
          //       r.userId ? "bg-emerald-500/10 text-emerald-500" : "bg-muted text-muted-foreground"
          //     )}>
          //       {r.userId ? 'Activated' : 'Not Activated'}
          //     </Badge>
          //   )
          // },
          {
            key: 'actions',
            essential: true,
            header: '',
            width: '60px',
            cell: (r) => (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="hover:bg-accent rounded-full transition-all">
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48 p-1.5 rounded-xl border-border/50 bg-background/95 backdrop-blur-xl">
                  <DropdownMenuItem asChild className="rounded-lg cursor-pointer">
                    <Link href={`/dashboard/customers/${r.id}`} className="flex items-center px-2 py-2">
                      <Eye className="mr-2 h-4 w-4 text-primary" />
                      <span className="font-medium text-sm">View Profile</span>
                    </Link>
                  </DropdownMenuItem>
                  {canUpdate && (
                    <DropdownMenuItem onClick={() => setEditCustomer(r as Record<string, unknown>)} className="rounded-lg cursor-pointer px-2 py-2">
                      <Pencil className="mr-2 h-4 w-4 text-orange-500" />
                      <span className="font-medium text-sm">Edit Details</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => setFlagCustomer({ id: r.id, name: r.name })} className="rounded-lg cursor-pointer px-2 py-2">
                    <Flag className="mr-2 h-4 w-4 text-rose-500" />
                    <span className="font-medium text-sm">Flags{r.flags?.length ? ` (${r.flags.length})` : ''}</span>
                  </DropdownMenuItem>
                  {(canDeactivate || canRestore || canDelete) && <div className="h-[1px] bg-border/50 my-1" />}
                  {r.isActive !== false ? (canDeactivate && (
                    <DropdownMenuItem
                      onClick={() => setDeactivateId(r.id)}
                      className="rounded-lg cursor-pointer px-2 py-2 text-orange-500 focus:text-orange-500 focus:bg-orange-500/10"
                    >
                      <PowerOff className="mr-2 h-4 w-4" />
                      <span className="font-medium text-sm">Deactivate</span>
                    </DropdownMenuItem>
                  )) : (canRestore && (
                    <DropdownMenuItem
                      onClick={() => setReactivateId(r.id)}
                      className="rounded-lg cursor-pointer px-2 py-2 text-emerald-500 focus:text-emerald-500 focus:bg-emerald-500/10"
                    >
                      <Power className="mr-2 h-4 w-4" />
                      <span className="font-medium text-sm">Reactivate</span>
                    </DropdownMenuItem>
                  ))}
                  {canDelete && (
                    <DropdownMenuItem
                      onClick={() => setDeleteId(r.id)}
                      className="rounded-lg cursor-pointer px-2 py-2 text-destructive focus:text-destructive focus:bg-destructive/10"
                    >
                      <Trash2 className="mr-2 h-4 w-4" />
                      <span className="font-medium text-sm">Delete Customer</span>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            ),
          },
        ]}
      />

      {chatCustomer && (
        <Dialog open onOpenChange={(o) => !o && setChatCustomer(null)}>
          <DialogContent className="rounded-3xl max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-lg font-black flex items-center gap-2">
                <MessageSquare className="h-5 w-5 text-primary" />
                Chat · {chatCustomer.name}
              </DialogTitle>
            </DialogHeader>
            <CustomerConversationThread customerId={chatCustomer.id} />
          </DialogContent>
        </Dialog>
      )}

      {flagCustomer && (
        <CustomerFlagsDialog
          open
          onOpenChange={(o) => !o && setFlagCustomer(null)}
          customerId={flagCustomer.id}
          customerName={flagCustomer.name}
        />
      )}

      <ManageCustomerFlagCategoriesDialog open={manageFlagCategoriesOpen} onOpenChange={setManageFlagCategoriesOpen} />

      {groupingEnabled && (
        <ManageCustomerGroupsDialog
          open={manageGroupsOpen}
          onOpenChange={setManageGroupsOpen}
          canCreate={canCreateCustomer}
          canUpdate={canUpdate}
          canDelete={canDelete}
        />
      )}

      <ConfirmDialog
        open={!!deleteId}
        onOpenChange={(o) => { if (!o) setDeleteId(null); }}
        title="Delete Customer"
        description="Are you sure you want to delete this customer? All their history and wallet data will be permanently removed. This action cannot be undone."
        onConfirm={() => { if (deleteId) { deleteCustomer(deleteId, { onSuccess: () => setDeleteId(null) }); } }}
        isLoading={isDeleting}
        confirmLabel="Delete Customer"
      />

      <ConfirmDialog
        open={!!deactivateId}
        onOpenChange={(o) => { if (!o) setDeactivateId(null); }}
        title="Deactivate Customer"
        description="This customer will be marked inactive and won't appear in daily sheets. Any of their still-pending deliveries on open sheets will be cancelled. You can reactivate them at any time."
        onConfirm={() => {
          if (!deactivateId) return;
          const id = deactivateId;
          deactivateCustomer(
            { id },
            {
              onSuccess: () => setDeactivateId(null),
              onError: (e) => {
                const blocked = isDeactivateBlockedError(e);
                if (!blocked) return; // generic errors handled by the hook toast
                setDeactivateId(null);
                const needBalancePerm = blocked.financialBalance > 0;
                const needBottlesPerm = (blocked.outstandingBottles ?? []).length > 0;
                const needDepositsPerm = (blocked.outstandingDeposits ?? []).length > 0;
                const covered =
                  (!needBalancePerm || canForceDeactivate) &&
                  (!needBottlesPerm || canForceDeactivateBottles) &&
                  (!needDepositsPerm || canForceDeactivateDeposits);
                if (covered) {
                  setForceTarget({
                    id,
                    name: blocked.customerName,
                    balance: blocked.financialBalance,
                    bottles: blocked.outstandingBottles ?? [],
                    deposits: (blocked.outstandingDeposits ?? []).map((d) => ({
                      type: d.type,
                      productName: d.productName,
                      balance: d.balance,
                    })),
                  });
                } else {
                  toast.error(blocked.message);
                }
              },
            },
          );
        }}
        isLoading={isDeactivating}
        confirmLabel="Deactivate"
      />

      <ConfirmDialog
        open={!!forceTarget}
        onOpenChange={(o) => { if (!o) setForceTarget(null); }}
        title="Force Deactivate — Write Off"
        description={(() => {
          if (!forceTarget) return '';
          const parts: string[] = [];
          if (forceTarget.balance > 0) parts.push(`an outstanding balance of ₨${forceTarget.balance.toLocaleString()}`);
          if (forceTarget.bottles.length > 0) {
            const btl = forceTarget.bottles.map((b) => `${b.product}: ${b.balance}`).join(', ');
            parts.push(`company bottles (${btl})`);
          }
          if (forceTarget.deposits.length > 0) {
            const dep = forceTarget.deposits
              .map((d) => `${d.type === 'CASH' ? 'Cash deposit' : `${d.productName ?? 'Bottle'} deposit`}: ${d.balance}`)
              .join(', ');
            parts.push(`a security deposit (${dep})`);
          }
          // A deposit write-off (CASH or BOTTLE) is never a company loss — the
          // customer handed something of value to the company as security, so
          // closing it out without a refund just means the company keeps what
          // it already held (the customer forfeits it). Only the balance and
          // the company's OWN circulating bottles (the unrelated BottleWallet
          // blocker, `forceTarget.bottles`) are genuine company losses.
          const hasDeposits = forceTarget.deposits.length > 0;
          const hasLossBlocker = forceTarget.balance > 0 || forceTarget.bottles.length > 0;
          const closeOutClause = hasLossBlocker
            ? `write ${parts.length > 1 ? 'these' : 'this'} off as a company loss`
            : `close ${parts.length > 1 ? 'these' : 'this'} out`;
          const depositNote = hasDeposits
            ? ` The deposit is kept by the company (the customer forfeits it), not a company loss.`
            : '';
          return `${forceTarget.name} has ${parts.join(' and ')}. Force deactivating will ${closeOutClause} and cannot be reversed.${depositNote} Any still-pending deliveries on open sheets will also be cancelled.`;
        })()}
        onConfirm={() => {
          if (!forceTarget) return;
          deactivateCustomer(
            { id: forceTarget.id, force: true },
            { onSuccess: () => setForceTarget(null) },
          );
        }}
        isLoading={isDeactivating}
        confirmLabel={(() => {
          if (!forceTarget) return 'Force Deactivate';
          const bits: string[] = [];
          if (forceTarget.balance > 0) bits.push(`₨${forceTarget.balance.toLocaleString()}`);
          const btlTotal = forceTarget.bottles.reduce((s, b) => s + b.balance, 0);
          if (btlTotal !== 0) bits.push(`${btlTotal} bottle${btlTotal === 1 ? '' : 's'}`);
          if (forceTarget.deposits.length > 0) bits.push(`${forceTarget.deposits.length} deposit${forceTarget.deposits.length === 1 ? '' : 's'}`);
          return bits.length ? `Force Deactivate & Write Off ${bits.join(' + ')}` : 'Force Deactivate';
        })()}
      />

      <ConfirmDialog
        open={!!reactivateId}
        onOpenChange={(o) => { if (!o) setReactivateId(null); }}
        title="Reactivate Customer"
        description="This customer will be marked active again and will appear in daily sheets and delivery planning."
        onConfirm={() => { if (reactivateId) { reactivateCustomer(reactivateId, { onSuccess: () => setReactivateId(null) }); } }}
        isLoading={isReactivating}
        confirmLabel="Reactivate"
      />

      <CustomerForm
        open={!!editCustomer}
        onOpenChange={(o) => { if (!o) setEditCustomer(null); }}
        customer={editCustomer}
      />

      {groupingEnabled && (
        <BulkAssignGroupDialog
          open={bulkGroupOpen}
          onOpenChange={setBulkGroupOpen}
          customerIds={[...selectedIds]}
          onSuccess={() => setSelectedIds(new Set())}
        />
      )}

      <BulkScheduleUpdateDialog
        open={bulkScheduleOpen}
        onOpenChange={setBulkScheduleOpen}
        customerIds={[...selectedIds]}
        onSuccess={() => setSelectedIds(new Set())}
      />

      <ConfirmDialog
        open={bulkDeactivateOpen}
        onOpenChange={setBulkDeactivateOpen}
        title="Deactivate Selected Customers"
        description={`Deactivate ${selectedIds.size} selected customer${selectedIds.size !== 1 ? 's' : ''}? They won't appear in daily sheets and any of their still-pending deliveries on open sheets will be cancelled. Any customer with outstanding bottles or an outstanding balance is skipped automatically — you can then Force Deactivate the rest, or handle them individually.`}
        onConfirm={() => {
          bulkDeactivate(
            { customerIds: [...selectedIds] },
            {
              onSuccess: (result) => {
                setBulkDeactivateOpen(false);
                setSelectedIds(new Set());
                if (result.skippedCount > 0 && (canForceDeactivate || canForceDeactivateBottles || canForceDeactivateDeposits)) {
                  setBulkForceTarget({ ids: result.skipped.map((s) => s.customerId), skipped: result.skipped });
                }
              },
              onError: () => setBulkDeactivateOpen(false),
            },
          );
        }}
        isLoading={isBulkDeactivating}
        confirmLabel="Deactivate"
      />

      <ConfirmDialog
        open={!!bulkForceTarget}
        onOpenChange={(o) => { if (!o) setBulkForceTarget(null); }}
        title="Force Deactivate — Write Off Remaining"
        description={
          bulkForceTarget
            ? `${bulkForceTarget.ids.length} customer${bulkForceTarget.ids.length !== 1 ? 's' : ''} were skipped for an outstanding balance, bottles and/or a deposit: ${bulkForceTarget.skipped.slice(0, 5).map((s) => s.name).join(', ')}${bulkForceTarget.skipped.length > 5 ? `, +${bulkForceTarget.skipped.length - 5} more` : ''}. Force deactivating will write these off and cannot be reversed — a deposit (cash or bottle) is kept by the company (the customer forfeits it, not a loss); an outstanding balance or the company's own unreturned bottles is a company loss. Anyone whose blocker you don't have permission to force will be skipped again.`
            : ''
        }
        onConfirm={() => {
          if (!bulkForceTarget) return;
          bulkDeactivate(
            { customerIds: bulkForceTarget.ids, force: true },
            { onSuccess: () => setBulkForceTarget(null) },
          );
        }}
        isLoading={isBulkDeactivating}
        confirmLabel={bulkForceTarget ? `Force Deactivate ${bulkForceTarget.ids.length} Customer${bulkForceTarget.ids.length !== 1 ? 's' : ''}` : 'Force Deactivate'}
      />
    </div>
  );
}
