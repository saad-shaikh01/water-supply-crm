'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import {
  Button, Badge, Sheet, SheetContent, SheetHeader, SheetTitle, Label,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@water-supply-crm/ui';
import { Plus, FileText, Calendar, Wallet, X, SlidersHorizontal, Search, MoreHorizontal, Send, Loader2, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { DataTable } from '../../../components/shared/data-table';
import { StatusBadge } from '../../../components/shared/status-badge';
import { SearchInput } from '../../../components/shared/filters/search-input';
import { DateRangePicker } from '../../../components/shared/date-range-picker';
import { PaymentForm } from './payment-form';
import { QuickRecordPayment } from './quick-record-payment';
import { EditPaymentForm } from './edit-payment-form';
import { DeletePaymentDialog } from './delete-payment-dialog';
import { REASON_OPTIONS } from './reason-select';
import { PAYMENT_MODE_LABELS } from '../schemas';
import { useTransactions } from '../hooks/use-transactions';
import { useAllVans } from '../../vans/hooks/use-vans';
import { useAllCustomers } from '../../customers/hooks/use-customers';
import { Can } from '../../authz/components/can';
import { useCan } from '../../authz/hooks/use-can';
import { auditLogsApi } from '../../audit-logs/api/audit-logs.api';
import { cn } from '@water-supply-crm/ui';
// Reusing the exact same resend flow the daily sheet's delivery card uses
// (see delivery-items-list.tsx's handleResendReceipt) — same API client
// function, same backend endpoint, same receipt generation. No new receipt
// logic is introduced here.
import { dailySheetsApi } from '../../daily-sheets/api/daily-sheets.api';
import { transactionsApi } from '../api/transactions.api';

const TRANSACTION_TYPES = [
  { value: '', label: 'All Types' },
  { value: 'DELIVERY', label: 'Delivery' },
  { value: 'PAYMENT', label: 'Payment' },
  { value: 'TAX_DEDUCTION', label: 'Income tax deducted' },
  { value: 'ADJUSTMENT', label: 'Adjustment' },
  { value: 'COLLECTION', label: 'Collection' },
  { value: 'HISTORICAL', label: 'Imported history' },
];

const PAYMENT_MODE_OPTIONS = [
  { value: '', label: 'All Methods' },
  { value: 'CASH', label: 'Cash' },
  { value: 'CHEQUE', label: 'Cheque' },
  { value: 'BANK_TRANSFER', label: 'Bank / Online' },
];

interface TransactionListProps {
  customerId?: string;
}

export function TransactionList({ customerId: overrideCustomerId }: TransactionListProps) {
  const {
    data,
    isLoading,
    page,
    setPage,
    limit,
    setLimit,
    search,
    setSearch,
    customerId,
    setCustomerId,
    vanId,
    setVanId,
    type,
    setType,
    paymentMode,
    setPaymentMode,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
  } = useTransactions(overrideCustomerId);

  const { data: vansData } = useAllVans();
  const { data: customersData } = useAllCustomers();
  
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);

  const txData = (data as { data?: unknown[]; meta?: { total: number } } | undefined);
  const rows = (txData?.data ?? []) as Array<{
    id: string;
    type: string;
    amount: number;
    paymentMode?: string | null;
    createdAt: string;
    customer?: { id: string; name: string; phoneNumber?: string | null };
    description?: string;
    /** Income tax recorded together with this payment (stored negative). */
    taxDeduction?: { amount: number } | null;
    // Already existed on the Transaction model (set whenever a delivery is
    // recorded) — just newly selected by ledger.service.ts so this page can
    // reuse it, same as delivery-items-list.tsx's item.id.
    dailySheetItemId?: string | null;
    dailySheetItem?: { status?: string; deliveryChannel?: 'SELF_PICKUP' | 'THIRD_PARTY' | 'OTHER' | null } | null;
    // The list endpoint uses Prisma `include` (not `select`) so every scalar is
    // already present — used for the edit/delete gate + optimistic-lock token.
    updatedAt: string;
    lastEditedAt?: string | null;
    lastEditedById?: string | null;
    paymentRequestId?: string | null;
    dailySheetId?: string | null;
  }>;
  const total = txData?.meta?.total ?? 0;

  const [editRow, setEditRow] = useState<(typeof rows)[number] | null>(null);
  const [deleteRow, setDeleteRow] = useState<(typeof rows)[number] | null>(null);
  const [historyRow, setHistoryRow] = useState<(typeof rows)[number] | null>(null);

  const canEditPayment = useCan('transactions:edit_payment');
  const canDeletePayment = useCan('transactions:delete_payment');

  // Frontend mirror of the backend guards: only a standalone manual PAYMENT is
  // edit/delete-eligible — never one tied to a delivery or a portal request.
  const isPaymentEditable = (r: (typeof rows)[number]) =>
    r.type === 'PAYMENT' && !r.dailySheetId && !r.dailySheetItemId && !r.paymentRequestId;

  // Re-push the same WhatsApp PDF receipt as the daily sheet's "Resend
  // Receipt" button — identical handler shape to
  // delivery-items-list.tsx's handleResendReceipt, just keyed off the
  // transaction's linked dailySheetItemId instead of a DeliveryItem prop.
  const handleResendReceipt = async (row: typeof rows[0]) => {
    // Manual payments have no delivery to re-render — they re-push the same
    // "payment recorded" notice that was sent when they were recorded.
    if (!row.dailySheetItemId && !isPaymentEditable(row)) return;
    setResendingId(row.id);
    try {
      if (row.dailySheetItemId) {
        await dailySheetsApi.resendReceipt(row.dailySheetItemId);
      } else {
        await transactionsApi.resendPaymentNotification(row.id);
      }
      toast.success(`Receipt sent to ${row.customer?.name ?? 'customer'} on WhatsApp`);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to resend receipt');
    } finally {
      setResendingId(null);
    }
  };

  const vans = ((vansData as any)?.data ?? []) as Array<{ id: string; plateNumber: string }>;
  const customers = ((customersData as any)?.data ?? []) as Array<{ id: string; name: string; customerCode: string }>;

  const activeFilterCount = [
    !overrideCustomerId && customerId,
    vanId,
    type,
    paymentMode,
    dateFrom || dateTo
  ].filter(Boolean).length;

  const resetPage = () => setPage(1);

  const clearAll = () => {
    setSearch(null);
    if (!overrideCustomerId) setCustomerId(null);
    setVanId(null);
    setType(null);
    setPaymentMode(null);
    setDateFrom(null);
    setDateTo(null);
    resetPage();
  };

  const handlePresetDate = (preset: 'today' | '7days' | 'month') => {
    const end = new Date();
    const start = new Date();
    if (preset === '7days') start.setDate(end.getDate() - 7);
    if (preset === 'month') start.setDate(1);
    
    const formatDate = (d: Date) => d.toISOString().split('T')[0];
    setDateFrom(formatDate(start));
    setDateTo(formatDate(end));
    resetPage();
  };

  return (
    <div className="space-y-4">
      {/* Primary filter bar */}
      <div className="flex flex-col sm:flex-row items-center gap-2 sm:gap-3 bg-card/30 p-3 sm:p-4 rounded-2xl border border-border">
        <div className="flex-1 w-full">
          <SearchInput 
            placeholder="Search notes or customers..." 
            onBeforeChange={resetPage} 
          />
        </div>
        
        <div className="hidden sm:flex items-center gap-2">
          <select
            value={type || ''}
            onChange={(e) => { setType(e.target.value || null); resetPage(); }}
            className="h-10 rounded-xl bg-background/50 border-border/50 text-sm text-foreground dark:text-white px-3 pr-8 outline-none focus:ring-2 focus:ring-primary/30 appearance-none cursor-pointer min-w-[140px]"
          >
            {TRANSACTION_TYPES.map((t) => (
              <option key={t.value} value={t.value} className="bg-background text-foreground dark:text-white">
                {t.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setFiltersOpen(true)}
            className={cn(
              "rounded-xl h-9 sm:h-10 px-3 sm:px-4 gap-2 font-semibold shrink-0 flex-1 sm:flex-none",
              activeFilterCount > 0 && "border-primary text-primary"
            )}
          >
            <SlidersHorizontal className="h-4 w-4" />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <Badge className="h-5 w-5 p-0 flex items-center justify-center rounded-full text-[10px] font-black">
                {activeFilterCount}
              </Badge>
            )}
          </Button>

          {/* Admin/Staff only — same permission the backend already enforces
              on POST /transactions/payments. */}
          <Can permission="transactions:record_payment">
            {overrideCustomerId ? (
              <Button
                onClick={() => setPaymentOpen(true)}
                className="rounded-xl shadow-lg shadow-primary/20 flex items-center gap-2 font-bold h-9 sm:h-10 px-4 sm:px-6 shrink-0 flex-1 sm:flex-none"
              >
                <Plus className="h-4 w-4" />
                <span className="whitespace-nowrap">Record Payment</span>
              </Button>
            ) : (
              <QuickRecordPayment
                buttonLabel="Record Payment"
                buttonClassName="h-9 sm:h-10 px-4 sm:px-6 shrink-0 flex-1 sm:flex-none"
              />
            )}
          </Can>
        </div>
      </div>

      {/* Active chips */}
      {activeFilterCount > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-1">
          {type && (
            <Badge variant="secondary" className="rounded-full pl-3 pr-1 py-1 gap-1 bg-primary/10 text-primary border-none">
              Type: {TRANSACTION_TYPES.find(t => t.value === type)?.label}
              <button onClick={() => { setType(null); resetPage(); }}><X className="h-3 w-3" /></button>
            </Badge>
          )}
          {paymentMode && (
            <Badge variant="secondary" className="rounded-full pl-3 pr-1 py-1 gap-1 bg-primary/10 text-primary border-none">
              Method: {PAYMENT_MODE_OPTIONS.find(m => m.value === paymentMode)?.label}
              <button onClick={() => { setPaymentMode(null); resetPage(); }}><X className="h-3 w-3" /></button>
            </Badge>
          )}
          {!overrideCustomerId && customerId && (
            <Badge variant="secondary" className="rounded-full pl-3 pr-1 py-1 gap-1 bg-primary/10 text-primary border-none">
              Customer: {customers.find(c => c.id === customerId)?.name || '...'}
              <button onClick={() => { setCustomerId(null); resetPage(); }}><X className="h-3 w-3" /></button>
            </Badge>
          )}
          {vanId && (
            <Badge variant="secondary" className="rounded-full pl-3 pr-1 py-1 gap-1 bg-primary/10 text-primary border-none">
              Van: {vans.find(v => v.id === vanId)?.plateNumber || '...'}
              <button onClick={() => { setVanId(null); resetPage(); }}><X className="h-3 w-3" /></button>
            </Badge>
          )}
          {(dateFrom || dateTo) && (
            <Badge variant="secondary" className="rounded-full pl-3 pr-1 py-1 gap-1 bg-primary/10 text-primary border-none">
              Date: {dateFrom || '...'} to {dateTo || '...'}
              <button onClick={() => { setDateFrom(null); setDateTo(null); resetPage(); }}><X className="h-3 w-3" /></button>
            </Badge>
          )}
          <button 
            onClick={clearAll}
            className="text-xs text-muted-foreground hover:text-foreground dark:hover:text-white font-semibold underline-offset-4 hover:underline ml-1"
          >
            Clear All
          </button>
        </div>
      )}

      {/* More Filters drawer */}
      <Sheet open={filtersOpen} onOpenChange={setFiltersOpen}>
        <SheetContent side="right" className="w-full sm:max-w-sm bg-background/95 backdrop-blur-xl border-l border-border">
          <SheetHeader className="pb-6 border-b border-border">
            <SheetTitle className="flex items-center gap-2 text-lg font-bold">
              <SlidersHorizontal className="h-5 w-5 text-primary" /> Filters
            </SheetTitle>
          </SheetHeader>
          <div className="space-y-6 py-6 overflow-y-auto max-h-[calc(100vh-180px)] px-1">
            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Transaction Type</Label>
              <select
                value={type || ''}
                onChange={(e) => { setType(e.target.value || null); resetPage(); }}
                className="w-full h-10 rounded-xl bg-background/50 border-border text-sm text-foreground dark:text-white px-3 appearance-none cursor-pointer"
              >
                {TRANSACTION_TYPES.map((t) => (
                  <option key={t.value} value={t.value} className="bg-background text-foreground dark:text-white">
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Payment Method</Label>
              <select
                value={paymentMode || ''}
                onChange={(e) => { setPaymentMode(e.target.value || null); resetPage(); }}
                className="w-full h-10 rounded-xl bg-background/50 border-border text-sm text-foreground dark:text-white px-3 appearance-none cursor-pointer"
              >
                {PAYMENT_MODE_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value} className="bg-background text-foreground dark:text-white">
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            {!overrideCustomerId && (
              <div className="space-y-2">
                <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Customer</Label>
                <select
                  value={customerId || ''}
                  onChange={(e) => { setCustomerId(e.target.value || null); resetPage(); }}
                  className="w-full h-10 rounded-xl bg-background/50 border-border text-sm text-foreground dark:text-white px-3 appearance-none cursor-pointer"
                >
                  <option value="">All Customers</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id} className="bg-background text-foreground dark:text-white">
                      {c.name} ({c.customerCode})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Van / Delivery Fleet</Label>
              <select
                value={vanId || ''}
                onChange={(e) => { setVanId(e.target.value || null); resetPage(); }}
                className="w-full h-10 rounded-xl bg-background/50 border-border text-sm text-foreground dark:text-white px-3 appearance-none cursor-pointer"
              >
                <option value="">All Vans</option>
                {vans.map((v) => (
                  <option key={v.id} value={v.id} className="bg-background text-foreground dark:text-white">
                    {v.plateNumber}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-3 pt-2">
              <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">Date Range</Label>
              <div className="flex gap-2 flex-wrap mb-2">
                <Button variant="outline" size="sm" className="h-7 text-[10px] rounded-full px-3" onClick={() => handlePresetDate('today')}>Today</Button>
                <Button variant="outline" size="sm" className="h-7 text-[10px] rounded-full px-3" onClick={() => handlePresetDate('7days')}>Last 7 Days</Button>
                <Button variant="outline" size="sm" className="h-7 text-[10px] rounded-full px-3" onClick={() => handlePresetDate('month')}>This Month</Button>
              </div>
              <DateRangePicker className="w-full" />
            </div>
          </div>
          <div className="pt-4 border-t border-border mt-auto">
            <Button variant="ghost" className="w-full rounded-xl text-muted-foreground" onClick={clearAll}>
              <X className="h-4 w-4 mr-2" /> Clear All Filters
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      {!isLoading && rows.length === 0 && (
        <div className="py-12 text-center text-muted-foreground space-y-2">
          {(customerId || vanId || type || paymentMode || dateFrom || dateTo || search) ? (
            <>
              <p className="font-semibold">No results match your filters.</p>
              <button onClick={clearAll} className="text-xs text-primary underline hover:no-underline font-bold">Clear filters</button>
            </>
          ) : (
            <p className="font-semibold">No transactions have been recorded yet.</p>
          )}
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
        emptyMessage="No transactions found in this period."
        tableId="transactions-list"
        columns={[
          {
            key: 'date',
            header: 'Date',
            cell: (r) => {
              const d = new Date(r.createdAt);
              return (
                <div className="flex items-start gap-2 whitespace-nowrap">
                  <Calendar className="h-3 w-3 shrink-0 mt-0.5 text-muted-foreground/80" />
                  <div className="flex flex-col">
                    <span className="text-xs font-medium tabular-nums text-muted-foreground/80">
                      {d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
                    </span>
                    <span className="text-[10px] tabular-nums text-muted-foreground/50">
                      {d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: true })}
                    </span>
                  </div>
                </div>
              );
            },
          },
          ...(overrideCustomerId ? [] : [{
            key: 'customer',
            essential: true,
            header: 'Customer',
            cell: (r: typeof rows[0]) =>
              r.customer?.id ? (
                <Link href={`/dashboard/customers/${r.customer.id}`} className="font-bold text-sm text-foreground dark:text-white hover:text-primary hover:underline transition-colors truncate max-w-[180px] block">{r.customer.name}</Link>
              ) : (
                <span className="font-bold text-sm text-foreground dark:text-white truncate max-w-[180px] block">{r.customer?.name ?? '—'}</span>
              ),
          }]),
          {
            key: 'type',
            header: 'Type',
            cell: (r) => (
              <div className="flex flex-col items-start gap-1">
                <div className="scale-90 origin-left">
                  <StatusBadge status={r.type} />
                </div>
                {r.type === 'PAYMENT' && r.paymentMode && (
                  <Badge
                    variant="outline"
                    className="text-[9px] px-1.5 py-0 rounded-full font-bold uppercase tracking-wide text-muted-foreground"
                  >
                    {PAYMENT_MODE_LABELS[r.paymentMode as keyof typeof PAYMENT_MODE_LABELS] ?? r.paymentMode}
                  </Badge>
                )}
                {r.dailySheetItem?.deliveryChannel && (
                  <Badge
                    variant="outline"
                    className="text-[9px] px-1.5 py-0 rounded-full font-bold uppercase tracking-wide border-indigo-500/20 bg-indigo-500/10 text-indigo-400"
                  >
                    {r.dailySheetItem.deliveryChannel === 'SELF_PICKUP'
                      ? 'Self-pickup'
                      : r.dailySheetItem.deliveryChannel === 'THIRD_PARTY'
                        ? 'Third-party'
                        : 'Walk-in'}
                  </Badge>
                )}
              </div>
            ),
          },
          {
            key: 'amount',
            header: 'Amount',
            cell: (r) => {
              const amount = Number(r.amount);
              const isPayment = amount < 0;
              return (
                <div className="flex items-center gap-2">
                  <div className={cn(
                    'font-mono font-bold text-xs flex items-center gap-1 whitespace-nowrap',
                    isPayment ? 'text-emerald-400' : 'text-rose-400',
                  )}>
                    {isPayment ? '-' : '+'} ₨ {Math.abs(amount).toLocaleString()}
                  </div>
                  {r.taxDeduction && (
                    <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                      + ₨{Math.abs(Number(r.taxDeduction.amount)).toLocaleString()} tax
                    </span>
                  )}
                  {r.lastEditedAt && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); setHistoryRow(r); }}
                      title={`Edited ${new Date(r.lastEditedAt).toLocaleString()}`}
                      className="shrink-0"
                    >
                      <Badge
                        variant="secondary"
                        className="text-[9px] px-1.5 py-0 rounded-full font-bold uppercase tracking-wide cursor-pointer"
                      >
                        Edited
                      </Badge>
                    </button>
                  )}
                </div>
              );
            },
          },
          {
            key: 'notes',
            header: 'Description',
            defaultVisible: false,
            cell: (r) => (
              <div className="flex items-center gap-2 text-muted-foreground/60 max-w-[250px]">
                <FileText className="h-3 w-3 shrink-0" />
                <span className="text-xs truncate italic">{r.description || 'No notes available'}</span>
              </div>
            ),
          },
          {
            key: 'actions',
            essential: true,
            header: '',
            width: '60px',
            cell: (r) => {
              // Delivery-linked rows resend the delivery receipt; manually
              // recorded payments resend the "payment recorded" notice.
              const editable = isPaymentEditable(r);
              const resendAvailable = !!r.dailySheetItemId || editable;
              const showEdit = editable && canEditPayment;
              const showDelete = editable && canDeletePayment;

              // Nothing actionable for this row — render no menu at all rather
              // than a permanently-empty / disabled one.
              if (!resendAvailable && !showEdit && !showDelete) return null;

              const missingPhone = !r.customer?.phoneNumber;
              const notCompleted = !!r.dailySheetItemId && r.dailySheetItem?.status !== 'COMPLETED';
              const disabledReason = missingPhone
                ? 'Customer has no phone number on file'
                : notCompleted
                ? 'Receipt is only available for completed deliveries'
                : null;
              const isResending = resendingId === r.id;

              return (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                    <Button variant="ghost" size="icon"><MoreHorizontal className="h-4 w-4" /></Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56 p-1.5 rounded-xl" onClick={(e) => e.stopPropagation()}>
                    {resendAvailable && (
                      <DropdownMenuItem
                        disabled={!!disabledReason || isResending}
                        onClick={() => handleResendReceipt(r)}
                        title={disabledReason ?? undefined}
                        className="rounded-lg cursor-pointer px-2 py-2 gap-2"
                      >
                        {isResending ? (
                          <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
                        ) : (
                          <Send className="h-4 w-4 text-emerald-600" />
                        )}
                        <span className="flex flex-col items-start">
                          {r.dailySheetItemId ? 'Resend Receipt' : 'Resend Message'}
                          {disabledReason && (
                            <span className="text-[10px] font-normal normal-case text-muted-foreground">{disabledReason}</span>
                          )}
                        </span>
                      </DropdownMenuItem>
                    )}

                    {editable && (
                      <Can permission="transactions:edit_payment">
                        <DropdownMenuItem
                          onClick={() => setEditRow(r)}
                          className="rounded-lg cursor-pointer px-2 py-2 gap-2"
                        >
                          <Pencil className="h-4 w-4 text-primary" />
                          Edit payment
                        </DropdownMenuItem>
                      </Can>
                    )}

                    {editable && (
                      <Can permission="transactions:delete_payment">
                        <DropdownMenuItem
                          onClick={() => setDeleteRow(r)}
                          className="rounded-lg cursor-pointer px-2 py-2 gap-2 text-rose-500 focus:text-rose-500"
                        >
                          <Trash2 className="h-4 w-4 text-rose-500" />
                          Delete payment
                        </DropdownMenuItem>
                      </Can>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              );
            },
          },
        ]}
      />

      {overrideCustomerId && (overrideCustomerId !== '') && (
        <PaymentForm open={paymentOpen} onOpenChange={setPaymentOpen} customerId={overrideCustomerId} />
      )}

      <EditPaymentForm
        open={!!editRow}
        onOpenChange={(o) => { if (!o) setEditRow(null); }}
        transaction={editRow}
      />
      <DeletePaymentDialog
        open={!!deleteRow}
        onOpenChange={(o) => { if (!o) setDeleteRow(null); }}
        transaction={deleteRow}
      />
      <PaymentEditHistoryDialog
        row={historyRow}
        onClose={() => setHistoryRow(null)}
      />
    </div>
  );
}

/**
 * Lazy "what changed" popover for an edited payment. Best-effort only — if the
 * audit-log request fails (e.g. the user lacks `audit_logs:view`) we silently
 * fall back to the timestamp already shown in the badge's `title`.
 */
function PaymentEditHistoryDialog({
  row,
  onClose,
}: {
  row: { id: string; lastEditedAt?: string | null } | null;
  onClose: () => void;
}) {
  const { data, isLoading, isError } = useQuery({
    queryKey: ['audit-logs', 'Transaction', row?.id],
    queryFn: () =>
      auditLogsApi
        .getAll({ entity: 'Transaction', entityId: row?.id, limit: 10 })
        .then((r) => r.data),
    enabled: !!row,
  });

  const entries = (((data as { data?: unknown[] } | undefined)?.data ?? []) as Array<{
    id: string;
    action: string;
    createdAt: string;
    userName?: string | null;
    user?: { name?: string | null } | null;
    changes?: {
      before?: { amount?: number };
      after?: {
        amount?: number;
        editReason?: string;
        editReasonNote?: string | null;
        deleteReason?: string;
        deleteReasonNote?: string | null;
      };
    } | null;
  }>);

  return (
    <Dialog open={!!row} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="rounded-3xl max-w-lg">
        <DialogHeader>
          <DialogTitle>Payment edit history</DialogTitle>
          <DialogDescription>
            {row?.lastEditedAt
              ? `Last edited ${new Date(row.lastEditedAt).toLocaleString()}`
              : 'Correction log for this payment.'}
          </DialogDescription>
        </DialogHeader>

        {isLoading && <p className="text-xs text-muted-foreground">Loading…</p>}

        {!isLoading && (isError || entries.length === 0) && (
          <p className="text-xs text-muted-foreground">
            {row?.lastEditedAt
              ? `This payment was edited ${new Date(row.lastEditedAt).toLocaleString()}.`
              : 'No detailed history is available for this payment.'}
          </p>
        )}

        {entries.length > 0 && (
          <ul className="space-y-3 max-h-72 overflow-y-auto">
            {entries.map((e) => {
              const before = e.changes?.before ?? {};
              const after = e.changes?.after ?? {};
              const reasonKey = after.editReason ?? after.deleteReason;
              const reasonNote = after.editReasonNote ?? after.deleteReasonNote;
              return (
                <li key={e.id} className="rounded-xl border border-border/40 bg-accent/20 p-3 space-y-1">
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>{e.user?.name ?? e.userName ?? 'Unknown'}</span>
                    <span>{new Date(e.createdAt).toLocaleString()}</span>
                  </div>
                  <div className="text-xs font-mono text-foreground dark:text-white">
                    {e.action === 'DELETE'
                      ? `Removed · was ₨${Number(before.amount ?? 0).toLocaleString()}`
                      : `₨${Number(before.amount ?? 0).toLocaleString()} → ₨${Number(after.amount ?? 0).toLocaleString()}`}
                  </div>
                  {reasonKey && (
                    <p className="text-[11px] text-muted-foreground">
                      {REASON_OPTIONS[reasonKey as keyof typeof REASON_OPTIONS] ?? reasonKey}
                      {reasonNote ? ` — ${reasonNote}` : ''}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
