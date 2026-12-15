'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Card, CardContent, Button, Badge, Tabs, TabsList, TabsTrigger, Skeleton, Dialog, DialogContent, DialogHeader, DialogTitle,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@water-supply-crm/ui';
import { StatusBadge } from '../../../components/shared/status-badge';
import {
  AlertCircle, ArrowRightLeft, Ban, CalendarClock, Camera, Check, CheckSquare, ChevronDown, ChevronUp, ClipboardList, Download,
  Droplet, Flag, History, LocateFixed, Lock, Loader2, MapPin, MessageCircle, MessageSquare, Navigation, Pencil, Phone, Printer, Send, ShieldAlert, StickyNote, Truck, Unlock, X,
} from 'lucide-react';
import { cn } from '@water-supply-crm/ui';
import { motion, AnimatePresence } from 'framer-motion';
import { toast } from 'sonner';
import type { DeliveryItem, CollectionPolicy, CashCollectionPolicy, LoadTrip, DeliveryItemMoveLogEntry } from '@water-supply-crm/types';
import { useCustomerDeliveryHistory, useDeliveryPhotoUrl } from '../hooks/use-daily-sheets';
import { dailySheetsApi } from '../api/daily-sheets.api';
import { reverseGeocode } from '../../../lib/geocoding';
import { DeliveryRecordForm } from './delivery-record-form';
import { ConversationThread } from '../../communication/components/conversation-thread';
import { DeliveryItemHistoryDialog } from './delivery-item-history-dialog';
import { CustomerFlagIcons, flagRowStripeStyle } from '../../customers/components/customer-flag-badge';
import { CustomerFlagsDialog } from '../../customers/components/customer-flags-dialog';
import { useReceiptPrintStore } from '../../receipt-printing/lib/receipt-print.store';
import { moveReasonLabel } from './move-reason';

// 'moved_out' is not a status filter — its rows come from an entirely
// separate source (sheet-detail.tsx's movedOutItems), passed in as
// paginatedItems/filteredItems the same as any other tab so this component
// never needs to know the difference — see isMovedOutView below for the one
// thing it DOES need to know (read-only rendering).
type TabKey = 'all' | 'pending' | 'completed' | 'issues' | 'moved_out' | 'voided' | 'needs_ack';

const CATEGORY_LABELS: Record<string, string> = {
  CUSTOMER_NOT_HOME: 'Customer Not Home',
  CUSTOMER_NOT_ANSWERING: 'Customer Not Answering',
  CUSTOMER_SELF_PICKUP: 'Customer Self Pickup',
  VAN_BREAKDOWN: 'Van Breakdown',
  ACCESS_ISSUE: 'Area / Access Issue',
  CUSTOMER_REFUSED: 'Customer Refused',
  WEATHER: 'Weather / Road Issue',
  PAYMENT_NOT_MADE: 'Customer Unable to Pay',
  OTHER: 'Other',
};
const formatCategory = (cat: string) => CATEGORY_LABELS[cat] ?? cat;

const LOSS_REASON_LABELS: Record<string, string> = {
  CUSTOMER_NOT_RETURNED: "Customer didn't have it",
  CUSTOMER_SAID_LOST: 'Customer said it got lost',
  WRONG_ADDRESS: 'Left at wrong address',
  OTHER: 'Other reason',
};
const formatLossReason = (r?: string | null) => (r ? LOSS_REASON_LABELS[r] ?? r : null);

const DAMAGE_CASE_STATUS_LABELS: Record<string, string> = {
  REPORTED: 'Reported',
  UNDER_REVIEW: 'Under Review',
  CHARGED: 'Charged',
  WAIVED: 'Waived',
  REVERSED: 'Reversed',
};

const VOID_REASON_LABELS: Record<string, string> = {
  DUPLICATE: 'Duplicate entry',
  WRONG_SHEET: 'Wrong sheet',
  WRONG_DATE: 'Wrong date',
  NEVER_HAPPENED: 'Never happened',
  DATA_ENTRY_ERROR: 'Data entry error',
  OTHER: 'Other',
};
const formatVoidReason = (r?: string | null) => (r ? VOID_REASON_LABELS[r] ?? r : '—');

/** Statuses whose delivery can be voided — mirrors the backend's voidable set (NOT PENDING, NOT already VOIDED). */
const VOIDABLE_STATUSES = ['COMPLETED', 'EMPTY_ONLY', 'NOT_AVAILABLE', 'RESCHEDULED', 'CANCELLED'];

/** Statuses eligible to move to a different van/sheet — mirrors the backend's MOVE_ELIGIBLE_STATUSES. */
const MOVE_ELIGIBLE_STATUSES = ['PENDING', 'NOT_AVAILABLE', 'RESCHEDULED'];

const formatPhone = (phone?: string | null) => {
  if (!phone) return '';
  return phone.startsWith('0') ? `92${phone.slice(1)}` : phone;
};

/**
 * Pre-doorbell estimate for the collapsed CASH-customer row chip (§8.2):
 * `(financialBalance + lastFilledDropped × price) / (N+1)`, floored/rounded
 * per §4.8. Computed entirely from data already on the sheet payload
 * (policy attachment §9.3, `financialBalance`, `lastFilledDropped`, custom
 * prices) — zero new requests. Display-only; the real gate is the backend
 * evaluator, and the record form below re-evaluates against the actual
 * drop count and cash once the driver starts recording.
 */
function estimateCashCollectAmount(item: DeliveryItem, policy: CashCollectionPolicy | undefined): number {
  if (!policy?.enabled) return 0;
  if (item.customer?.paymentType !== 'CASH' || item.customer?.isBillingExempt) return 0;

  const balance = item.customer?.financialBalance ?? 0;
  const customPrice = item.customer?.customPrices?.find((p) => p.productId === item.productId);
  const price = customPrice?.customPrice ?? item.product?.basePrice ?? 0;
  const estimatedCharge = (item.lastFilledDropped ?? 0) * price;
  const exposure = balance + estimatedCharge;

  if (exposure <= policy.minExposureFloor) return 0;

  const proportional = exposure / (policy.allowedCreditDeliveries + 1);
  const ceilingTerm = policy.maxOutstandingCeiling != null ? exposure - policy.maxOutstandingCeiling : 0;
  const raw = Math.min(Math.max(Math.max(proportional, ceilingTerm), 0), exposure);
  return Math.floor(raw / 10) * 10;
}

