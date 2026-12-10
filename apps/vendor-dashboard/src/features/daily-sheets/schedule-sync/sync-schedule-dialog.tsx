'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, Button,
} from '@water-supply-crm/ui';
import { Loader2, RefreshCw, Plus, ArrowRightLeft, Trash2, Info } from 'lucide-react';
import { useApplyScheduleSync, useScheduleSyncPreview } from './use-schedule-sync';

interface Props {
  open: boolean;
  onClose: () => void;
  sheetId: string;
}

const KEPT_TEXT: Record<string, string> = {
  NOT_PENDING: 'delivery already recorded / not pending',
  DELIVERY_RECORDED: 'has a recorded delivery',
  HAS_LINKED_RECORDS: 'has linked issue / conversation / ledger records',
  MOVED_HERE_MANUALLY: 'was moved here manually',
};

function Row({
  checked, onToggle, name, code, note, testId,
}: { checked: boolean; onToggle: () => void; name: string; code: string | null; note?: string; testId: string }) {
  return (
    <label className="flex items-start gap-3 rounded-xl border border-border/40 px-3 py-2 cursor-pointer hover:bg-accent/20">
      <input type="checkbox" className="mt-1 h-4 w-4" checked={checked} onChange={onToggle} data-testid={testId} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold truncate">{name}</span>
        <span className="block text-[11px] text-muted-foreground">{[code, note].filter(Boolean).join(' · ')}</span>
      </span>
    </label>
  );
}

function Section({ icon, title, tone, children }: { icon: React.ReactNode; title: string; tone: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className={`text-[11px] font-black uppercase tracking-widest flex items-center gap-1.5 ${tone}`}>{icon}{title}</p>
      {children}
    </div>
  );
}

export function SyncScheduleDialog({ open, onClose, sheetId }: Props) {
  const { data: plan, isLoading, isError, refetch } = useScheduleSyncPreview(sheetId, open);
  const apply = useApplyScheduleSync(sheetId);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open) setExcluded(new Set());
  }, [open, plan?.planHash]);

  const toggle = (id: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const selectedCount = useMemo(() => {
    if (!plan) return 0;
    return [...plan.add, ...plan.move, ...plan.remove].filter((r) => !excluded.has(r.customerId)).length;
  }, [plan, excluded]);

  const handleApply = () => {
    if (!plan || selectedCount === 0) return;
    apply.mutate(
      { planHash: plan.planHash, excludeCustomerIds: [...excluded] },
      { onSuccess: () => onClose(), onError: () => { void refetch(); } },
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="rounded-3xl max-w-lg max-h-[90vh] overflow-y-auto" data-testid="sync-schedule-dialog">
        <DialogHeader>
          <DialogTitle className="text-xl font-black flex items-center gap-2">
            <RefreshCw className="h-5 w-5 text-primary" /> Sync with delivery schedule
          </DialogTitle>
          <DialogDescription>
            {plan ? `Van ${plan.vanPlate} · ${plan.date.slice(0, 10)}` : 'Compare this sheet with the customers’ current schedule.'}
          </DialogDescription>
        </DialogHeader>

        {isLoading && (
          <div className="py-10 flex justify-center"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
        )}
        {isError && <p className="text-sm text-destructive py-4">Could not load the preview. Please try again.</p>}

        {plan && !plan.eligible && (
          <p className="text-sm text-muted-foreground py-4" data-testid="sync-ineligible">{plan.ineligibleReason}</p>
        )}

        {plan?.eligible && !plan.hasChanges && (
          <p className="text-sm text-muted-foreground py-4" data-testid="sync-uptodate">
            This sheet already matches the delivery schedule. Nothing to change.
          </p>
        )}

        {plan?.eligible && (
          <div className="space-y-4 py-2">
            {plan.add.length > 0 && (
              <Section icon={<Plus className="h-3.5 w-3.5" />} title={`Add (${plan.add.length})`} tone="text-emerald-600">
                {plan.add.map((r) => (
                  <Row key={r.customerId} testId={`sync-add-${r.customerId}`} checked={!excluded.has(r.customerId)}
                    onToggle={() => toggle(r.customerId)} name={r.customerName} code={r.customerCode} note="added at the end of the route" />
                ))}
              </Section>
            )}
            {plan.move.length > 0 && (
              <Section icon={<ArrowRightLeft className="h-3.5 w-3.5" />} title={`Move in (${plan.move.length})`} tone="text-blue-600">
                {plan.move.map((r) => (
                  <Row key={r.customerId} testId={`sync-move-${r.customerId}`} checked={!excluded.has(r.customerId)}
                    onToggle={() => toggle(r.customerId)} name={r.customerName} code={r.customerCode} note={`from van ${r.fromVanPlate}`} />
                ))}
              </Section>
            )}
            {plan.remove.length > 0 && (
              <Section icon={<Trash2 className="h-3.5 w-3.5" />} title={`Remove (${plan.remove.length})`} tone="text-rose-600">
                {plan.remove.map((r) => (
                  <Row key={r.customerId} testId={`sync-remove-${r.customerId}`} checked={!excluded.has(r.customerId)}
                    onToggle={() => toggle(r.customerId)} name={r.customerName} code={r.customerCode} note="no longer scheduled here · untouched stop" />
                ))}
              </Section>
            )}
            {(plan.skipped.length > 0 || plan.kept.length > 0) && (
              <Section icon={<Info className="h-3.5 w-3.5" />} title="Left as is" tone="text-muted-foreground">
                <ul className="text-xs text-muted-foreground space-y-1" data-testid="sync-left-as-is">
                  {plan.skipped.map((s) => (
                    <li key={`s-${s.customerId}`}><b>{s.customerName}</b> — {s.detail}</li>
                  ))}
                  {plan.kept.map((k) => (
                    <li key={`k-${k.itemId}`}><b>{k.customerName}</b> — kept on this sheet: {KEPT_TEXT[k.code] ?? k.code}</li>
                  ))}
                </ul>
              </Section>
            )}
          </div>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" className="rounded-full" onClick={onClose}>Close</Button>
          {plan?.eligible && plan.hasChanges && (
            <Button className="rounded-full font-bold" disabled={selectedCount === 0 || apply.isPending}
              onClick={handleApply} data-testid="sync-apply">
              {apply.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Apply {selectedCount} change{selectedCount === 1 ? '' : 's'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
