'use client';

import { useEffect, useState, type ReactNode } from 'react';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
  Button, Label,
} from '@water-supply-crm/ui';
import { AlertTriangle, Loader2, type LucideIcon } from 'lucide-react';

export const REASON_MIN_LENGTH = 3;

interface SheetActionDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  icon: LucideIcon;
  confirmLabel: string;
  isPending: boolean;
  /** False while the preview is loading, failed, or lists blockers. */
  canConfirm?: boolean;
  /** Hidden when the action cannot be performed at all. */
  showReason?: boolean;
  onConfirm: (reason: string) => void;
  children: ReactNode;
}

/** Shared shell of the destructive "cancel & redo" dialogs: details + mandatory reason + confirm. */
export function SheetActionDialog({
  open, onClose, title, icon: Icon, confirmLabel, isPending,
  canConfirm = true, showReason = true, onConfirm, children,
}: SheetActionDialogProps) {
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (open) setReason('');
  }, [open]);

  const trimmed = reason.trim();
  const isValid = canConfirm && trimmed.length >= REASON_MIN_LENGTH;

  return (
    <Dialog open={open} onOpenChange={(o) => !o && !isPending && onClose()}>
      <DialogContent className="rounded-3xl max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl font-black flex items-center gap-2">
            <Icon className="h-5 w-5 text-destructive" />
            {title}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {children}

          {showReason && (
            <div className="space-y-2">
              <Label htmlFor="sheet-action-reason" className="font-bold text-xs uppercase tracking-widest text-muted-foreground">
                Reason <span className="text-destructive">*</span>
              </Label>
              <textarea
                id="sheet-action-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={500}
                rows={3}
                placeholder="Why is this being undone?"
                className="w-full rounded-xl bg-background/50 border border-border/50 text-sm text-foreground dark:text-white px-3 py-2 outline-none focus:ring-2 focus:ring-destructive/30 resize-none placeholder:text-muted-foreground"
              />
              {trimmed.length > 0 && trimmed.length < REASON_MIN_LENGTH && (
                <p className="text-[11px] text-destructive">Reason must be at least {REASON_MIN_LENGTH} characters.</p>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={isPending}>Cancel</Button>
          <Button
            variant="destructive"
            onClick={() => isValid && onConfirm(trimmed)}
            disabled={isPending || !isValid}
            className="rounded-xl font-bold"
          >
            {isPending && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function WarningBox({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 flex items-start gap-3">
      <AlertTriangle className="h-4 w-4 text-destructive shrink-0 mt-0.5" />
      <div className="text-xs text-destructive font-medium leading-relaxed space-y-1.5">{children}</div>
    </div>
  );
}

/** Loading / error / blocked states shared by the two preview-driven dialogs. */
export function PreviewState({
  isLoading, isError, blockers, blockedTitle,
}: {
  isLoading: boolean;
  isError: boolean;
  blockers: string[];
  blockedTitle: string;
}) {
  if (isLoading) {
    return (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" /> Checking this sheet…
      </p>
    );
  }
  if (isError) {
    return <WarningBox><p>Could not check this sheet. Close the dialog and try again.</p></WarningBox>;
  }
  if (blockers.length === 0) return null;
  return (
    <WarningBox>
      <p className="font-black">{blockedTitle}</p>
      <ul className="list-disc pl-4 space-y-1">
        {blockers.map((b) => <li key={b}>{b}</li>)}
      </ul>
    </WarningBox>
  );
}
