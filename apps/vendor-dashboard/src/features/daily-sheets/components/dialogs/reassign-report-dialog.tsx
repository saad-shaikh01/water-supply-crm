'use client';

import { useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, Input, Label,
} from '@water-supply-crm/ui';
import { Loader2, BarChart3 } from 'lucide-react';
import type { MoveReason } from '@water-supply-crm/types';
import { useReassignReport } from '../../hooks/use-daily-sheets';
import { MOVE_REASON_LABELS } from '../move-reason';

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Reason-tagged van-to-van reassignments over a date range (by when they were moved). */
export function ReassignReportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const now = new Date();
  const [from, setFrom] = useState(iso(new Date(now.getFullYear(), now.getMonth(), 1)));
  const [to, setTo] = useState(iso(now));
  const { data, isLoading } = useReassignReport(from, to, open);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="rounded-3xl max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl font-black flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-primary" /> Van Reassign Report
          </DialogTitle>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">From</Label>
            <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label className="text-xs font-bold uppercase tracking-widest text-muted-foreground">To</Label>
            <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>

        {isLoading || !data ? (
          <div className="flex justify-center py-8 text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : data.totalMoved === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6">No reason-tagged reassignments in this period.</p>
        ) : (
          <div className="space-y-4">
            <p className="text-sm">
              <span className="font-black">{data.totalMoved}</span> customers moved in{' '}
              <span className="font-black">{data.reassignBatches}</span> reassign action{data.reassignBatches === 1 ? '' : 's'}
            </p>

            <div className="rounded-2xl border border-border/40 divide-y divide-border/40">
              {Object.entries(data.byReason).map(([reason, count]) => (
                <div key={reason} className="flex justify-between px-4 py-2 text-sm">
                  <span>{MOVE_REASON_LABELS[reason as MoveReason] ?? reason}</span>
                  <span className="font-bold tabular-nums">{count}</span>
                </div>
              ))}
            </div>

            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground mb-1.5">Customers moved out, by van</p>
              <div className="rounded-2xl border border-border/40 divide-y divide-border/40">
                {data.byVan.map((v) => (
                  <div key={v.vanId} className="px-4 py-2 text-sm">
                    <div className="flex justify-between">
                      <span className="font-bold">{v.plateNumber}</span>
                      <span className="font-bold tabular-nums">{v.total}</span>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {Object.entries(v.byReason).map(([r, c]) => `${MOVE_REASON_LABELS[r as MoveReason] ?? r}: ${c}`).join(' · ')}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
