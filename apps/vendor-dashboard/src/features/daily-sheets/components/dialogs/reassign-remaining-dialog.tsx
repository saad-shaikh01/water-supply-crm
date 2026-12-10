'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
  Button, Label, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@water-supply-crm/ui';
import { Loader2, Truck, AlertTriangle, Split } from 'lucide-react';
import type { MoveReason } from '@water-supply-crm/types';
import { useReassignPreview, useReassignRemaining } from '../../hooks/use-daily-sheets';
import { MOVE_REASON_OPTIONS } from '../move-reason';

interface ReassignRemainingDialogProps {
  open: boolean;
  onClose: () => void;
  sheetId: string;
  /** Source sheet's date (ISO) — destination date defaults to it. */
  sourceDate: string;
  onDone?: () => void;
}

const todayStr = () => new Date().toISOString().slice(0, 10);

/**
 * Van Breakdown / Reassign Remaining. One dialog, two modes:
 *  - "All to one van"  → every movable stop goes to a single destination.
 *  - "Split"           → each stop gets its own destination van (shortcuts:
 *                        split evenly in route order, set van for ticked rows).
 * Submits one all-or-nothing request grouped by destination van.
 */
export function ReassignRemainingDialog({ open, onClose, sheetId, sourceDate, onDone }: ReassignRemainingDialogProps) {
  const sourceDay = sourceDate ? sourceDate.slice(0, 10) : todayStr();
  const [date, setDate] = useState(sourceDay);
  const [reason, setReason] = useState<MoveReason | ''>('');
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'single' | 'split'>('single');
  const [singleVanId, setSingleVanId] = useState('');
  const [assign, setAssign] = useState<Record<string, string>>({});
  const [evenVans, setEvenVans] = useState<Set<string>>(new Set());
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [bulkVanId, setBulkVanId] = useState('');

  const { data: preview, isLoading } = useReassignPreview(sheetId, date, open);
  const { mutate: reassign, isPending } = useReassignRemaining(sheetId);

  useEffect(() => {
    if (open) {
      setDate(sourceDay);
      setReason('');
      setNote('');
      setMode('single');
      setSingleVanId('');
      setAssign({});
      setEvenVans(new Set());
      setTicked(new Set());
      setBulkVanId('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const items = useMemo(() => preview?.items ?? [], [preview]);
  const sourceVanId = preview?.sheet.van.id;
  const sameDayAsSource = date === sourceDay;

  // A van is a valid destination unless it's the source van on the source date, or its sheet is closed.
  const vans = useMemo(
    () => (preview?.vans ?? []).filter((v) => !(sameDayAsSource && v.vanId === sourceVanId) && !(v.hasSheetForDate && v.isClosed)),
    [preview, sameDayAsSource, sourceVanId],
  );
  const vanById = useMemo(() => new Map(vans.map((v) => [v.vanId, v])), [vans]);

  const vanLabel = (v: (typeof vans)[number]) =>
    `${v.plateNumber}${v.salesmanName ? ` — ${v.salesmanName}` : ''} · ${
      v.hasSheetForDate ? `${v.pendingStops} pending / ${v.totalStops} stops` : 'new sheet'
    }`;

  // Effective per-item destination for the current mode.
  const effective = (itemId: string) => (mode === 'single' ? singleVanId : assign[itemId] ?? '');
  const unassigned = items.filter((i) => !effective(i.id)).length;

  const groups = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const i of items) {
      const v = mode === 'single' ? singleVanId : assign[i.id];
      if (!v) continue;
      map.set(v, [...(map.get(v) ?? []), i.id]);
    }
    return Array.from(map.entries()).map(([destinationVanId, itemIds]) => ({ destinationVanId, itemIds }));
  }, [items, mode, singleVanId, assign]);

  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  };

  const splitEvenly = () => {
    const targets = vans.filter((v) => evenVans.has(v.vanId));
    if (targets.length === 0 || items.length === 0) return;
    const size = Math.ceil(items.length / targets.length);
    const next: Record<string, string> = {};
    items.forEach((it, idx) => {
      next[it.id] = targets[Math.min(Math.floor(idx / size), targets.length - 1)].vanId;
    });
    setAssign(next);
  };

  const setForTicked = () => {
    if (!bulkVanId || ticked.size === 0) return;
    setAssign((prev) => {
      const next = { ...prev };
      ticked.forEach((id) => { next[id] = bulkVanId; });
      return next;
    });
    setTicked(new Set());
  };

  const canSubmit = !!reason && items.length > 0 && unassigned === 0 && groups.length > 0 && !isPending;

  const submit = () => {
    if (!reason || !canSubmit) return;
    reassign(
      { destinationDate: date, reason, note: note.trim() || undefined, groups },
      { onSuccess: () => { onClose(); onDone?.(); } },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="rounded-3xl max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl font-black flex items-center gap-2">
            <Truck className="h-5 w-5 text-primary" />
            Reassign Remaining Customers
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {isLoading ? (
            <div className="flex items-center justify-center py-10 text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading…
            </div>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">
              No pending customers left on this sheet to reassign.
            </p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 p-4 rounded-2xl bg-accent/20 border border-border/30">
                <div className="space-y-1.5">
                  <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">Reason *</Label>
                  <Select value={reason} onValueChange={(v) => setReason(v as MoveReason)}>
                    <SelectTrigger className="h-10"><SelectValue placeholder="Why are these being reassigned?" /></SelectTrigger>
                    <SelectContent>
                      {MOVE_REASON_OPTIONS.map((o) => (
                        <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">Destination date</Label>
                  <Input
                    type="date"
                    className="h-10"
                    min={todayStr()}
                    value={date}
                    onChange={(e) => { setDate(e.target.value); setSingleVanId(''); setAssign({}); setEvenVans(new Set()); }}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">Note (optional)</Label>
                  <Input maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. engine overheated near Gulshan" />
                </div>
              </div>

              <div className="flex gap-2">
                <Button type="button" size="sm" variant={mode === 'single' ? 'default' : 'outline'} className="rounded-full" onClick={() => setMode('single')}>
                  All to one van
                </Button>
                <Button type="button" size="sm" variant={mode === 'split' ? 'default' : 'outline'} className="rounded-full" onClick={() => setMode('split')}>
                  <Split className="h-3.5 w-3.5 mr-1" /> Split across vans
                </Button>
              </div>

              {vans.length === 0 && (
                <p className="text-xs text-destructive font-medium">No other open van is available for this date.</p>
              )}

              {mode === 'single' ? (
                <div className="space-y-2 p-4 rounded-2xl bg-accent/20 border border-border/30">
                  <Label className="font-bold text-xs uppercase tracking-widest text-muted-foreground">
                    Destination van — all {items.length} customers
                  </Label>
                  <Select value={singleVanId} onValueChange={setSingleVanId}>
                    <SelectTrigger className="h-10"><SelectValue placeholder="Select a van" /></SelectTrigger>
                    <SelectContent>
                      {vans.map((v) => <SelectItem key={v.vanId} value={v.vanId}>{vanLabel(v)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="p-3 rounded-2xl bg-accent/20 border border-border/30 space-y-2">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                      Split evenly (route order) across
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {vans.map((v) => (
                        <label key={v.vanId} className="flex items-center gap-1.5 text-xs rounded-full border border-border/50 px-2.5 py-1 cursor-pointer">
                          <input type="checkbox" checked={evenVans.has(v.vanId)} onChange={() => setEvenVans((s) => toggle(s, v.vanId))} />
                          {v.plateNumber}
                        </label>
                      ))}
                    </div>
                    <Button type="button" size="sm" variant="outline" className="rounded-full" disabled={evenVans.size === 0} onClick={splitEvenly}>
                      Split evenly
                    </Button>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-muted-foreground">{ticked.size} ticked →</span>
                    <Select value={bulkVanId} onValueChange={setBulkVanId}>
                      <SelectTrigger className="h-8 w-56 text-xs"><SelectValue placeholder="Set van for ticked" /></SelectTrigger>
                      <SelectContent>
                        {vans.map((v) => <SelectItem key={v.vanId} value={v.vanId}>{v.plateNumber}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Button type="button" size="sm" variant="outline" className="h-8 rounded-full" disabled={!bulkVanId || ticked.size === 0} onClick={setForTicked}>
                      Apply
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-8 rounded-full" onClick={() => setTicked(new Set(items.map((i) => i.id)))}>
                      Tick all
                    </Button>
                  </div>

                  <ul className="max-h-72 overflow-y-auto space-y-1.5">
                    {items.map((it) => (
                      <li key={it.id} className="flex items-center gap-2 rounded-xl border border-border/40 px-3 py-2 text-xs">
                        <input type="checkbox" checked={ticked.has(it.id)} onChange={() => setTicked((s) => toggle(s, it.id))} />
                        <span className="w-6 text-muted-foreground tabular-nums">{it.sequence}</span>
                        <div className="min-w-0 flex-1">
                          <p className="font-bold truncate">{it.customer.name}</p>
                          {it.customer.address && <p className="text-[10px] text-muted-foreground truncate">{it.customer.address}</p>}
                        </div>
                        <Select value={assign[it.id] ?? ''} onValueChange={(v) => setAssign((p) => ({ ...p, [it.id]: v }))}>
                          <SelectTrigger className="h-8 w-40 text-xs"><SelectValue placeholder="Select van" /></SelectTrigger>
                          <SelectContent>
                            {vans.map((v) => <SelectItem key={v.vanId} value={v.vanId}>{v.plateNumber}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="rounded-xl bg-muted/40 px-3 py-2 text-[11px] space-y-1">
                <p className="font-semibold">
                  {items.length} movable customer{items.length === 1 ? '' : 's'}
                  {preview && preview.notMovableCount > 0 && ` · ${preview.notMovableCount} already delivered/handled stay on this sheet`}
                </p>
                {groups.length > 0 && (
                  <p className="text-muted-foreground">
                    {groups.map((g) => `${vanById.get(g.destinationVanId)?.plateNumber ?? '?'}: ${g.itemIds.length}`).join('  ·  ')}
                    {unassigned > 0 && `  ·  ${unassigned} not assigned yet`}
                  </p>
                )}
              </div>

              <div className="flex gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-300">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <p>
                  Stock does not move automatically. Check this van in to return unloaded stock to the warehouse,
                  and load the destination van separately. Moved deliveries start as Pending on the destination.
                </p>
              </div>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={submit} disabled={!canSubmit} className="rounded-xl font-bold">
            {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            Reassign {items.length > 0 ? `${items.length} Customer${items.length === 1 ? '' : 's'}` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
