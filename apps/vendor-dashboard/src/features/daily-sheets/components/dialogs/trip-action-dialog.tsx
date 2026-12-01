'use client';

import { RotateCcw, Trash2 } from 'lucide-react';
import type { LoadTrip } from '@water-supply-crm/types';
import { useDeleteTrip, useReopenTrip } from '../../hooks/use-sheet-reset';
import { SheetActionDialog, WarningBox } from './sheet-action-dialog';

export type TripAction = { type: 'reopen' | 'delete'; trip: LoadTrip };

interface TripActionDialogProps {
  /** Null = closed. */
  action: TripAction | null;
  onClose: () => void;
  sheetId: string;
}

export function TripActionDialog({ action, onClose, sheetId }: TripActionDialogProps) {
  const reopen = useReopenTrip(sheetId);
  const remove = useDeleteTrip(sheetId);
  const isDelete = action?.type === 'delete';
  const trip = action?.trip;
  const mutation = isDelete ? remove : reopen;

  return (
    <SheetActionDialog
      open={!!action}
      onClose={onClose}
      title={isDelete ? `Delete Trip ${trip?.tripNumber ?? ''}` : `Reopen Trip ${trip?.tripNumber ?? ''}`}
      icon={isDelete ? Trash2 : RotateCcw}
      confirmLabel={isDelete ? 'Delete Trip' : 'Reopen Trip'}
      isPending={mutation.isPending}
      onConfirm={(reason) => {
        if (trip) mutation.mutate({ loadId: trip.id, reason }, { onSuccess: onClose });
      }}
    >
      {trip && (
        <>
          <div className="rounded-xl border border-border/50 bg-muted/30 px-4 py-3 text-[11px] font-mono font-bold text-muted-foreground flex flex-wrap gap-x-4 gap-y-1">
            <span>Loaded: {trip.loadedFilled}</span>
            {trip.endedAt ? (
              <>
                <span>Returned: {trip.returnedFilled}</span>
                <span>Empties: {trip.collectedEmpty}</span>
                <span>Damaged: {trip.damagedOnVan ?? 0}</span>
                <span>Leaked: {trip.leakedOnVan ?? 0}</span>
              </>
            ) : (
              <span>In progress</span>
            )}
          </div>
          <WarningBox>
            {isDelete ? (
              <>
                <p>The trip is permanently removed and all of its bottle movements are returned to warehouse stock.</p>
                <p>Expenses, crew cash and advances on this trip are kept but become &ldquo;Unassigned&rdquo;.</p>
                <p>A trip with recorded deliveries cannot be deleted — reset the sheet or void them first.</p>
                <p>Wrong loaded quantity or product? Delete the trip and start a new load-out.</p>
              </>
            ) : (
              <p>
                The check-in is undone: returned, empty, damaged and leaked bottles are taken back out of warehouse
                stock and the trip becomes active again. You will need to check it in again.
              </p>
            )}
          </WarningBox>
        </>
      )}
    </SheetActionDialog>
  );
}
