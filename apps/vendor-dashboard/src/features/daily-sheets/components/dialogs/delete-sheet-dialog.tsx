'use client';

import { Trash2 } from 'lucide-react';
import { useDeleteSheet, useSheetDeletePreview } from '../../hooks/use-sheet-reset';
import { PreviewState, SheetActionDialog, WarningBox } from './sheet-action-dialog';

interface DeleteSheetDialogProps {
  open: boolean;
  onClose: () => void;
  sheetId: string;
  /** Called after the sheet is gone — the page it was opened from must navigate away. */
  onDeleted: () => void;
}

export function DeleteSheetDialog({ open, onClose, sheetId, onDeleted }: DeleteSheetDialogProps) {
  const { data: preview, isLoading, isError, isFetching } = useSheetDeletePreview(sheetId, open);
  const { mutate: deleteSheet, isPending } = useDeleteSheet(sheetId);
  const ready = !!preview && !isError;

  return (
    <SheetActionDialog
      open={open}
      onClose={onClose}
      title="Delete Sheet"
      icon={Trash2}
      confirmLabel="Delete Sheet"
      isPending={isPending}
      canConfirm={ready && preview.canDelete && !isFetching}
      showReason={!!preview?.canDelete}
      onConfirm={(reason) => deleteSheet(reason, { onSuccess: onDeleted })}
    >
      <PreviewState
        isLoading={isLoading}
        isError={isError}
        blockers={preview?.blockers ?? []}
        blockedTitle="This sheet cannot be deleted yet:"
      />
      {ready && preview.canDelete && (
        <WarningBox>
          <p>
            This sheet and its {preview.stopCount} stop{preview.stopCount === 1 ? '' : 's'} will be permanently deleted.
            Afterwards you can generate it again for the same date and van.
          </p>
          {preview.ordersToRequeue > 0 && (
            <p>{preview.ordersToRequeue} on-demand order(s) go back to the queue for the next generation.</p>
          )}
          {preview.carriedStopsToRestore > 0 && (
            <p>{preview.carriedStopsToRestore} rescheduled stop(s) are returned to their earlier sheet.</p>
          )}
          {preview.vehicleCheckCount > 0 && (
            <p>
              {preview.vehicleCheckCount} vehicle check{preview.vehicleCheckCount === 1 ? '' : 's'} (odometer reading)
              will be deleted with the sheet.
            </p>
          )}
          {preview.odometerRollbacks.map((r) => (
            <p key={r.vehicleId}>
              {r.plateNumber || 'Vehicle'} odometer goes back from {r.from.toLocaleString()} km to {r.to.toLocaleString()}{' '}
              km.
            </p>
          ))}
        </WarningBox>
      )}
    </SheetActionDialog>
  );
}
