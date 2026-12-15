'use client';

import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter, SheetDescription,
  Button, Input, Label, cn,
} from '@water-supply-crm/ui';
import { paymentSchema, type PaymentInput, PAYMENT_MODES, PAYMENT_MODE_LABELS } from '../schemas';
import { useAddPayment, useCustomerPrevMonthOutstanding } from '../hooks/use-transactions';
import { customersApi } from '../../customers/api/customers.api';
import { Banknote, CalendarDays, CreditCard, FileText, Landmark } from 'lucide-react';

const PAYMENT_MODE_ICONS = {
  CASH: Banknote,
  CHEQUE: FileText,
  BANK_TRANSFER: Landmark,
} as const;

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

interface PaymentFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customerId: string;
}

export function PaymentForm({ open, onOpenChange, customerId }: PaymentFormProps) {
  const { mutate: addPayment, isPending } = useAddPayment();

  const { data: customerData } = useQuery({
    queryKey: ['customer', customerId],
    queryFn: () => customersApi.getOne(customerId).then((r) => r.data),
    enabled: !!customerId,
  });
  const balance = Number((customerData as any)?.financialBalance ?? 0);
  const isMonthly = (customerData as any)?.paymentType === 'MONTHLY';
  const deductsIncomeTax = !!(customerData as any)?.deductsIncomeTax;
  const customerName = (customerData as any)?.name as string | undefined;
  const customerCode = (customerData as any)?.customerCode as string | undefined;

  // For MONTHLY customers, surface the previous month's carried-over balance —
  // and drop it to ₨0 once this month's payments have covered it. Mirrors the
  // daily-sheet delivery form's "Prev Month Outstanding" figure, anchored to
  // today instead of a sheet date.
  const { data: finSummary } = useCustomerPrevMonthOutstanding(customerId, open);
  const prevMonthRemaining = finSummary
    ? Math.max(finSummary.prevMonthOutstanding - finSummary.currentMonthPaid, 0)
    : 0;

  const { register, handleSubmit, reset, watch, setValue, formState: { errors } } = useForm<PaymentInput>({
    resolver: zodResolver(paymentSchema),
    defaultValues: { amount: 0, description: '', paymentMode: 'BANK_TRANSFER', date: todayStr() },
  });

  const watchedAmount = watch('amount', 0);
  const watchedMode = watch('paymentMode');
  const watchedTax = watch('taxDeducted') || 0;
  const watchedDate = watch('date');
  const isBackdated = watchedDate && watchedDate < todayStr();

  // Prefill amount: MONTHLY customers get the previous month's remaining
  // carry-over (not the full outstanding, which may include this month's
  // not-yet-due charges); CASH customers keep the existing full-outstanding
  // prefill. Also resets the date to today each time the sheet (re)opens, so
  // a backdate picked in a previous session doesn't silently carry over.
  useEffect(() => {
    if (!open) return;
    // Tax withholders pay less than the bill, so a prefilled amount would be
    // wrong (and saved with the tax would over-credit them): leave both empty.
    if (deductsIncomeTax) {
      reset({ amount: undefined, taxDeducted: undefined, description: '', paymentMode: 'BANK_TRANSFER', date: todayStr() });
      return;
    }
    if (isMonthly) {
      if (!finSummary) return; // wait for prev-month data before prefilling
      if (prevMonthRemaining > 0) {
        reset({ amount: prevMonthRemaining, description: '', paymentMode: 'BANK_TRANSFER', date: todayStr() });
      }
    } else if (balance > 0) {
      reset({ amount: balance, description: '', paymentMode: 'BANK_TRANSFER', date: todayStr() });
    }
  }, [open, isMonthly, finSummary, balance, deductsIncomeTax]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSubmit = (data: PaymentInput) => {
    addPayment({ customerId, data }, {
      onSuccess: () => { reset(); onOpenChange(false); },
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-md bg-background/95 backdrop-blur-xl border-l border-border/50">
        <SheetHeader className="pb-6 border-b">
          <SheetTitle className="text-2xl font-bold flex items-center gap-2">
            <CreditCard className="h-6 w-6 text-primary" />
            Record Payment
          </SheetTitle>
          <SheetDescription>
            Record a manual cash or bank payment received from the customer.
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-6 py-8">
          {customerName && (
            <div className="flex items-center justify-between rounded-xl bg-accent/30 border border-border/50 px-4 py-3">
              <span className="font-bold text-sm text-foreground dark:text-white truncate">{customerName}</span>
              {customerCode && (
                <span className="font-mono text-[11px] font-bold text-muted-foreground bg-background/60 border border-border/50 rounded-md px-2 py-0.5 shrink-0">
                  {customerCode}
                </span>
              )}
            </div>
          )}
          {customerId && (
            <div className="rounded-xl bg-primary/5 border border-primary/10 divide-y divide-primary/10">
              {isMonthly && finSummary && (
                <div className="p-3 flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Previous Month Balance</span>
                  <span className={cn(
                    'text-lg font-black font-mono',
                    prevMonthRemaining > 0 ? 'text-amber-500' : 'text-emerald-500',
                  )}>
                    ₨{prevMonthRemaining.toLocaleString()}
                  </span>
                </div>
              )}
              {balance > 0 && (
                <div className="p-3 flex justify-between items-center">
                  <span className="text-sm text-muted-foreground">Outstanding Balance</span>
                  <span className="text-lg font-black font-mono text-primary">₨{balance.toLocaleString()}</span>
                </div>
              )}
              <div className="p-3 flex justify-between items-center">
                <span className="text-sm text-muted-foreground">Received This Month</span>
                <span className="text-lg font-black font-mono text-emerald-500">
                  {finSummary ? `₨${finSummary.currentMonthPaid.toLocaleString('en-PK', { maximumFractionDigits: 2 })}` : '—'}
                </span>
              </div>
            </div>
          )}
          <div className="space-y-2">
            <Label className="text-sm font-semibold">Payment Method</Label>
            <div className="grid grid-cols-3 gap-2">
              {PAYMENT_MODES.map((mode) => {
                const Icon = PAYMENT_MODE_ICONS[mode];
                const active = watchedMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setValue('paymentMode', mode, { shouldValidate: true })}
                    className={cn(
                      'flex flex-col items-center gap-1.5 py-3 px-2 rounded-xl border-2 text-xs font-bold transition-all',
                      active
                        ? 'bg-primary/10 border-primary text-primary'
                        : 'bg-background border-border/50 text-muted-foreground hover:border-primary/30',
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{PAYMENT_MODE_LABELS[mode]}</span>
                  </button>
                );
              })}
            </div>
            {watchedMode === 'BANK_TRANSFER' && (
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                For online transfers the customer submits from the portal, use the
                Payment Requests screen instead so the screenshot can be verified.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label className="text-sm font-semibold flex items-center gap-2">
              <CalendarDays className="h-3 w-3" /> Date Collected
            </Label>
            <Input
              type="date"
              max={todayStr()}
              className="bg-accent/30 border-border/50 h-11 focus:border-primary/50 transition-all"
              {...register('date')}
            />
            {errors.date && <p className="text-xs font-medium text-destructive">{errors.date.message}</p>}
            {isBackdated && (
              <p className="text-xs text-amber-500 font-medium">
                Backdated — this payment will appear on {watchedDate} in the ledger and statement, not today.
              </p>
            )}
          </div>

          <div className="space-y-2">
            <Label className="text-sm font-semibold">Payment Amount (₨)</Label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-muted-foreground">₨</span>
              <Input
                type="number"
                step="0.01"
                min={0.01}
                placeholder="0.00"
                className="pl-9 bg-accent/30 border-border/50 h-12 text-lg font-black focus:border-primary/50 transition-all font-mono"
                {...register('amount', { valueAsNumber: true })}
              />
            </div>
            {errors.amount && <p className="text-xs font-medium text-destructive">{errors.amount.message}</p>}
            {balance > 0 && (watchedAmount || 0) + watchedTax > balance && (
              <p className="text-xs text-amber-500 font-medium">
                This exceeds the outstanding balance of ₨{balance.toLocaleString()} — customer will have a credit.
              </p>
            )}
          </div>

          {deductsIncomeTax && (
            <div className="space-y-2">
              <Label className="text-sm font-semibold">Income Tax Deducted (₨)</Label>
              <Input
                type="number"
                step="0.01"
                min={0}
                placeholder="Amount the customer withheld"
                className="bg-accent/30 border-border/50 h-11 font-mono focus:border-primary/50 transition-all"
                {...register('taxDeducted', { setValueAs: (v) => (v === '' || v == null ? undefined : Number(v)) })}
              />
              {errors.taxDeducted && <p className="text-xs font-medium text-destructive">{errors.taxDeducted.message}</p>}
              <div className="flex justify-between text-xs font-medium text-muted-foreground">
                <span>Remaining after this payment</span>
                <span className="font-mono font-bold text-foreground dark:text-white">
                  ₨{(balance - (watchedAmount || 0) - watchedTax).toLocaleString('en-PK', { maximumFractionDigits: 2 })}
                </span>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label className="text-sm font-semibold flex items-center gap-2">
              <FileText className="h-3 w-3" /> Description / Reference
            </Label>
            <Input 
              placeholder="e.g. Received via JazzCash, Cash on Delivery" 
              className="bg-accent/30 border-border/50 h-11 focus:border-primary/50 transition-all"
              {...register('description')} 
            />
          </div>

          <div className="p-4 rounded-xl bg-primary/5 border border-primary/10">
            <p className="text-[10px] text-primary font-bold uppercase tracking-widest">Important</p>
            <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
              Recording this payment will immediately reduce the customer's outstanding balance. A WhatsApp notification will be queued automatically.
            </p>
          </div>

          <SheetFooter className="pt-6 border-t gap-3 sm:gap-0">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={isPending}>
              Cancel
            </Button>
            <Button type="submit" className="min-w-[140px] shadow-lg shadow-primary/20" disabled={isPending}>
              {isPending ? 'Processing...' : 'Record Payment'}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
