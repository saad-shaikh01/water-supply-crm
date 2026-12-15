'use client';

import { useState, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
  Button, Input, Label,
} from '@water-supply-crm/ui';
import { Loader2, Truck } from 'lucide-react';
import { useAddAdhocItem } from '../../hooks/use-daily-sheets';
import { productsApi } from '../../../products/api/products.api';
import { customersApi } from '../../../customers/api/customers.api';

interface AdhocDeliveryDialogProps {
  open: boolean;
  onClose: () => void;
  sheetId: string;
}

const emptyForm = {
  customerId: '',
  customerName: '',
  productId: '',
  filledDropped: undefined as number | undefined,
  emptyReceived: undefined as number | undefined,
  filledReceived: undefined as number | undefined,
  cashCollected: undefined as number | undefined,
  taxDeducted: undefined as number | undefined,
  deductsIncomeTax: false,
};

export function AdhocDeliveryDialog({ open, onClose, sheetId }: AdhocDeliveryDialogProps) {
  const { mutate: addAdhocItem, isPending } = useAddAdhocItem(sheetId);

  const [form, setForm] = useState(emptyForm);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Reset form when dialog opens — pre-fill productId if already loaded
  useEffect(() => {
    if (open) {
      setForm({ ...emptyForm, productId: products.length > 0 ? products[0].id : '' });
      setSearchQuery('');
      setDebouncedQuery('');
      setShowDropdown(false);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounce the search query
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [searchQuery]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setShowDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const { data: customerSearchData, isFetching: isSearching } = useQuery({
    queryKey: ['adhoc-customer-search', debouncedQuery],
    queryFn: () =>
      customersApi.getAll({ search: debouncedQuery, limit: 20, isActive: true }).then((r) => r.data),
    enabled: debouncedQuery.length >= 1,
  });

  const searchResults: { id: string; name: string; customerCode?: string; deductsIncomeTax?: boolean }[] =
    (customerSearchData as any)?.data ?? (customerSearchData as any)?.items ?? [];

  const { data: productsData } = useQuery({
    queryKey: ['adhoc-products'],
    queryFn: () => productsApi.getAll({ page: 1, limit: 100, isActive: true }).then((r) => r.data),
  });

  const products: { id: string; name: string }[] =
    (productsData as any)?.data ?? (productsData as any)?.items ?? [];

  // Auto-select first product when products load and none selected
  useEffect(() => {
    if (products.length > 0 && !form.productId) {
      setForm((p) => ({ ...p, productId: products[0].id }));
    }
  }, [products]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectCustomer = (customer: { id: string; name: string; deductsIncomeTax?: boolean }) => {
    setForm((p) => ({
      ...p,
      customerId: customer.id,
      customerName: customer.name,
      deductsIncomeTax: !!customer.deductsIncomeTax,
      taxDeducted: undefined,
    }));
    setSearchQuery(customer.name);
    setShowDropdown(false);
  };

  const handleSubmit = () => {
    if (!form.customerId || !form.productId) return;
    addAdhocItem({
      customerId: form.customerId,
      productId: form.productId,
      filledDropped: form.filledDropped ?? 0,
      emptyReceived: form.emptyReceived ?? 0,
      filledReceived: form.filledReceived ?? 0,
      cashCollected: form.cashCollected ?? 0,
      ...(form.deductsIncomeTax ? { taxDeducted: form.taxDeducted ?? 0 } : {}),
    }, { onSuccess: onClose });
  };

  const isValid = !!form.customerId && !!form.productId;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="rounded-3xl max-w-md">
        <DialogHeader>
          <DialogTitle className="text-xl font-black flex items-center gap-2">
            <Truck className="h-5 w-5 text-primary" />
            Add Ad-hoc Delivery
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Customer Search */}
          <div className="space-y-2 relative" ref={dropdownRef}>
            <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">
              Customer <span className="text-destructive">*</span>
            </Label>
            <div className="relative">
              <Input
                placeholder="Search by name or code..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setForm((p) => ({ ...p, customerId: '', customerName: '', deductsIncomeTax: false, taxDeducted: undefined }));
                  setShowDropdown(true);
                }}
                onFocus={() => {
                  if (searchQuery.length >= 1) setShowDropdown(true);
                }}
                className="pr-8"
              />
              {isSearching && (
                <Loader2 className="absolute right-2.5 top-2.5 h-4 w-4 animate-spin text-muted-foreground" />
              )}
            </div>
            {showDropdown && searchResults.length > 0 && (
              <div className="absolute z-50 w-full mt-1 bg-popover border border-border rounded-xl shadow-lg max-h-48 overflow-y-auto">
                {searchResults.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="w-full text-left px-3 py-2 text-sm hover:bg-accent transition-colors flex items-center gap-2"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectCustomer(c);
                    }}
                  >
                    <span className="font-semibold">{c.name}</span>
                    {c.customerCode && (
                      <span className="text-[10px] font-mono text-muted-foreground">({c.customerCode})</span>
                    )}
                  </button>
                ))}
              </div>
            )}
            {showDropdown && debouncedQuery.length >= 1 && !isSearching && searchResults.length === 0 && (
              <div className="absolute z-50 w-full mt-1 bg-popover border border-border rounded-xl shadow-lg px-3 py-2 text-sm text-muted-foreground">
                No customers found
              </div>
            )}
          </div>

          {/* Product Select */}
          {products.length > 0 && (
            <div className="space-y-2">
              <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">
                Product <span className="text-destructive">*</span>
              </Label>
              <select
                value={form.productId}
                onChange={(e) => setForm((p) => ({ ...p, productId: e.target.value }))}
                className="w-full h-10 rounded-xl bg-background/50 border border-border/50 text-sm text-foreground dark:text-white px-3 outline-none focus:ring-2 focus:ring-primary/30"
              >
                {products.map((prod) => (
                  <option key={prod.id} value={prod.id} className="bg-background text-foreground dark:text-white">
                    {prod.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Numeric Fields */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">Filled Dropped</Label>
              <Input
                type="number"
                min={0}
                value={form.filledDropped ?? ''}
                onChange={(e) => setForm((p) => ({ ...p, filledDropped: e.target.value === '' ? undefined : Number(e.target.value) }))}
                className="font-mono font-bold"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">Empty Received</Label>
              <Input
                type="number"
                min={0}
                value={form.emptyReceived ?? ''}
                onChange={(e) => setForm((p) => ({ ...p, emptyReceived: e.target.value === '' ? undefined : Number(e.target.value) }))}
                className="font-mono font-bold"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">Filled Received</Label>
              <Input
                type="number"
                min={0}
                value={form.filledReceived ?? ''}
                onChange={(e) => setForm((p) => ({ ...p, filledReceived: e.target.value === '' ? undefined : Number(e.target.value) }))}
                className="font-mono font-bold"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">Cash Collected (₨)</Label>
              <Input
                type="number"
                min={0}
                value={form.cashCollected ?? ''}
                onChange={(e) => setForm((p) => ({ ...p, cashCollected: e.target.value === '' ? undefined : Number(e.target.value) }))}
                className="font-mono font-bold"
              />
            </div>
            {form.deductsIncomeTax && (
              <div className="space-y-2">
                <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">Income Tax Deducted (₨)</Label>
                <Input
                  type="number"
                  min={0}
                  value={form.taxDeducted ?? ''}
                  onChange={(e) => setForm((p) => ({ ...p, taxDeducted: e.target.value === '' ? undefined : Number(e.target.value) }))}
                  className="font-mono font-bold"
                />
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={isPending}>Cancel</Button>
          <Button
            onClick={handleSubmit}
            disabled={isPending || !isValid}
            className="rounded-xl font-bold"
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            Record Delivery
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
