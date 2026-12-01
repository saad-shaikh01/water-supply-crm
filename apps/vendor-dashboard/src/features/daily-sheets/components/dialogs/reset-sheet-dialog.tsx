'use client';

import { RotateCcw } from 'lucide-react';
import { useResetSheet, useSheetResetPreview } from '../../hooks/use-sheet-reset';
import { PreviewState, SheetActionDialog, WarningBox } from './sheet-action-dialog';

interface ResetSheetDialogProps {
  open: boolean;
  onClose: () => void;
  sheetId: string;
}

const money = (n: number) => `₨${n.toLocaleString()}`;

export function ResetSheetDialog({ open, onClose, sheetId }: ResetSheetDialogProps) {
  const { data: preview, isLoading, isError, isFetching } = useSheetResetPreview(sheetId, open);
  const { mutate: resetSheet, isPending } = useResetSheet(sheetId);
  const ready = !!preview && !isError;

  const rows: [string, string | number][] = preview
    ? [
        ['Stops to clear', preview.stopsToReset],
        ['Delivered / empty pickup', preview.deliveredStops],
        ['Not available / rescheduled', preview.unsuccessfulStops],
        ['Voided (come back as pending)', preview.voidedStops],
        ['Filled bottles dropped', preview.bottlesDropped],
        ['Empties received', preview.emptiesReceived],
        ['Filled bottles received back', preview.filledReceived],
        ['Cash collected', money(preview.cashCollected)],
        ['Deposit cash collected', money(preview.depositCashCollected)],
      ]
    : [];

  return (
    <SheetActionDialog
      open={open}
      onClose={onClose}
      title="Reset Sheet"
      icon={RotateCcw}
      confirmLabel="Reset Sheet"
      isPending={isPending}
      canConfirm={ready && preview.canReset && !isFetching}
      showReason={!!preview?.canReset}
      onConfirm={(reason) => resetSheet(reason, { onSuccess: onClose })}
    >
      <PreviewState
        isLoading={isLoading}
        isError={isError}
        blockers={preview?.blockers ?? []}
        blockedTitle="This sheet cannot be reset yet:"
      />
      {ready && preview.canReset && (
        <>
          <dl className="rounded-xl border border-border/50 bg-muted/30 px-4 py-3 text-xs space-y-1">
            {rows.map(([label, value]) => (
              <div key={label} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-mono font-bold">{value}</dd>
              </div>
            ))}
          </dl>
          <WarningBox>
            <p>
              Every recorded stop goes back to Pending. Customer balances, bottle wallets and deposits are reversed.
              You will need to enter the correct deliveries again, including any cash already collected.
            </p>
            <p>Trips, expenses, crew cash and advances are kept.</p>
            {preview.receiptsAlreadySent > 0 && (
              <p className="font-black">
                {preview.receiptsAlreadySent} WhatsApp receipt{preview.receiptsAlreadySent === 1 ? ' has' : 's have'} already
                reached customers and cannot be recalled. Recording again sends a new receipt.
              </p>
            )}
            {preview.tripCount > 0 && !preview.hasActiveTrip && (
              <p>All trips are checked in — reopen the latest trip afterwards to record deliveries again.</p>
            )}
          </WarningBox>
        </>
      )}
    </SheetActionDialog>
  );
}