function CustomerHistorySection({ customerId }: { customerId: string }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useCustomerDeliveryHistory(customerId, open);
  const hasFilledReceivedHistory = !!data?.some((row) => (row.filledReceived ?? 0) > 0);

  return (
    <div className="border-t border-border/40 pt-3 mt-1">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground hover:text-foreground transition-colors w-full text-left"
      >
        <History className="h-3.5 w-3.5" />
        Last 6 Deliveries
        {open ? (
          <ChevronUp className="h-3.5 w-3.5 ml-auto" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 ml-auto" />
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden w-full"
          >
            <div className="mt-2 overflow-x-auto rounded-xl border border-border/40">
              {isLoading ? (
                <div className="p-3 space-y-2">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-7 w-full rounded-lg" />
                  ))}
                </div>
              ) : !data || data.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-4">
                  No previous deliveries found
                </p>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border/40 bg-muted/30">
                      <th className="text-left px-3 py-2 font-bold text-muted-foreground whitespace-nowrap">Date</th>
                      <th className="text-center px-2 py-2 font-bold text-muted-foreground">↓ Fill</th>
                      <th className="text-center px-2 py-2 font-bold text-muted-foreground">↑ Emp</th>
                      {/* Whole-column hide, not per-cell — matches the daily sheet PDF: only
                          earns its place when at least one row actually has a value. */}
                      {hasFilledReceivedHistory && (
                        <th className="text-center px-2 py-2 font-bold text-muted-foreground">↺ Fill</th>
                      )}
                      <th className="text-center px-2 py-2 font-bold text-muted-foreground whitespace-nowrap">Btl Bal</th>
                      <th className="text-right px-2 py-2 font-bold text-muted-foreground whitespace-nowrap">Amt Due</th>
                      <th className="text-right px-2 py-2 font-bold text-muted-foreground whitespace-nowrap">Received</th>
                      <th className="text-right px-3 py-2 font-bold text-muted-foreground whitespace-nowrap">Bal Due</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.map((row, i) => {
                      const amountDue = (row.filledDropped - row.filledReceived) * row.pricePerBottle;
                      const balDue = row.financialBalanceAfter;
                      // Bottle balance must always show a number — never a
                      // dash — same matchedWallet fallback as the current
                      // sheet's rows above and the daily sheet PDF.
                      const matchedWallet =
                        row.customer?.wallets?.find((w) => w.productId === row.productId) ?? row.customer?.wallets?.[0];
                      const rowBottleBalance = row.bottleBalanceAfter ?? matchedWallet?.balance ?? 0;
                      const dateStr = row.deliveredAt
                        ? new Date(row.deliveredAt).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: '2-digit' })
                        : new Date(row.dailySheet.date).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: '2-digit' });
                      return (
                        <tr key={row.id} className={cn('border-b border-border/30 last:border-0', i % 2 === 0 ? '' : 'bg-muted/10')}>
                          <td className="px-3 py-2 whitespace-nowrap font-medium">{dateStr}</td>
                          <td className="px-2 py-2 text-center font-bold text-orange-600">{row.filledDropped}</td>
                          <td className="px-2 py-2 text-center font-bold text-purple-600">{row.emptyReceived}</td>
                          {hasFilledReceivedHistory && (
                            <td className="px-2 py-2 text-center font-bold text-sky-600">{row.filledReceived}</td>
                          )}
                          <td className="px-2 py-2 text-center font-bold">
                            {rowBottleBalance}
                          </td>
                          <td className="px-2 py-2 text-right">₨{amountDue.toLocaleString()}</td>
                          <td className="px-2 py-2 text-right text-emerald-600 font-medium">₨{row.cashCollected.toLocaleString()}
                            {!!row.taxDeducted && (
                              <span className="block text-[10px] text-muted-foreground whitespace-nowrap">+ ₨{row.taxDeducted.toLocaleString()} tax</span>
                            )}
                          </td>
                          <td className={cn('px-3 py-2 text-right font-bold', balDue == null ? '' : balDue > 0 ? 'text-destructive' : 'text-emerald-600')}>
                            {balDue != null ? `₨${balDue.toLocaleString()}` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

interface DeliveryItemsListProps {
  sheetId: string;
  /** Vendor's Collection Policy config, attached to the sheet payload (Phase 1 §6.4). */
  collectionPolicy?: CollectionPolicy;
  /** Vendor's Cash Collection Policy config, attached to the sheet payload (§9.3). */
  cashCollectionPolicy?: CashCollectionPolicy;
  items: DeliveryItem[];
  paginatedItems: DeliveryItem[];
  filteredItems: DeliveryItem[];
  /** This sheet's trips — powers the trip-filter dropdown below. */
  loads: LoadTrip[];
  /** 'all' (default) or a DailySheetLoad id — narrows the queue to one trip. */
  tripFilter: string;
  onTripFilterChange: (tripId: string) => void;
  /** Customer Move/Transfer footprint — items that arrived on this sheet via a move, keyed by item id. */
  movedInByItemId: Map<string, DeliveryItemMoveLogEntry>;
  /** True on the "Moved Out" tab — every row being rendered has already left
   * this sheet, so every action (Record/Edit/Move/Select) is hidden the same
   * way it already is for a closed sheet; the row is otherwise the exact
   * same card as every other tab. */
  isMovedOutView: boolean;
  activeTab: TabKey;
  tabPage: number;
  totalPages: number;
  expandedItemId: string | null;
  /** Item awaiting scroll-into-view + highlight after a Communication Center deep link (Phase 6). */
  deepLinkItemId: string | null;
  onDeepLinkComplete: () => void;
  isClosed: boolean;
  tabCount: (tab: TabKey) => number;
  onTabChange: (tab: string) => void;
  onPageChange: (page: number) => void;
  onToggleExpand: (itemId: string | null) => void;
  onSaveLocation: (customerId: string, lat: number, lng: number, address?: string) => Promise<void>;
  /** Permission-based (`!daily_sheets:manage_edit_locks`) — gates the Edit/Request-Edit UI only. NOT the same as "is actually a driver"; see `isDriverRole`. */
  isDriver: boolean;
  /** Real role check (DRIVER/SALESMAN) — mirrors Communication Center's own `isDriver` (communications/page.tsx). Only DRIVER/SALESMAN may acknowledge an instruction, so this (not the permission-based `isDriver` above) must gate the Chats modal. */
  isDriverRole: boolean;
  canManageEditLocks: boolean;
  /** Gates the Select/Move-to-another-van/sheet UI (`daily_sheets:move_customer`). */
  canMove: boolean;
  /** Gates the per-row "Void" action (`daily_sheets:void_delivery`). */
  canVoidDelivery: boolean;
  /** Opens the Void Delivery dialog for the given item. */
  onVoidItem: (item: DeliveryItem) => void;
  /** Gates the closed-sheet per-row "Edit" action (`daily_sheets:correct`). */
  canCorrectClosedDelivery: boolean;
  /** Opens the Edit Closed-Sheet Delivery dialog for the given item. */
  onCorrectClosedItem: (item: DeliveryItem) => void;
  onUnlockEdit: (itemId: string) => void;
  unlockingItemId: string | null;
  onRequestEdit: (itemId: string) => void;
  requestingItemId: string | null;
  selectMode: boolean;
  onToggleSelectMode: () => void;
  selectedIds: Set<string>;
  onToggleSelected: (itemId: string) => void;
  onSelectAll: (itemIds: string[]) => void;
  onMoveItem: (itemId: string) => void;
  onMoveSelected: () => void;
  /** The sheet's delivery date (ISO) — used in the downloaded receipt's file name. */
  sheetDate?: string;
}

export function DeliveryItemsList({
  sheetId,
  sheetDate,
  collectionPolicy,
  cashCollectionPolicy,
  items,
  paginatedItems,
  filteredItems,
  loads,
  tripFilter,
  onTripFilterChange,
  movedInByItemId,
  isMovedOutView,
  activeTab,
  tabPage,
  totalPages,
  expandedItemId,
  deepLinkItemId,
  onDeepLinkComplete,
  isClosed,
  tabCount,
  onTabChange,
  onPageChange,
  onToggleExpand,
  onSaveLocation,
  isDriver,
  isDriverRole,
  canManageEditLocks,
  canMove,
  canVoidDelivery,
  onVoidItem,
  canCorrectClosedDelivery,
  onCorrectClosedItem,
  onUnlockEdit,
  unlockingItemId,
  onRequestEdit,
  requestingItemId,
  selectMode,
  onToggleSelectMode,
  selectedIds,
  onToggleSelected,
  onSelectAll,
  onMoveItem,
  onMoveSelected,
}: DeliveryItemsListProps) {
  const [savingLocationItemId, setSavingLocationItemId] = useState<string | null>(null);
  const [viewPhotoItemId, setViewPhotoItemId] = useState<string | null>(null);
  const [downloadingReceiptId, setDownloadingReceiptId] = useState<string | null>(null);
  const [resendingReceiptId, setResendingReceiptId] = useState<string | null>(null);
  const [chatItem, setChatItem] = useState<DeliveryItem | null>(null);
  const [historyItem, setHistoryItem] = useState<DeliveryItem | null>(null);
  const [flagItem, setFlagItem] = useState<DeliveryItem | null>(null);
  const itemRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const openReceiptPrint = useReceiptPrintStore((s) => s.openReceipt);
  const openPrinterSetup = useReceiptPrintStore((s) => s.openSetup);

  // Deep-link scroll + highlight (Phase 6). The row container is mounted for
  // every item in `paginatedItems` regardless of expanded state, so once
  // sheet-detail.tsx's locate effect has switched to the right tab/page, the
  // target row's ref is already attached on this same render — no need to
  // wait for the AnimatePresence expand transition, which only animates the
  // inner detail panel, not the row itself.
  useEffect(() => {
    if (!deepLinkItemId) return;
    const el = itemRefs.current[deepLinkItemId];
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    // The conversation now lives in the Chats modal (not inline), so a
    // reverse deep link from the Communication Center must open it directly
    // rather than just expanding the row.
    const target = paginatedItems.find((i) => i.id === deepLinkItemId);
    if (target) setChatItem(target);
    const timer = setTimeout(() => onDeepLinkComplete(), 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkItemId]);

  const handleDownloadReceipt = async (item: DeliveryItem) => {
    setDownloadingReceiptId(item.id);
    try {
      const res = await dailySheetsApi.downloadReceipt(item.id);
      const blob = res.data as Blob;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      // e.g. "L3521-2026-11-27.pdf" — the delivery date, same as printed on the receipt.
      a.download = `${[item.customer?.customerCode ?? item.id, sheetDate?.slice(0, 10)].filter(Boolean).join('-')}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error('Receipt not available for this delivery');
    } finally {
      setDownloadingReceiptId(null);
    }
  };

  // Re-push the same WhatsApp PDF receipt — works for any completed delivery
  // regardless of date (backend replays that delivery's own frozen figures,
  // never today's live balance), so resending an old date's receipt is safe.
  const handleResendReceipt = async (item: DeliveryItem) => {
    setResendingReceiptId(item.id);
    try {
      await dailySheetsApi.resendReceipt(item.id);
      toast.success(`Receipt sent to ${item.customer?.name ?? 'customer'} on WhatsApp`);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to resend receipt');
    } finally {
      setResendingReceiptId(null);
    }
  };

  const handleGpsCapture = (item: DeliveryItem) => {
    if (!navigator.geolocation) {
      toast.error('Geolocation is not supported by your browser');
      return;
    }
    setSavingLocationItemId(item.id);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const address = await reverseGeocode(pos.coords.latitude, pos.coords.longitude);
          await onSaveLocation(item.customerId, pos.coords.latitude, pos.coords.longitude, address || undefined);
          toast.success('Location saved');
        } catch {
          // error toast handled by mutation
        } finally {
          setSavingLocationItemId(null);
        }
      },
      (err) => {
        setSavingLocationItemId(null);
        if (err.code === GeolocationPositionError.PERMISSION_DENIED) {
          toast.error('Location access denied. Please allow location in your browser settings.');
        } else {
          toast.error('Could not get your current location');
        }
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  // Moved Out tab rows have already left this sheet — same "no actions"
  // treatment as a closed sheet, everywhere isClosed already gates a button.
  const rowsLocked = isClosed || isMovedOutView;

  const eligibleForMoveCount = items.filter((i) => MOVE_ELIGIBLE_STATUSES.includes(i.status)).length;
  const canBulkMove = canMove && !rowsLocked && eligibleForMoveCount > 0;

  // Select All operates over `filteredItems` (current search + tab, all pages) —
  // not just the current page's paginatedItems — so a driver on the Pending tab
  // with 20 customers spread across 2 pages can select all of them in one click.
  const eligibleFilteredIds = filteredItems
    .filter((i) => MOVE_ELIGIBLE_STATUSES.includes(i.status))
    .map((i) => i.id);
  const allFilteredSelected =
    eligibleFilteredIds.length > 0 && eligibleFilteredIds.every((id) => selectedIds.has(id));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-black flex items-center gap-2">
          <ClipboardList className="h-5 w-5 text-primary" />
          Delivery Queue
        </h3>
        <div className="flex items-center gap-3">
          <p className="text-xs text-muted-foreground font-medium">
            {items.filter((i) => i.status !== 'PENDING' && i.status !== 'VOIDED').length}{' '}
            / {items.filter((i) => i.status !== 'VOIDED').length} done
          </p>
          {/* Trip filter — disabled with a single trip (nothing to disambiguate,
              "All" and that one trip show the same set); once a second trip
              starts, switching it narrows the queue to just that trip's
              deliveries (via dailySheetLoadId, see sheet-detail.tsx's
              tripFilteredItems). Hidden entirely before any trip exists. */}
          {loads.length > 0 && (
            <Select
              value={tripFilter}
              onValueChange={onTripFilterChange}
              disabled={loads.length <= 1}
            >
              <SelectTrigger className="h-8 w-[130px] rounded-full text-xs font-bold">
                <SelectValue placeholder="All Trips" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Trips</SelectItem>
                {loads.map((trip) => (
                  <SelectItem key={trip.id} value={trip.id}>Trip {trip.tripNumber}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Button
            size="sm"
            variant="outline"
            className="rounded-full font-bold text-xs h-8 gap-1.5"
            onClick={openPrinterSetup}
            aria-label="Printer setup"
          >
            <Printer className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Printer</span>
          </Button>
          {canBulkMove && selectMode && eligibleFilteredIds.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="rounded-full font-bold text-xs h-8 gap-1.5"
              onClick={() => onSelectAll(allFilteredSelected ? [] : eligibleFilteredIds)}
            >
              <CheckSquare className="h-3.5 w-3.5" />
              {allFilteredSelected ? 'Deselect All' : `Select All (${eligibleFilteredIds.length})`}
            </Button>
          )}
          {canBulkMove && (
            <Button
              size="sm"
              variant={selectMode ? 'default' : 'outline'}
              className="rounded-full font-bold text-xs h-8 gap-1.5"
              onClick={onToggleSelectMode}
            >
              <CheckSquare className="h-3.5 w-3.5" />
              {selectMode ? 'Cancel Select' : 'Select'}
            </Button>
          )}
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={onTabChange}>
        {/* Needs Ack / Moved Out / Voided only take a slot when this sheet actually
            has any — most sheets never do, so a permanent always-empty extra tab
            would just be clutter. */}
        {(() => {
          const extraTabs =
            (tabCount('needs_ack') > 0 ? 1 : 0) +
            (tabCount('moved_out') > 0 ? 1 : 0) +
            (tabCount('voided') > 0 ? 1 : 0);
          const gridColsClass =
            extraTabs === 3 ? 'grid-cols-7' : extraTabs === 2 ? 'grid-cols-6' : extraTabs === 1 ? 'grid-cols-5' : 'grid-cols-4';
          return (
            <TabsList className={cn('w-full grid h-10', gridColsClass)}>
              <TabsTrigger value="all" className="text-xs font-bold">
                All <span className="ml-1 text-[10px] opacity-60">({tabCount('all')})</span>
              </TabsTrigger>
              <TabsTrigger value="pending" className="text-xs font-bold">
                Pending <span className="ml-1 text-[10px] opacity-60">({tabCount('pending')})</span>
              </TabsTrigger>
              <TabsTrigger value="completed" className="text-xs font-bold">
                Done <span className="ml-1 text-[10px] opacity-60">({tabCount('completed')})</span>
              </TabsTrigger>
              <TabsTrigger value="issues" className="text-xs font-bold">
                Issues <span className="ml-1 text-[10px] opacity-60">({tabCount('issues')})</span>
              </TabsTrigger>
              {tabCount('needs_ack') > 0 && (
                <TabsTrigger value="needs_ack" className="text-xs font-bold">
                  Needs Ack <span className="ml-1 text-[10px] opacity-60">({tabCount('needs_ack')})</span>
                </TabsTrigger>
              )}
              {tabCount('moved_out') > 0 && (
                <TabsTrigger value="moved_out" className="text-xs font-bold">
                  Moved Out <span className="ml-1 text-[10px] opacity-60">({tabCount('moved_out')})</span>
                </TabsTrigger>
              )}
              {tabCount('voided') > 0 && (
                <TabsTrigger value="voided" className="text-xs font-bold">
                  Voided <span className="ml-1 text-[10px] opacity-60">({tabCount('voided')})</span>
                </TabsTrigger>
              )}
            </TabsList>
          );
        })()}
      </Tabs>

      <div className="grid gap-2">
        {paginatedItems.length === 0 ? (
          <Card className="border-dashed border-2 border-border/40">
            <CardContent className="p-8 text-center text-sm text-muted-foreground font-medium">
              No items in this category.
            </CardContent>
          </Card>
        ) : (
          paginatedItems.map((item, idx) => {
            const isExpanded = expandedItemId === item.id;
            // A voided stop is struck from the operational record — every mutating
            // affordance (Record/Edit/unlock/request-edit/Move/receipt/notes) is
            // suppressed; only expand + view-history stay.
            const isVoided = item.status === 'VOIDED';
            const customer = item.customer;
            const matchedWallet = customer?.wallets?.find((w) => w.productId === item.productId) ?? customer?.wallets?.[0];
            const walletBalance = matchedWallet?.balance ?? 0;
            const hasActiveEditUnlock =
              !!item.editUnlockExpiresAt && new Date(item.editUnlockExpiresAt) > new Date();
            // Customer Move/Transfer footprint (destination side) — this item
            // arrived on this sheet via moveDeliveryItems() rather than being
            // generated on the schedule.
            const movedInLog = movedInByItemId.get(item.id);

            // Delivery gate keys on requiresAck instruction messages only —
            // casual conversation replies never block recording (Communication
            // Center §9). messageCount/pendingAckCount are the lightweight
            // summary the sheet payload carries (Phase 7) — the full message
            // list itself lives behind ConversationThread's own fetch.
            const messageCount = item.messageCount ?? 0;
            const pendingAckCount = item.pendingAckCount ?? 0;
            const allAcksCleared = pendingAckCount === 0;

            // Whether the inline record/edit form may be shown for this item.
            const canRecord =
              !rowsLocked &&
              !isVoided &&
              allAcksCleared &&
              (item.status === 'PENDING' || !isDriver || hasActiveEditUnlock);

            // Void is explicitly allowed on a CLOSED sheet (locked decision #2 —
            // backend + dialog + tests all support it), so it must NOT be gated
            // behind rowsLocked (= isClosed || isMovedOutView). Only the
            // moved-out mirror view and the item's own status/voided state gate
            // it. Edit / unlock / request-edit stay `!rowsLocked`.
            const canVoidThisItem =
              canVoidDelivery && !isMovedOutView && !isVoided && VOIDABLE_STATUSES.includes(item.status);

            // Edit Closed-Sheet Delivery — the closed-sheet exception to the
            // `!rowsLocked` edit gate (same as how Void shows on closed sheets).
            // Only recorded deliveries with figures + ledger rows are correctable.
            const canCorrectThisClosedItem =
              canCorrectClosedDelivery &&
              isClosed &&
              !isVoided &&
              (item.status === 'COMPLETED' || item.status === 'EMPTY_ONLY');

            const isEligibleForMove = MOVE_ELIGIBLE_STATUSES.includes(item.status);
            const isSelected = selectedIds.has(item.id);
            const isDeepLinkTarget = item.id === deepLinkItemId;

            // Cash Collection Policy multi-item guidance (§8.3, v1 review R3):
            // when a customer has multiple products on this sheet, the warning
            // card tells the driver to enter cash on the first one they record —
            // splitting cash across items still works, but is easy to get wrong.
            const hasOtherUnrecordedItemsForCustomer = items.some(
              (other) => other.id !== item.id && other.customerId === item.customerId && other.status === 'PENDING',
            );

            return (
              <motion.div
                key={item.id}
                ref={(el: HTMLDivElement | null) => { itemRefs.current[item.id] = el; }}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: idx * 0.03 }}
                className="min-w-0 w-full"
              >
                <Card
                  className={cn(
                    'overflow-hidden border-border/50 transition-all',
                    item.status !== 'PENDING' ? 'bg-muted/30' : 'bg-card/50',
                    isVoided && 'opacity-60',
                    isExpanded ? 'border-primary/30 shadow-sm' : 'hover:border-primary/20',
                    selectMode && !isEligibleForMove && 'opacity-40',
                    selectMode && isEligibleForMove && isSelected && 'border-primary/50 ring-1 ring-primary/40',
                    isDeepLinkTarget && 'ring-2 ring-primary ring-offset-2 ring-offset-background animate-pulse',
                  )}
                  style={flagRowStripeStyle(customer?.flags)}
                >
                  <CardContent
                    className={cn('p-4 sm:p-5', (!selectMode || isEligibleForMove) && 'cursor-pointer')}
                    onClick={() => {
                      if (selectMode) {
                        if (isEligibleForMove) onToggleSelected(item.id);
                        return;
                      }
                      onToggleExpand(isExpanded ? null : item.id);
                    }}
                  >
                    <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
                      <div className="flex items-center gap-3 flex-1 min-w-0">
                        <div className={cn(
                          'h-9 w-9 rounded-full flex items-center justify-center shrink-0 font-black text-sm transition-colors',
                          selectMode && isEligibleForMove && isSelected
                            ? 'bg-primary text-primary-foreground'
                            : selectMode && isEligibleForMove
                              ? 'bg-accent ring-2 ring-primary/30'
                              : 'bg-accent',
                        )}>
                          {selectMode && isEligibleForMove && isSelected ? <Check className="h-4 w-4" /> : item.sequence}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Link
                              href={`/dashboard/customers/${item.customerId}`}
                              onClick={(e) => e.stopPropagation()}
                              className="font-bold text-sm truncate hover:underline hover:text-primary transition-colors"
                            >
                              {customer?.name}
                            </Link>
                            <Badge variant="outline" className="text-[9px] font-mono px-1.5">{customer?.customerCode}</Badge>
                            {customer?.paymentType && (
                              <Badge
                                variant={customer.paymentType === 'MONTHLY' ? 'info' : 'success'}
                                className="text-[9px] px-1.5"
                              >
                                {customer.paymentType === 'MONTHLY' ? 'Monthly' : 'Cash'}
                              </Badge>
                            )}
                            <CustomerFlagIcons flags={customer?.flags} />
                          </div>
                          <p className="text-xs text-muted-foreground truncate flex items-center gap-1 mt-0.5">
                            <MapPin className="h-2.5 w-2.5 shrink-0" />
                            {customer?.address}
                            {customer?.floor ? ` · ${customer.floor}` : ''}
                          </p>
                          {item.moveInfo && (
                            <p className="text-[11px] text-purple-600 dark:text-purple-400 font-medium flex items-center gap-1 mt-0.5">
                              <ArrowRightLeft className="h-2.5 w-2.5 shrink-0" />
                              Moved to Van {item.moveInfo.otherSheet.van?.plateNumber ?? '—'} ·{' '}
                              {new Date(item.moveInfo.otherSheet.date).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}
                              {' · by '}{item.moveInfo.movedBy.name}
                            </p>
                          )}
                          {isVoided && (
                            <p
                              className="text-[11px] text-muted-foreground font-medium flex items-center gap-1 mt-0.5"
                              title={item.voidNote ?? undefined}
                            >
                              <Ban className="h-2.5 w-2.5 shrink-0" />
                              Voided by {item.voidedBy?.name ?? '—'} · {formatVoidReason(item.voidReason)}
                            </p>
                          )}
                          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                            {(() => {
                              const isMonthly = customer?.paymentType === 'MONTHLY';
                              const financialValue = isMonthly
                                ? (customer?.previousMonthOutstanding ?? 0)
                                : (customer?.financialBalance ?? 0);
                              return (
                                <span className={cn(
                                  'text-sm font-black px-2.5 py-1 rounded-lg leading-none border',
                                  financialValue > 0
                                    ? 'bg-destructive/15 text-destructive border-destructive/30'
                                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
                                )}>
                                  {isMonthly ? 'Outstanding ' : 'Due '}₨{financialValue.toLocaleString()}
                                </span>
                              );
                            })()}
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 text-sm font-black px-2.5 py-1 rounded-lg leading-none border',
                                walletBalance > 0
                                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30'
                                  : 'bg-muted text-muted-foreground border-border/50',
                              )}
                              title="Bottle balance (empties held by customer)"
                            >
                              <Droplet className="h-3 w-3 shrink-0" />
                              {walletBalance.toLocaleString()}
                            </span>
                            <span
                              className="inline-flex items-center gap-1 text-sm font-bold px-2.5 py-1 rounded-lg leading-none border border-border/50 bg-muted text-muted-foreground"
                              title="Last delivery that dropped filled bottles"
                            >
                              <CalendarClock className="h-3 w-3 shrink-0" />
                              {item.lastFilledDeliveryAt
                                ? new Date(item.lastFilledDeliveryAt).toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: '2-digit' })
                                : '—'}
                            </span>
                            {(() => {
                              const estimate = estimateCashCollectAmount(item, cashCollectionPolicy);
                              return estimate > 0 ? (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full leading-none bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                                  Collect ~₨{estimate.toLocaleString()}
                                </span>
                              ) : null;
                            })()}
                            {customer?.consumptionRate != null && (
                              <span
                                className={cn(
                                  'text-[9px] font-bold',
                                  customer.consumptionRate >= 80
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-destructive',
                                )}
                                title={`Stock turnover: avg bottles dropped per visit ÷ bottles held (last ${customer.consumptionSampleSize ?? 0} visit${(customer.consumptionSampleSize ?? 0) === 1 ? '' : 's'}, incl. empty-only & customer-not-home). Low = bottles locked at customer.`}
                              >
                                {customer.consumptionRate}%
                              </span>
                            )}
                            {item.status !== 'PENDING' && item.filledDropped > 0 && (
                              <span className={cn('text-[9px] font-bold px-1.5 py-0.5 rounded-full leading-none bg-orange-500/15 text-orange-700 dark:text-orange-400', isVoided && 'line-through')}>
                                ↓{item.filledDropped}
                              </span>
                            )}
                            {item.status !== 'PENDING' && item.emptyReceived > 0 && (
                              <span className={cn('text-[9px] font-bold px-1.5 py-0.5 rounded-full leading-none bg-purple-500/15 text-purple-700 dark:text-purple-400', isVoided && 'line-through')}>
                                ↑{item.emptyReceived}
                              </span>
                            )}
                            {item.status !== 'PENDING' && item.filledReceived > 0 && (
                              <span className={cn('text-[9px] font-bold px-1.5 py-0.5 rounded-full leading-none bg-sky-500/15 text-sky-700 dark:text-sky-400', isVoided && 'line-through')}>
                                ↺{item.filledReceived}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className={cn('flex items-center gap-2 flex-wrap w-full sm:w-auto sm:shrink-0', selectMode && 'hidden')}>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setFlagItem(item); }}
                          className="flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-muted text-muted-foreground hover:bg-accent transition-colors"
                        >
                          <Flag className="h-2.5 w-2.5" />
                          Flags{customer?.flags?.length ? ` (${customer.flags.length})` : ''}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setChatItem(item); }}
                          className={cn(
                            'flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full transition-colors',
                            pendingAckCount > 0
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400 hover:bg-amber-500/25'
                              : messageCount > 0
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/25'
                                : 'bg-muted text-muted-foreground hover:bg-accent',
                          )}
                        >
                          <StickyNote className="h-2.5 w-2.5" />
                          {pendingAckCount > 0
                            ? `${pendingAckCount} Pending ⚠`
                            : messageCount > 0
                              ? `${messageCount} Msg${messageCount > 1 ? 's' : ''} ✓`
                              : 'Chats'}
                        </button>
                        <StatusBadge status={item.status} />
                        {item.isCorrection && (
                          <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-900/30 dark:text-amber-400">
                            CORRECTION
                          </span>
                        )}
                        {!item.isCorrection && item.deliveryType === 'ON_DEMAND' && !item.sourceOrderId && (
                          <span className="inline-flex items-center rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold text-blue-800 dark:bg-blue-900/30 dark:text-blue-400">
                            AD-HOC
                          </span>
                        )}
                        {movedInLog && (
                          <span
                            title={`Moved in from Van ${movedInLog.otherSheet.van?.plateNumber ?? '—'} (${new Date(movedInLog.otherSheet.date).toLocaleDateString('en-PK', { day: 'numeric', month: 'short' })}) by ${movedInLog.movedBy.name}${movedInLog.reason ? ` - ${moveReasonLabel(movedInLog.reason)}` : ''}`}
                            className="inline-flex items-center rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-bold text-purple-800 dark:bg-purple-900/30 dark:text-purple-400"
                          >
                            MOVED IN
                          </span>
                        )}
                        {item.moveInfo && (
                          <span className="inline-flex items-center rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800 dark:bg-rose-900/30 dark:text-rose-400">
                            MOVED OUT
                          </span>
                        )}
                        {!!item.editCount && (
                          <button
                            type="button"
                            title={item.lastEditedAt ? `Last edited ${new Date(item.lastEditedAt).toLocaleString()} — click for history` : 'Click for edit history'}
                            onClick={(e) => { e.stopPropagation(); setHistoryItem(item); }}
                            className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold text-violet-800 dark:bg-violet-900/30 dark:text-violet-400 hover:opacity-80 transition-opacity"
                          >
                            <History className="h-2.5 w-2.5" />
                            EDITED{item.editCount > 1 ? ` ×${item.editCount}` : ''}
                          </button>
                        )}
                        {item.whatsappSentAt ? (
                          <div
                            title={`WhatsApp sent at ${new Date(item.whatsappSentAt).toLocaleTimeString()}`}
                            className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          >
                            <MessageSquare className="h-3 w-3" />
                            <span className="text-[9px] font-bold">WA</span>
                          </div>
                        ) : (item.whatsappStatus === 'FAILED' || item.whatsappStatus === 'SKIPPED') && (
                          <div
                            title={item.whatsappError ?? (item.whatsappStatus === 'SKIPPED' ? 'WhatsApp is disabled for this notification type' : 'WhatsApp send failed')}
                            className="flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-destructive/15 text-destructive"
                          >
                            <MessageSquare className="h-3 w-3" />
                            <span className="text-[9px] font-bold">WA ✕</span>
                          </div>
                        )}
                        {!rowsLocked && item.status === 'PENDING' && (
                          <Button
                            size="sm"
                            variant="default"
                            className="rounded-full font-bold text-xs h-8 sm:h-10 px-3 sm:px-4 sm:min-w-[72px]"
                            onClick={(e) => { e.stopPropagation(); onToggleExpand(isExpanded ? null : item.id); }}
                          >
                            {isExpanded ? 'Close' : 'Record'}
                          </Button>
                        )}
                        {!rowsLocked && !isVoided && item.status !== 'PENDING' && (
                          <div className="flex items-center gap-1">
                            {isDriver ? (
                              hasActiveEditUnlock ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="rounded-full font-bold text-xs h-10 px-4 border-amber-500/50 text-amber-600 dark:text-amber-400"
                                  onClick={(e) => { e.stopPropagation(); onToggleExpand(isExpanded ? null : item.id); }}
                                >
                                  Edit
                                </Button>
                              ) : item.editRequestedAt ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="rounded-full font-bold text-xs h-10 px-4 opacity-60 cursor-not-allowed border-blue-500/40 text-blue-500"
                                  disabled
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <Send className="h-3 w-3 mr-1" />
                                  Requested
                                </Button>
                              ) : (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="rounded-full font-bold text-xs h-10 px-4 border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
                                  disabled={requestingItemId === item.id}
                                  onClick={(e) => { e.stopPropagation(); onRequestEdit(item.id); }}
                                >
                                  {requestingItemId === item.id ? (
                                    <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                                  ) : (
                                    <Lock className="h-3 w-3 mr-1" />
                                  )}
                                  Request Edit
                                </Button>
                              )
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                className="rounded-full font-bold text-xs h-10 px-4"
                                onClick={(e) => { e.stopPropagation(); onToggleExpand(isExpanded ? null : item.id); }}
                              >
                                Edit
                              </Button>
                            )}
                            {canManageEditLocks && (
                              <button
                                className={cn(
                                  'h-8 w-8 rounded-full flex items-center justify-center transition-colors relative',
                                  item.editRequestedAt && !hasActiveEditUnlock
                                    ? 'text-amber-600 bg-amber-500/15 hover:bg-amber-500/25'
                                    : 'text-muted-foreground hover:text-amber-600 hover:bg-amber-500/10',
                                )}
                                title={item.editRequestedAt && !hasActiveEditUnlock ? 'Driver requested edit — click to unlock' : 'Unlock edit for driver'}
                                disabled={unlockingItemId === item.id}
                                onClick={(e) => { e.stopPropagation(); onUnlockEdit(item.id); }}
                              >
                                {unlockingItemId === item.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <>
                                    <Unlock className="h-3.5 w-3.5" />
                                    {item.editRequestedAt && !hasActiveEditUnlock && (
                                      <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-amber-500 animate-pulse" />
                                    )}
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        )}
                        {canMove && !rowsLocked && isEligibleForMove && (
                          <button
                            className="h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                            title="Move to another van/sheet"
                            onClick={(e) => { e.stopPropagation(); onMoveItem(item.id); }}
                          >
                            <Truck className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {canCorrectThisClosedItem && (
                          <button
                            className="h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                            title="Correct this delivery's figures"
                            onClick={(e) => { e.stopPropagation(); onCorrectClosedItem(item); }}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {canVoidThisItem && (
                          <button
                            className="h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                            title="Void this delivery"
                            onClick={(e) => { e.stopPropagation(); onVoidItem(item); }}
                          >
                            <Ban className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          className="h-8 w-8 rounded-full flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                          onClick={(e) => { e.stopPropagation(); onToggleExpand(isExpanded ? null : item.id); }}
                        >
                          {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  </CardContent>

                  <AnimatePresence>
                    {isExpanded && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2 }}
                        className="overflow-hidden w-full"
                      >
                        <div className="border-t border-border/50 bg-accent/10 p-4 sm:p-5 space-y-4">
                          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                            <div className="rounded-xl bg-background/70 border border-border/40 px-3 py-2">
                              <p className="text-[9px] font-bold uppercase text-muted-foreground">Bottle Wallet</p>
                              <p className="text-base font-black mt-0.5">{walletBalance} btl</p>
                            </div>
                            {(() => {
                              const isMonthly = customer?.paymentType === 'MONTHLY';
                              const financialLabel = isMonthly ? 'Prev. Month Outstanding' : 'Balance Due';
                              const financialValue = isMonthly
                                ? (customer?.previousMonthOutstanding ?? 0)
                                : (customer?.financialBalance ?? 0);
                              return (
                                <div className="rounded-xl bg-background/70 border border-border/40 px-3 py-2">
                                  <p className="text-[9px] font-bold uppercase text-muted-foreground">{financialLabel}</p>
                                  <p className={cn('text-base font-black mt-0.5', financialValue > 0 ? 'text-destructive' : 'text-emerald-600')}>
                                    ₨{financialValue.toLocaleString()}
                                  </p>
                                </div>
                              );
                            })()}
                            <div className="rounded-xl bg-background/70 border border-border/40 px-3 py-2">
                              <p className="text-[9px] font-bold uppercase text-muted-foreground">Payment</p>
                              <p className="text-base font-black mt-0.5">{customer?.paymentType ?? '—'}</p>
                            </div>
                            <div className="rounded-xl bg-background/70 border border-border/40 px-3 py-2">
                              <p className="text-[9px] font-bold uppercase text-muted-foreground">Phone</p>
                              <p className="text-sm font-black mt-0.5 truncate">{customer?.phoneNumber ?? '—'}</p>
                            </div>
                            {(() => {
                              const customEntry = customer?.customPrices?.find((cp) => cp.productId === item.productId);
                              const basePrice = item.product?.basePrice;
                              const rate = customEntry?.customPrice ?? basePrice;
                              const isCustom = !!customEntry;
                              return (
                                <div className={cn(
                                  'rounded-xl border px-3 py-2',
                                  isCustom
                                    ? 'bg-amber-500/10 border-amber-500/30'
                                    : 'bg-background/70 border-border/40'
                                )}>
                                  <p className={cn('text-[9px] font-bold uppercase', isCustom ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground')}>
                                    {isCustom ? 'Custom Rate' : 'Rate'}
                                  </p>
                                  <p className={cn('text-base font-black mt-0.5', isCustom && 'text-amber-600 dark:text-amber-400')}>
                                    {rate != null ? `₨${rate.toLocaleString()}` : '—'}
                                  </p>
                                </div>
                              );
                            })()}
                          </div>

                          {(customer?.floor || customer?.nearbyLandmark || customer?.deliveryInstructions) && (
                            <div className="rounded-xl bg-background/70 border border-border/40 p-3 space-y-1">
                              {customer?.floor && (
                                <p className="text-xs text-muted-foreground">
                                  <span className="font-bold">Floor:</span> {customer.floor}
                                </p>
                              )}
                              {customer?.nearbyLandmark && (
                                <p className="text-xs text-muted-foreground">
                                  <span className="font-bold">Landmark:</span> {customer.nearbyLandmark}
                                </p>
                              )}
                              {customer?.deliveryInstructions && (
                                <p className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                                  <span className="font-bold">Note:</span> {customer.deliveryInstructions}
                                </p>
                              )}
                            </div>
                          )}

                          <div className="flex gap-2 flex-wrap">
                            {customer?.phoneNumber && (
                              <a href={`tel:${customer.phoneNumber}`}>
                                <Button size="sm" variant="outline" className="rounded-full font-bold gap-1.5 text-xs h-8">
                                  <Phone className="h-3.5 w-3.5" />
                                  Call
                                </Button>
                              </a>
                            )}
                            {customer?.phoneNumber && (
                              <a
                                href={`https://wa.me/${formatPhone(customer.phoneNumber)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <Button size="sm" variant="outline" className="rounded-full font-bold gap-1.5 text-xs h-8 text-emerald-600 border-emerald-500/30 hover:bg-emerald-500/10">
                                  <MessageCircle className="h-3.5 w-3.5" />
                                  WhatsApp
                                </Button>
                              </a>
                            )}
                            {customer?.latitude && customer?.longitude && (
                              <a
                                href={`https://maps.google.com/?q=${customer.latitude},${customer.longitude}`}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <Button size="sm" variant="outline" className="rounded-full font-bold gap-1.5 text-xs h-8 text-blue-600 border-blue-500/30 hover:bg-blue-500/10">
                                  <Navigation className="h-3.5 w-3.5" />
                                  Map
                                </Button>
                              </a>
                            )}
                            {item.status === 'COMPLETED' && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="rounded-full font-bold gap-1.5 text-xs h-8 text-indigo-600 border-indigo-500/30 hover:bg-indigo-500/10"
                                disabled={downloadingReceiptId === item.id}
                                onClick={(e) => { e.stopPropagation(); handleDownloadReceipt(item); }}
                              >
                                {downloadingReceiptId === item.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Download className="h-3.5 w-3.5" />
                                )}
                                Receipt
                              </Button>
                            )}
                            {item.status === 'COMPLETED' && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="rounded-full font-bold gap-1.5 text-xs h-8 text-indigo-600 border-indigo-500/30 hover:bg-indigo-500/10"
                                onClick={(e) => { e.stopPropagation(); openReceiptPrint(item.id); }}
                              >
                                <Printer className="h-3.5 w-3.5" />
                                Print Receipt
                              </Button>
                            )}
                            {item.status === 'COMPLETED' && customer?.phoneNumber && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="rounded-full font-bold gap-1.5 text-xs h-8 text-emerald-600 border-emerald-500/30 hover:bg-emerald-500/10"
                                disabled={resendingReceiptId === item.id}
                                onClick={(e) => { e.stopPropagation(); handleResendReceipt(item); }}
                              >
                                {resendingReceiptId === item.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Send className="h-3.5 w-3.5" />
                                )}
                                Resend Receipt
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="outline"
                              className={cn(
                                'rounded-full font-bold gap-1.5 text-xs h-8',
                                customer?.latitude && customer?.longitude
                                  ? 'text-orange-600 border-orange-500/30 hover:bg-orange-500/10'
                                  : 'text-emerald-600 border-emerald-500/30 hover:bg-emerald-500/10',
                              )}
                              disabled={savingLocationItemId === item.id}
                              onClick={() => handleGpsCapture(item)}
                            >
                              <LocateFixed className="h-3.5 w-3.5" />
                              {savingLocationItemId === item.id
                                ? 'Saving…'
                                : customer?.latitude && customer?.longitude
                                  ? 'Change Location'
                                  : 'Add Location'}
                            </Button>
                          </div>

                          {item.failureCategory && (
                            <div className="flex items-start justify-between gap-2 text-xs bg-destructive/5 rounded-xl px-3 py-2 border border-destructive/20">
                              <div className="flex items-start gap-2">
                                <AlertCircle className="h-3.5 w-3.5 text-destructive shrink-0 mt-0.5" />
                                <div>
                                  <span className="font-bold text-destructive">{formatCategory(item.failureCategory)}</span>
                                  {item.reason && <span className="text-muted-foreground"> · {item.reason}</span>}
                                </div>
                              </div>
                              {item.photoKey && (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); setViewPhotoItemId(item.id); }}
                                  className="flex items-center gap-1 shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full bg-destructive/15 text-destructive hover:bg-destructive/25 transition-colors"
                                >
                                  <Camera className="h-3.5 w-3.5" />
                                  View Photo
                                </button>
                              )}
                            </div>
                          )}
                          {!!item.damageCases?.length && (
                            <div className="space-y-1.5">
                              {item.damageCases.map((dc) => (
                                <div
                                  key={dc.id}
                                  className="flex items-start justify-between gap-2 text-xs bg-amber-500/5 rounded-xl px-3 py-2 border border-amber-500/20"
                                >
                                  <div className="flex items-start gap-2">
                                    <ShieldAlert className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                                    <div>
                                      <span className="font-bold text-amber-700 dark:text-amber-400">
                                        {dc.caseType === 'DAMAGE' ? 'Bottle Damaged' : 'Bottle Not Given'} · {dc.bottleCount} btl
                                      </span>
                                      {dc.description && <span className="text-muted-foreground"> · {dc.description}</span>}
                                      {formatLossReason(dc.lossReason) && (
                                        <span className="text-muted-foreground"> · {formatLossReason(dc.lossReason)}</span>
                                      )}
                                    </div>
                                  </div>
                                  <span className="shrink-0 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-400">
                                    {DAMAGE_CASE_STATUS_LABELS[dc.status] ?? dc.status}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                          {!item.failureCategory && item.reason && (
                            <p className="text-xs text-muted-foreground bg-background/70 rounded-xl px-3 py-2 border border-border/40">
                              <span className="font-bold">Note:</span> {item.reason}
                            </p>
                          )}
                          {item.deliveredAt && (item.status === 'COMPLETED' || item.status === 'EMPTY_ONLY') && (
                            <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                              <span className="font-bold">Delivered at:</span>
                              {new Date(item.deliveredAt).toLocaleTimeString('en-US', {
                                hour: 'numeric',
                                minute: '2-digit',
                                hour12: true,
                              })}
                            </p>
                          )}
                          {/* Failed visits have no deliveredAt but still happened at a point on
                              the route — recordedAt is when the driver logged the outcome, and
                              what the queue now time-sorts on. */}
                          {!item.deliveredAt && item.recordedAt && (item.status === 'NOT_AVAILABLE' || item.status === 'RESCHEDULED') && (
                            <p className="text-[11px] text-muted-foreground flex items-center gap-1">
                              <span className="font-bold">Attempted at:</span>
                              {new Date(item.recordedAt).toLocaleTimeString('en-US', {
                                hour: 'numeric',
                                minute: '2-digit',
                                hour12: true,
                              })}
                            </p>
                          )}
                          {item.editUnlockExpiresAt &&
                            new Date(item.editUnlockExpiresAt) > new Date() && (
                              <p className="text-[11px] font-bold text-amber-600 dark:text-amber-400 flex items-center gap-1">
                                <Unlock className="h-3 w-3" />
                                Edit unlocked · expires{' '}
                                {new Date(item.editUnlockExpiresAt).toLocaleTimeString('en-US', {
                                  hour: 'numeric',
                                  minute: '2-digit',
                                  hour12: true,
                                })}
                              </p>
                            )}
                          {/* Communication Center: full thread lives in the Chats modal (triggered by the
                              row badge/button above); this stays inline for EVERY role (not just the driver)
                              because the `allAcksCleared` gate above blocks the form for everyone — without
                              this banner, a non-driver viewer would see the form silently disappear with no
                              explanation, since they can no longer see the thread inline to infer why. */}
                          {pendingAckCount > 0 && (
                            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex items-start gap-3">
                              <StickyNote className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-black text-amber-700 dark:text-amber-400">Read Before Delivering</p>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {isDriverRole
                                    ? `Acknowledge ${pendingAckCount === 1 ? 'the instruction' : `all ${pendingAckCount} instructions`} in Chats to unlock the delivery form.`
                                    : `Waiting on the driver to acknowledge ${pendingAckCount === 1 ? 'an instruction' : `${pendingAckCount} instructions`} in Chats before this can be recorded.`}
                                </p>
                              </div>
                              <Button
                                size="sm"
                                variant="outline"
                                className="rounded-full font-bold text-xs h-8 shrink-0 border-amber-500/50 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
                                onClick={(e) => { e.stopPropagation(); setChatItem(item); }}
                              >
                                Open Chat
                              </Button>
                            </div>
                          )}

                          {canRecord ? (
                            <DeliveryRecordForm
                              key={item.id}
                              item={item}
                              sheetId={sheetId}
                              collectionPolicy={collectionPolicy}
                              cashCollectionPolicy={cashCollectionPolicy}
                              hasOtherUnrecordedItemsForCustomer={hasOtherUnrecordedItemsForCustomer}
                              onDone={() => onToggleExpand(null)}
                            />
                          ) : item.status !== 'PENDING' && !isVoided ? (
                            <DeliveryRecordForm
                              key={`${item.id}-ro`}
                              item={item}
                              sheetId={sheetId}
                              collectionPolicy={collectionPolicy}
                              cashCollectionPolicy={cashCollectionPolicy}
                              hasOtherUnrecordedItemsForCustomer={hasOtherUnrecordedItemsForCustomer}
                              onDone={() => onToggleExpand(null)}
                              readOnly
                            />
                          ) : null}

                          <CustomerHistorySection customerId={item.customerId} />
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </Card>
              </motion.div>
            );
          })
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between gap-2 pt-2">
          <Button
            size="sm"
            variant="outline"
            className="rounded-full font-bold"
            disabled={tabPage <= 1}
            onClick={() => onPageChange(Math.max(1, tabPage - 1))}
          >
            Previous
          </Button>
          <span className="text-xs text-muted-foreground font-medium">
            Page {tabPage} of {totalPages} · {filteredItems.length} items
          </span>
          <Button
            size="sm"
            variant="outline"
            className="rounded-full font-bold"
            disabled={tabPage >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, tabPage + 1))}
          >
            Next
          </Button>
        </div>
      )}

      {selectMode && selectedIds.size > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 rounded-full border border-border/50 bg-background/95 backdrop-blur-xl shadow-2xl px-4 py-2.5">
          <span className="text-xs font-bold whitespace-nowrap">{selectedIds.size} selected</span>
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full font-bold text-xs h-8 gap-1"
            onClick={onToggleSelectMode}
          >
            <X className="h-3.5 w-3.5" />
            Cancel
          </Button>
          <Button
            size="sm"
            className="rounded-full font-bold text-xs h-8 gap-1.5"
            onClick={onMoveSelected}
          >
            <Truck className="h-3.5 w-3.5" />
            Move Selected
          </Button>
        </div>
      )}

      {viewPhotoItemId && (
        <DeliveryPhotoViewDialog
          itemId={viewPhotoItemId}
          onClose={() => setViewPhotoItemId(null)}
        />
      )}

      {chatItem && (
        <ChatModal
          item={chatItem}
          sheetId={sheetId}
          isDriver={isDriverRole}
          // This is the same per-customer thread as the Communication Center
          // and the Customer List's "Chats" entry point (see
          // communications/page.tsx and customer-conversation-thread.tsx) —
          // whether *this* sheet has since closed must never lock the whole
          // thread; ConversationThread's own `conversation.status === 'CLOSED'`
          // check already covers a real closure. A voided stop is the one
          // per-item exception: it takes no new notes, so the thread stays
          // readable but locked.
          isClosed={chatItem.status === 'VOIDED'}
          onClose={() => setChatItem(null)}
        />
      )}

      <DeliveryItemHistoryDialog
        open={!!historyItem}
        onClose={() => setHistoryItem(null)}
        itemId={historyItem?.id ?? null}
        customerName={historyItem?.customer?.name}
      />

      {flagItem?.customer && (
        <CustomerFlagsDialog
          open
          onOpenChange={(o) => !o && setFlagItem(null)}
          customerId={flagItem.customerId}
          customerName={flagItem.customer.name}
        />
      )}
    </div>
  );
}

