'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { MapPin, Tag, ShieldOff, LocateFixed, Loader2, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter, SheetDescription,
  Button, Input, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@water-supply-crm/ui';
import { customerSchema, type CustomerInput } from '../schemas';
import { useCreateCustomer, useUpdateCustomer } from '../hooks/use-customers';
import { useAllRoutes, useCreateRoute } from '../../routes/hooks/use-routes';
import { useAllVans } from '../../vans/hooks/use-vans';
import { productsApi } from '../../products/api/products.api';
import { cn } from '@water-supply-crm/ui';
import { reverseGeocode } from '../../../lib/geocoding';
import { useCreateCustomerGroup, useCustomerGroups, useGroupingEnabled } from '../../customer-groups/hooks/use-customer-groups';

interface CustomerFormProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customer?: Record<string, unknown> | null;
}

const DAYS = [
  { label: 'Mon', value: 1 },
  { label: 'Tue', value: 2 },
  { label: 'Wed', value: 3 },
  { label: 'Thu', value: 4 },
  { label: 'Fri', value: 5 },
  { label: 'Sat', value: 6 },
];

// Parse lat/lng from a Google Maps URL
function parseGoogleMapsLatLng(url: string): { latitude?: number; longitude?: number } {
  try {
    const atMatch = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (atMatch) return { latitude: parseFloat(atMatch[1]), longitude: parseFloat(atMatch[2]) };
    const qMatch = url.match(/[?&]q=(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (qMatch) return { latitude: parseFloat(qMatch[1]), longitude: parseFloat(qMatch[2]) };
  } catch {
    // ignore parse errors
  }
  return {};
}

const EMPTY_DEFAULTS: CustomerInput = {
  name: '',
  phoneNumber: '',
  address: '',
  floor: '',
  nearbyLandmark: '',
  deliveryInstructions: '',
  googleMapsUrl: '',
  routeId: '',
  groupId: '',
  subGroupId: '',
  deliverySchedule: [],
  paymentType: 'CASH',
  isBillingExempt: false,
  deductsIncomeTax: false,
  defaultProductId: undefined,
  defaultPrice: undefined,
};

export function CustomerForm({ open, onOpenChange, customer }: CustomerFormProps) {
  const isEdit = !!customer?.id;
  const { mutate: create, isPending: isCreating } = useCreateCustomer();
  const { mutate: update, isPending: isUpdating } = useUpdateCustomer();
  const { mutateAsync: createRoute, isPending: isCreatingRoute } = useCreateRoute();
  const { data: routesResponse } = useAllRoutes();

  const [showNewRoute, setShowNewRoute] = useState(false);
  const [newRouteName, setNewRouteName] = useState('');

  // Optional grouping — the whole section is hidden unless the vendor enabled it.
  const { enabled: groupingEnabled } = useGroupingEnabled();
  const { data: customerGroups } = useCustomerGroups(groupingEnabled && open);
  const { mutateAsync: createGroup, isPending: isCreatingGroup } = useCreateCustomerGroup();
  // 'group' | 'sub' while the inline "new ..." input is open.
  const [newGroupMode, setNewGroupMode] = useState<'group' | 'sub' | null>(null);
  const [newGroupName, setNewGroupName] = useState('');
  const { data: vansResponse } = useAllVans();
  const { data: productsResponse } = useQuery({
    queryKey: ['products-form-list'],
    queryFn: () => productsApi.getAll({ isActive: true, limit: 100 }).then((r) => r.data),
    staleTime: 15 * 60 * 1000,
  });
  const isPending = isCreating || isUpdating;

  const routes = (routesResponse as { data?: any[] } | undefined)?.data ?? [];
  const vans = (vansResponse as { data?: any[] } | undefined)?.data ?? [];
  const allProducts = (productsResponse as { data?: any[] } | undefined)?.data ?? [];
  const activeVans = vans.filter((v: any) => v.isActive !== false);

  const { register, handleSubmit, reset, setValue, watch, getValues, formState: { errors } } = useForm<CustomerInput>({
    resolver: zodResolver(customerSchema),
    defaultValues: EMPTY_DEFAULTS,
  });

  const deliverySchedule = watch('deliverySchedule') || [];
  const googleMapsUrl = watch('googleMapsUrl');
  const [lastSelectedVanId, setLastSelectedVanId] = useState<string | undefined>(undefined);
  const [locating, setLocating] = useState(false);

  const handleGpsCapture = () => {
    if (!navigator.geolocation) {
      toast.error('Geolocation is not supported by your browser');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude } = pos.coords;
        setValue('latitude', latitude);
        setValue('longitude', longitude);
        setValue('googleMapsUrl', `https://www.google.com/maps?q=${latitude},${longitude}`);
        const fetched = await reverseGeocode(latitude, longitude);
        if (fetched) setValue('address', fetched);
        setLocating(false);
      },
      (err) => {
        setLocating(false);
        if (err.code === GeolocationPositionError.PERMISSION_DENIED) {
          toast.error('Location access denied — please allow location in browser settings');
        } else {
          toast.error('Could not get your current location');
        }
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  };

  useEffect(() => {
    if (open && customer) {
      reset({
        name: String(customer.name ?? ''),
        phoneNumber: String(customer.phoneNumber ?? ''),
        address: String(customer.address ?? ''),
        floor: String(customer.floor ?? ''),
        nearbyLandmark: String(customer.nearbyLandmark ?? ''),
        deliveryInstructions: String(customer.deliveryInstructions ?? ''),
        googleMapsUrl: String(customer.googleMapsUrl ?? ''),
        routeId: String((customer.route as { id?: string } | undefined)?.id ?? customer.routeId ?? ''),
        groupId: String((customer.group as { id?: string } | null | undefined)?.id ?? customer.groupId ?? ''),
        subGroupId: String((customer.subGroup as { id?: string } | null | undefined)?.id ?? customer.subGroupId ?? ''),
        deliverySchedule: (customer.deliverySchedules as any[] ?? []).map((s: any) => ({
          dayOfWeek: s.dayOfWeek,
          vanId: s.vanId,
          routeSequence: s.routeSequence ?? undefined,
        })),
        paymentType: (customer.paymentType as 'MONTHLY' | 'CASH') ?? 'CASH',
        isBillingExempt: Boolean(customer.isBillingExempt),
        deductsIncomeTax: Boolean(customer.deductsIncomeTax),
        latitude: customer.latitude ? Number(customer.latitude) : undefined,
        longitude: customer.longitude ? Number(customer.longitude) : undefined,
      });
    } else if (!open) {
      reset(EMPTY_DEFAULTS);
    }
  }, [open, customer, reset]);

  const selectedGroup = customerGroups?.find((g) => g.id === watch('groupId'));

  const handleCreateGroup = async () => {
    const name = newGroupName.trim();
    if (!name || !newGroupMode) return;
    try {
      const created = (await createGroup(
        newGroupMode === 'sub' ? { name, parentId: getValues('groupId') } : { name },
      )) as { id?: string };
      if (created?.id) {
        if (newGroupMode === 'sub') {
          setValue('subGroupId', created.id, { shouldValidate: true });
        } else {
          setValue('groupId', created.id, { shouldValidate: true });
          setValue('subGroupId', '');
        }
      }
      setNewGroupMode(null);
      setNewGroupName('');
    } catch {
      // error toast handled by useCreateCustomerGroup
    }
  };

  const handleCreateRoute = async () => {
    const name = newRouteName.trim();
    if (!name) return;
    try {
      const res = await createRoute({ name });
      const newId = (res as any)?.data?.id ?? (res as any)?.id;
      if (newId) {
        setValue('routeId', newId, { shouldValidate: true });
        setShowNewRoute(false);
        setNewRouteName('');
        toast.success(`Route "${name}" created and selected`);
      }
    } catch {
      // error toast handled by useCreateRoute
    }
  };

  // Auto-select product when only one exists and none is chosen yet (create only — these fields are hidden on edit)
  useEffect(() => {
    if (!isEdit && allProducts.length === 1 && !getValues('defaultProductId')) {
      setValue('defaultProductId', allProducts[0].id);
    }
  }, [allProducts, open, isEdit]);

  // Auto-parse lat/lng when Google Maps URL changes
  useEffect(() => {
    if (googleMapsUrl) {
      const { latitude, longitude } = parseGoogleMapsLatLng(googleMapsUrl);
      if (latitude !== undefined) setValue('latitude', latitude);
      if (longitude !== undefined) setValue('longitude', longitude);
    }
  }, [googleMapsUrl, setValue]);

  const onSubmit = (data: CustomerInput) => {
    const { groupId, subGroupId, ...rest } = data;
    const payload = {
      ...rest,
      // Grouping fields are only sent when grouping is on. On edit an empty pick sends null so
      // the customer can be taken out of a group; on create an empty pick is simply omitted.
      ...(groupingEnabled
        ? {
            groupId: groupId || (isEdit ? null : undefined),
            subGroupId: groupId && subGroupId ? subGroupId : isEdit ? null : undefined,
          }
        : {}),
      routeId: data.routeId || undefined,
      floor: data.floor || undefined,
      nearbyLandmark: data.nearbyLandmark || undefined,
      deliveryInstructions: data.deliveryInstructions || undefined,
      googleMapsUrl: data.googleMapsUrl || undefined,
      defaultProductId: data.defaultProductId || undefined,
      defaultPrice: (data.defaultPrice !== undefined && !isNaN(data.defaultPrice)) ? data.defaultPrice : undefined,
    };
    if (isEdit) {
      update({ id: String(customer!.id), data: payload }, { onSuccess: () => onOpenChange(false) });
    } else {
      create(payload, { onSuccess: () => onOpenChange(false) });
    }
  };

  const findFirstErrorMessage = (node: unknown): string | undefined => {
    if (!node || typeof node !== 'object') return undefined;
    if ('message' in node && typeof (node as { message?: unknown }).message === 'string') {
      return (node as { message: string }).message;
    }
    for (const value of Object.values(node as Record<string, unknown>)) {
      const found = findFirstErrorMessage(value);
      if (found) return found;
    }
    return undefined;
  };

  const onInvalid = (formErrors: typeof errors) => {
    toast.error(findFirstErrorMessage(formErrors) ?? 'Please fix the highlighted fields before submitting');
  };

  const isDayActive = (day: number) => deliverySchedule.some((s) => s.dayOfWeek === day);

  const toggleDay = (day: number) => {
    const current = [...deliverySchedule];
    const idx = current.findIndex((s) => s.dayOfWeek === day);
    if (idx > -1) {
      current.splice(idx, 1);
    } else {
      current.push({ dayOfWeek: day, vanId: lastSelectedVanId ?? activeVans[0]?.id ?? '', routeSequence: undefined });
    }
    setValue('deliverySchedule', current, { shouldValidate: true });
  };

  const updateDayVan = (day: number, vanId: string) => {
    setLastSelectedVanId(vanId);
    const current = [...deliverySchedule];
    const idx = current.findIndex((s) => s.dayOfWeek === day);
    if (idx > -1) {
      current[idx] = { ...current[idx], vanId };
      setValue('deliverySchedule', current, { shouldValidate: true });
    }
  };

  const updateDaySequence = (day: number, seq: string) => {
    const current = [...deliverySchedule];
    const idx = current.findIndex((s) => s.dayOfWeek === day);
    if (idx > -1) {
      const parsed = parseInt(seq, 10);
      current[idx] = { ...current[idx], routeSequence: isNaN(parsed) ? undefined : parsed };
      setValue('deliverySchedule', current, { shouldValidate: true });
    }
  };

  const getDayEntry = (day: number) => deliverySchedule.find((s) => s.dayOfWeek === day);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto bg-background/95 backdrop-blur-xl border-l border-border/50">
        <SheetHeader className="pb-6 border-b">
          <SheetTitle className="text-2xl font-bold">{isEdit ? 'Update Customer' : 'New Customer'}</SheetTitle>
          <SheetDescription>
            {isEdit
              ? `Editing ${String(customer?.name ?? '')} · Code: ${String(customer?.customerCode ?? '')}`
              : 'Fill in the details to onboard a new customer. Code is auto-generated.'}
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={handleSubmit(onSubmit, onInvalid)} className="space-y-6 py-6 px-1">

          {/* ── Basic Info ─────────────────────────────── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-sm font-semibold">Full Name <span className="text-destructive">*</span></Label>
              <Input placeholder="Ahmed Ali" className="bg-accent/30 border-border/50 focus:border-primary/50 transition-all" {...register('name')} />
              {errors.name && <p className="text-[11px] font-medium text-destructive">{errors.name.message}</p>}
            </div>
            <div className="space-y-2">
              <Label className="text-sm font-semibold">Phone Number <span className="text-destructive">*</span></Label>
              <Input placeholder="0300-1234567" className="bg-accent/30 border-border/50 focus:border-primary/50 transition-all" {...register('phoneNumber')} />
              {errors.phoneNumber && <p className="text-[11px] font-medium text-destructive">{errors.phoneNumber.message}</p>}
            </div>
          </div>

          {/* ── Location ───────────────────────────────── */}
          <div className="space-y-4 p-4 rounded-2xl bg-accent/10 border border-border/30">
            <p className="text-xs font-black uppercase tracking-widest text-muted-foreground flex items-center gap-2">
              <MapPin className="h-3.5 w-3.5 text-primary" /> Location
            </p>

            <div className="space-y-2">
              <Label className="text-sm font-semibold">Address <span className="text-destructive">*</span></Label>
              <Input placeholder="House No / Building, Street, Area" className="bg-background/50 border-border/50 focus:border-primary/50 transition-all" {...register('address')} />
              {errors.address && <p className="text-[11px] font-medium text-destructive">{errors.address.message}</p>}
            </div>

            {/* GPS quick-fill */}
            <button
              type="button"
              onClick={handleGpsCapture}
              disabled={locating || isPending}
              className="w-full flex items-center justify-center gap-2 h-10 rounded-xl border border-dashed border-primary/40 bg-primary/5 hover:bg-primary/10 hover:border-primary/60 transition-all disabled:opacity-50 disabled:cursor-not-allowed text-sm font-bold text-primary"
            >
              {locating ? (
                <><Loader2 className="h-4 w-4 animate-spin" /> Locating &amp; fetching address…</>
              ) : (
                <><LocateFixed className="h-4 w-4" /> Use Current Location</>
              )}
            </button>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label className="text-sm font-semibold">Floor / Unit</Label>
                <Input placeholder="2nd Floor, Flat 3B" className="bg-background/50 border-border/50 focus:border-primary/50 transition-all" {...register('floor')} />
              </div>
              <div className="space-y-2">
                <Label className="text-sm font-semibold">Nearby Landmark</Label>
                <Input placeholder="Near McDonald's" className="bg-background/50 border-border/50 focus:border-primary/50 transition-all" {...register('nearbyLandmark')} />
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-sm font-semibold">Delivery Instructions</Label>
              <textarea
                placeholder="e.g. Call before arriving, Leave at gate, Ring bell twice..."
                rows={2}
                className="flex w-full rounded-md border border-border/50 bg-background/50 px-3 py-2 text-sm placeholder:text-muted-foreground focus:outline-none focus:border-primary/50 transition-all resize-none"
                {...register('deliveryInstructions')}
              />
            </div>

            <div className="space-y-2">
              <Label className="text-sm font-semibold flex items-center gap-2">
                Google Maps Link
                <span className="text-[10px] font-normal text-muted-foreground">(auto-extracts coordinates)</span>
              </Label>
              <Input
                placeholder="Paste Google Maps share URL here..."
                className="bg-background/50 border-border/50 focus:border-primary/50 transition-all text-sm"
                {...register('googleMapsUrl')}
              />
              {errors.googleMapsUrl && <p className="text-[11px] font-medium text-destructive">{errors.googleMapsUrl.message}</p>}
              {watch('latitude') && watch('longitude') && (
                <p className="text-[11px] text-emerald-500 font-semibold">
                  ✓ Coordinates detected: {watch('latitude')?.toFixed(5)}, {watch('longitude')?.toFixed(5)}
                </p>
              )}
            </div>
          </div>

          {/* ── Service ────────────────────────────────── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-sm font-semibold">Route <span className="text-muted-foreground font-normal text-xs">(optional)</span></Label>
              <Select
                value={watch('routeId') ?? ''}
                onValueChange={(v) => {
                  if (v === '__new__') {
                    setShowNewRoute(true);
                    setValue('routeId', '', { shouldValidate: false });
                  } else {
                    setShowNewRoute(false);
                    setValue('routeId', v, { shouldValidate: true });
                  }
                }}
              >
                <SelectTrigger className="bg-accent/30 border-border/50 focus:border-primary/50 transition-all">
                  <SelectValue placeholder="Select route (optional)" />
                </SelectTrigger>
                <SelectContent className="rounded-xl border-border/50 shadow-2xl">
                  {routes.map((r: any) => (
                    <SelectItem key={r.id} value={r.id} className="rounded-lg">{r.name}</SelectItem>
                  ))}
                  <SelectItem value="__new__" className="rounded-lg text-primary font-semibold">
                    <span className="flex items-center gap-1.5"><Plus className="h-3.5 w-3.5" />Create new route...</span>
                  </SelectItem>
                </SelectContent>
              </Select>
              {showNewRoute && (
                <div className="flex gap-2 items-center">
                  <Input
                    autoFocus
                    placeholder="Route name (e.g. DHA Phase 5)"
                    value={newRouteName}
                    onChange={(e) => setNewRouteName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateRoute(); } }}
                    className="h-9 text-sm"
                  />
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleCreateRoute}
                    disabled={!newRouteName.trim() || isCreatingRoute}
                    className="shrink-0 h-9"
                  >
                    {isCreatingRoute ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Create'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => { setShowNewRoute(false); setNewRouteName(''); }}
                    className="shrink-0 h-9 px-2"
                  >
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
              {errors.routeId && <p className="text-[11px] font-medium text-destructive">{errors.routeId.message}</p>}
            </div>

            {groupingEnabled && (
              <div className="space-y-2 sm:col-span-2 rounded-xl border border-border/50 p-3">
                <Label className="text-sm font-semibold">Group <span className="text-muted-foreground font-normal text-xs">(optional)</span></Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Select
                    value={watch('groupId') || 'none'}
                    onValueChange={(v) => {
                      if (v === '__new__') {
                        setNewGroupMode('group');
                        setNewGroupName('');
                        return;
                      }
                      setNewGroupMode(null);
                      setValue('groupId', v === 'none' ? '' : v, { shouldValidate: true });
                      // The old sub-group belonged to the previous group.
                      setValue('subGroupId', '');
                    }}
                  >
                    <SelectTrigger className="bg-accent/30 border-border/50"><SelectValue placeholder="No group" /></SelectTrigger>
                    <SelectContent className="rounded-xl border-border/50 shadow-2xl">
                      <SelectItem value="none" className="rounded-lg">No group</SelectItem>
                      {(customerGroups ?? []).map((g) => (
                        <SelectItem key={g.id} value={g.id} className="rounded-lg">{g.name}</SelectItem>
                      ))}
                      <SelectItem value="__new__" className="rounded-lg text-primary font-semibold">
                        <span className="flex items-center gap-1.5"><Plus className="h-3.5 w-3.5" />Create new group...</span>
                      </SelectItem>
                    </SelectContent>
                  </Select>

                  {watch('groupId') && (
                    <Select
                      value={watch('subGroupId') || 'none'}
                      onValueChange={(v) => {
                        if (v === '__new__') {
                          setNewGroupMode('sub');
                          setNewGroupName('');
                          return;
                        }
                        setNewGroupMode(null);
                        setValue('subGroupId', v === 'none' ? '' : v, { shouldValidate: true });
                      }}
                    >
                      <SelectTrigger className="bg-accent/30 border-border/50"><SelectValue placeholder="No sub-group" /></SelectTrigger>
                      <SelectContent className="rounded-xl border-border/50 shadow-2xl">
                        <SelectItem value="none" className="rounded-lg">No sub-group</SelectItem>
                        {(selectedGroup?.subGroups ?? []).map((s) => (
                          <SelectItem key={s.id} value={s.id} className="rounded-lg">{s.name}</SelectItem>
                        ))}
                        <SelectItem value="__new__" className="rounded-lg text-primary font-semibold">
                          <span className="flex items-center gap-1.5"><Plus className="h-3.5 w-3.5" />Create new sub-group...</span>
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                </div>
                {newGroupMode && (
                  <div className="flex gap-2 items-center">
                    <Input
                      autoFocus
                      placeholder={newGroupMode === 'sub' ? 'Sub-group name' : 'Group name'}
                      value={newGroupName}
                      onChange={(e) => setNewGroupName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateGroup(); } }}
                      className="h-9 text-sm"
                    />
                    <Button type="button" size="sm" onClick={handleCreateGroup} disabled={!newGroupName.trim() || isCreatingGroup} className="shrink-0 h-9">
                      {isCreatingGroup ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Create'}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => { setNewGroupMode(null); setNewGroupName(''); }} className="shrink-0 h-9 px-2">
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2">
              <Label className="text-sm font-semibold">Payment Type <span className="text-destructive">*</span></Label>
              <Select value={watch('paymentType')} onValueChange={(v) => setValue('paymentType', v as 'MONTHLY' | 'CASH', { shouldValidate: true })}>
                <SelectTrigger className="bg-accent/30 border-border/50 focus:border-primary/50 transition-all">
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
                <SelectContent className="rounded-xl border-border/50 shadow-2xl">
                  <SelectItem value="CASH" className="rounded-lg">Cash (Per Delivery)</SelectItem>
                  <SelectItem value="MONTHLY" className="rounded-lg">Monthly Billing</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* ── Billing Exempt Toggle ──────────────────── */}
          <button
            type="button"
            onClick={() => setValue('isBillingExempt', !watch('isBillingExempt'), { shouldValidate: true })}
            className={cn(
              'w-full flex items-center gap-3 rounded-xl border p-3.5 transition-all text-left',
              watch('isBillingExempt')
                ? 'border-amber-500/40 bg-amber-500/10'
                : 'border-border/40 bg-accent/10 hover:border-border/60'
            )}
          >
            <div className={cn(
              'relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 transition-colors',
              watch('isBillingExempt') ? 'bg-amber-500 border-amber-500' : 'bg-muted border-muted-foreground/30'
            )}>
              <span className={cn(
                'pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200',
                watch('isBillingExempt') ? 'translate-x-4' : 'translate-x-0'
              )} />
            </div>
            <div className="flex-1 min-w-0">
              <p className={cn(
                'text-sm font-semibold flex items-center gap-1.5',
                watch('isBillingExempt') ? 'text-amber-600' : 'text-foreground'
              )}>
                <ShieldOff className="h-3.5 w-3.5" />
                Billing Exempt (Free Customer)
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Deliveries will be recorded but no charges applied. Bottle wallet still tracked.
              </p>
            </div>
          </button>

          {/* ── Income Tax Toggle ──────────────────────── */}
          <button
            type="button"
            role="switch"
            aria-checked={!!watch('deductsIncomeTax')}
            onClick={() => setValue('deductsIncomeTax', !watch('deductsIncomeTax'), { shouldValidate: true })}
            className={cn(
              'w-full flex items-center gap-3 rounded-xl border p-3.5 transition-all text-left',
              watch('deductsIncomeTax')
                ? 'border-primary/40 bg-primary/10'
                : 'border-border/40 bg-accent/10 hover:border-border/60'
            )}
          >
            <div className={cn(
              'relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 transition-colors',
              watch('deductsIncomeTax') ? 'bg-primary border-primary' : 'bg-muted border-muted-foreground/30'
            )}>
              <span className={cn(
                'pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200',
                watch('deductsIncomeTax') ? 'translate-x-4' : 'translate-x-0'
              )} />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-foreground">Deducts Income Tax</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Customer withholds income tax from the bill. Payments get a separate &quot;tax deducted&quot; field.
              </p>
            </div>
          </button>

          {/* ── Default Pricing (create only) ─────────── */}
          {!isEdit && (
            <div className="space-y-4 p-4 rounded-2xl bg-accent/10 border border-border/30">
              <p className="text-xs font-black uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                <Tag className="h-3.5 w-3.5 text-primary" /> Default Pricing
                <span className="font-normal normal-case tracking-normal text-[10px]">(optional)</span>
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="text-sm font-semibold">Product</Label>
                  <Select
                    value={watch('defaultProductId') ?? ''}
                    onValueChange={(v) => setValue('defaultProductId', v || undefined, { shouldValidate: true })}
                  >
                    <SelectTrigger className="bg-background/50 border-border/50 focus:border-primary/50 transition-all">
                      <SelectValue placeholder="Select product..." />
                    </SelectTrigger>
                    <SelectContent className="rounded-xl border-border/50 shadow-2xl">
                      {allProducts.map((p: any) => (
                        <SelectItem key={p.id} value={p.id} className="rounded-lg">
                          {p.name} (Base: ₨{p.basePrice})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {errors.defaultProductId && <p className="text-[11px] font-medium text-destructive">{errors.defaultProductId.message}</p>}
                </div>
                <div className="space-y-2">
                  <Label className="text-sm font-semibold">Custom Price (₨)</Label>
                  <Input
                    type="number"
                    placeholder="e.g. 180"
                    min={0}
                    disabled={!watch('defaultProductId')}
                    className="bg-background/50 border-border/50 focus:border-primary/50 transition-all disabled:opacity-40"
                    {...register('defaultPrice', { valueAsNumber: true })}
                  />
                  {errors.defaultPrice && <p className="text-[11px] font-medium text-destructive">{errors.defaultPrice.message}</p>}
                </div>
              </div>
            </div>
          )}

          {/* ── Delivery Schedule Builder ───────────────── */}
          <div className="space-y-3 p-4 rounded-2xl bg-accent/10 border border-border/30">
            <Label className="text-sm font-semibold">
              Delivery Schedule <span className="text-destructive">*</span>
              <span className="ml-1 text-[10px] font-normal text-muted-foreground">(select days &amp; assign vans)</span>
            </Label>
            <div className="space-y-2">
              {DAYS.map((day) => {
                const active = isDayActive(day.value);
                const entry = getDayEntry(day.value);
                return (
                  <div key={day.value} className={cn(
                    'flex items-center gap-3 rounded-xl border p-2.5 transition-all',
                    active
                      ? 'border-primary/30 bg-primary/5'
                      : 'border-border/40 bg-background/50 opacity-60'
                  )}>
                    {/* Day toggle */}
                    <button
                      type="button"
                      onClick={() => toggleDay(day.value)}
                      className={cn(
                        'min-w-[44px] py-1.5 text-xs font-black rounded-lg border transition-all',
                        active
                          ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                          : 'bg-background text-muted-foreground border-border/50 hover:border-primary/50'
                      )}
                    >
                      {day.label}
                    </button>

                    {active && (
                      <>
                        {/* Van selector */}
                        <div className="flex-1 min-w-0">
                          <Select
                            value={entry?.vanId ?? ''}
                            onValueChange={(v) => updateDayVan(day.value, v)}
                          >
                            <SelectTrigger className="h-8 text-xs bg-background/80 border-border/50">
                              <SelectValue placeholder="Select van..." />
                            </SelectTrigger>
                            <SelectContent className="rounded-xl border-border/50 shadow-2xl">
                              {activeVans.map((v: any) => (
                                <SelectItem key={v.id} value={v.id} className="text-xs rounded-lg">
                                  {v.plateNumber}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        {/* Sequence input */}
                        <div className="w-16">
                          <Input
                            type="number"
                            placeholder="Seq"
                            min={1}
                            className="h-8 text-xs text-center bg-background/80 border-border/50 px-1"
                            value={entry?.routeSequence ?? ''}
                            onChange={(e) => updateDaySequence(day.value, e.target.value)}
                          />
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
            {errors.deliverySchedule && (
              <p className="text-[11px] font-medium text-destructive">
                {typeof errors.deliverySchedule.message === 'string'
                  ? errors.deliverySchedule.message
                  : 'Add at least one delivery day'}
              </p>
            )}
          </div>

          <SheetFooter className="pt-6 border-t gap-3 sm:gap-0">
            <Button type="button" variant="ghost" className="hover:bg-accent" onClick={() => onOpenChange(false)}>
              Discard
            </Button>
            <Button type="submit" className="min-w-[140px] shadow-lg shadow-primary/20" disabled={isPending}>
              {isPending ? (
                <span className="flex items-center gap-2">
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-primary-foreground border-t-transparent" />
                  Saving...
                </span>
              ) : isEdit ? 'Update Customer' : 'Onboard Customer'}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
