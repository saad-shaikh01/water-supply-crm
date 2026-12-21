'use client';

import { CheckCircle2, Loader2, Smartphone } from 'lucide-react';
import { Button } from '@water-supply-crm/ui';
import { useEmbeddedSignup } from '../hooks/use-embedded-signup';

/**
 * "Connect with WhatsApp Business app" — Meta Embedded Signup (Coexistence). The Facebook SDK is only loaded when
 * this is clicked. The manual token form below it stays available as a fallback.
 */
export function EmbeddedSignupButton({ vendorId, disabled }: { vendorId?: string; disabled?: boolean }) {
  const { phase, message, start, configured } = useEmbeddedSignup(vendorId);
  const loading = phase === 'loading';

  if (!configured) return null;

  return (
    <div className="space-y-2" data-testid="embedded-signup">
      <Button type="button" onClick={() => void start()} disabled={disabled || loading} className="sm:min-w-64">
        {loading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Smartphone className="mr-1.5 h-4 w-4" />}
        {loading ? 'Waiting for WhatsApp…' : 'Connect with WhatsApp Business'}
      </Button>
      {phase === 'cancelled' && <p role="status" className="text-xs text-muted-foreground">Sign-in cancelled — nothing was changed.</p>}
      {phase === 'connected' && (
        <p role="status" className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-3.5 w-3.5" /> Connected and verified.
        </p>
      )}
      {phase === 'webhooks-retry' && (
        <p role="status" className="text-xs font-medium text-amber-700 dark:text-amber-300">
          Connected, but webhooks need a retry — {message} Press the button again to retry.
        </p>
      )}
      {phase === 'error' && <p role="alert" className="text-xs font-medium text-destructive">{message}</p>}
    </div>
  );
}
