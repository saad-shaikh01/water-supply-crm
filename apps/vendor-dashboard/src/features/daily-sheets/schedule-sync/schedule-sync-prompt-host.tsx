'use client';

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, Button } from '@water-supply-crm/ui';
import { Loader2, RefreshCw } from 'lucide-react';
import { usePermissions } from '../../authz/hooks/use-permissions';
import { useScheduleSyncStore } from './schedule-sync.store';
import { useCreateScheduleSyncSheet, useScheduleSyncHints } from './use-schedule-sync';
import { SyncScheduleDialog } from './sync-schedule-dialog';

/**
 * Mounted once in the dashboard layout. After a customer's delivery schedule is
 * edited it asks the server which of today's open sheets are now out of date and,
 * only if there are any, offers to review them. Never applies anything by itself.
 */
export function ScheduleSyncPromptHost() {
  const { can } = usePermissions();
  const canSync = can('daily_sheets:update');
  const canCreate = can('daily_sheets:generate');
  const { customerIds, reviewSheetId, review, dismiss } = useScheduleSyncStore();
  const { data } = useScheduleSyncHints(customerIds, canSync && !!customerIds);
  const createSheet = useCreateScheduleSyncSheet();

  const hasHints = !!data && (data.sheets.length > 0 || data.missingSheets.length > 0);
  const promptOpen = !!customerIds && hasHints && !reviewSheetId;

  return (
    <>
      <Dialog open={promptOpen} onOpenChange={(o) => { if (!o) dismiss(); }}>
        <DialogContent className="rounded-3xl max-w-md" data-testid="schedule-sync-prompt">
          <DialogHeader>
            <DialogTitle className="text-lg font-black flex items-center gap-2">
              <RefreshCw className="h-5 w-5 text-primary" /> Apply to today&apos;s sheets?
            </DialogTitle>
            <DialogDescription>
              The schedule was saved. These open sheets no longer match it — nothing is changed until you review and apply.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            {data?.missingSheets.map((m) => (
              <div key={m.vanId} className="rounded-xl border border-border/40 px-3 py-2 flex items-center gap-3" data-testid={`prompt-missing-${m.vanId}`}>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold">Van {m.vanPlate} has no sheet today</p>
                  <p className="text-[11px] text-muted-foreground truncate">{m.customerCount} scheduled: {m.customerNames.join(', ')}</p>
                </div>
                {canCreate && (
                  <Button size="sm" className="rounded-full" disabled={createSheet.isPending}
                    onClick={() => createSheet.mutate(m.vanId)}>
                    {createSheet.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}Create sheet
                  </Button>
                )}
              </div>
            ))}
            {data?.sheets.map((s) => (
              <div key={s.sheetId} className="rounded-xl border border-border/40 px-3 py-2 flex items-center gap-3" data-testid={`prompt-sheet-${s.sheetId}`}>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold">Van {s.vanPlate} · {String(s.date).slice(0, 10)}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {[s.addCount ? `${s.addCount} add` : '', s.moveCount ? `${s.moveCount} move in` : '', s.removeCount ? `${s.removeCount} remove` : ''].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <Button size="sm" variant="outline" className="rounded-full" onClick={() => review(s.sheetId)}>Review</Button>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" className="rounded-full" onClick={dismiss}>Not now</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {reviewSheetId && (
        <SyncScheduleDialog open sheetId={reviewSheetId} onClose={() => review(null)} />
      )}
    </>
  );
}
