'use client';

import { useState } from 'react';
import { Button } from '@water-supply-crm/ui';
import { RefreshCw } from 'lucide-react';
import { useScheduleSyncPreview } from './use-schedule-sync';
import { SyncScheduleDialog } from './sync-schedule-dialog';

/**
 * Shown on an OPEN route sheet only when its customers differ from the current
 * delivery schedule. Renders nothing otherwise (and on any error), so it can
 * never get in the way of the sheet screen.
 */
export function ScheduleSyncBanner({ sheetId, enabled }: { sheetId: string; enabled: boolean }) {
  const { data } = useScheduleSyncPreview(sheetId, enabled);
  const [open, setOpen] = useState(false);

  if (!enabled || !data?.eligible || !data.hasChanges) return null;
  const parts = [
    data.add.length ? `${data.add.length} to add` : '',
    data.move.length ? `${data.move.length} to move in` : '',
    data.remove.length ? `${data.remove.length} to remove` : '',
  ].filter(Boolean);

  return (
    <>
      <div className="rounded-2xl border border-blue-500/40 bg-blue-500/10 px-4 py-3 flex items-center gap-3 flex-wrap" data-testid="schedule-sync-banner">
        <RefreshCw className="h-5 w-5 text-blue-500 flex-shrink-0" />
        <div className="flex-1 min-w-[200px]">
          <p className="text-sm font-bold text-blue-700 dark:text-blue-400">Schedule changed after this sheet was generated</p>
          <p className="text-xs text-muted-foreground mt-0.5">{parts.join(' · ')}</p>
        </div>
        <Button size="sm" className="rounded-full font-bold" onClick={() => setOpen(true)}>Review &amp; Sync</Button>
      </div>
      <SyncScheduleDialog open={open} onClose={() => setOpen(false)} sheetId={sheetId} />
    </>
  );
}