function ChatModal({
  item,
  sheetId,
  isDriver,
  isClosed,
  onClose,
}: {
  item: DeliveryItem;
  sheetId: string;
  /** Real role check (DRIVER/SALESMAN) — gates the acknowledge action inside the thread. */
  isDriver: boolean;
  isClosed: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-3xl max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-black flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-primary" />
            Chat · {item.customer?.name}
          </DialogTitle>
        </DialogHeader>
        <ConversationThread
          itemId={item.id}
          sheetId={sheetId}
          variant="embedded"
          isDriver={isDriver}
          itemIsPending={item.status === 'PENDING'}
          isClosed={isClosed}
        />
      </DialogContent>
    </Dialog>
  );
}

function DeliveryPhotoViewDialog({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const { data, isLoading } = useDeliveryPhotoUrl(itemId, !!itemId);

  return (
    <Dialog open={!!itemId} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-3xl max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-black">Delivery Photo</DialogTitle>
        </DialogHeader>
        <div className="flex items-center justify-center min-h-[200px]">
          {isLoading ? (
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          ) : data?.signedUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={data.signedUrl}
              alt="Delivery failure evidence"
              className="max-h-[70vh] w-full object-contain rounded-xl"
            />
          ) : (
            <p className="text-sm text-muted-foreground">Photo not available</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
