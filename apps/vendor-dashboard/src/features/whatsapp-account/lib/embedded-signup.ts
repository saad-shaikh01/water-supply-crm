/**
 * Pure helpers for Meta Embedded Signup (V4 / Coexistence). The popup reports progress to the opener with
 * `postMessage` events; only messages from Facebook's own origins are believed.
 */

export const FACEBOOK_ORIGINS: readonly string[] = ['https://www.facebook.com', 'https://web.facebook.com'];

export const isFacebookOrigin = (origin: string): boolean => FACEBOOK_ORIGINS.includes(origin);

export type SignupMessage =
  | { kind: 'finish'; wabaId?: string; phoneNumberId?: string }
  | { kind: 'cancel' }
  | { kind: 'error'; message: string };

const digits = (v: unknown): string | undefined => (typeof v === 'string' || typeof v === 'number') && /^\d{5,30}$/.test(String(v)) ? String(v) : undefined;

/**
 * Turns a window `message` event into a signup outcome, or null when it is not ours
 * (wrong origin, not JSON, not a WA_EMBEDDED_SIGNUP message, or an informational step).
 */
export function parseSignupMessage(event: { origin: string; data: unknown }): SignupMessage | null {
  if (!isFacebookOrigin(event.origin)) return null;
  let data: any = event.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object' || data.type !== 'WA_EMBEDDED_SIGNUP') return null;
  const name = typeof data.event === 'string' ? data.event : '';
  if (name === 'CANCEL') return { kind: 'cancel' };
  if (name.startsWith('FINISH')) {
    return { kind: 'finish', wabaId: digits(data.data?.waba_id), phoneNumberId: digits(data.data?.phone_number_id) };
  }
  if (data.data?.error_message) return { kind: 'error', message: String(data.data.error_message).slice(0, 200) };
  return null;
}

/** Collects the three things a signup needs — the OAuth code and the two ids — which arrive separately, in any order. */
export class SignupCollector {
  code?: string;
  wabaId?: string;
  phoneNumberId?: string;
  cancelled = false;

  setCode(code: string | undefined) {
    if (code) this.code = code;
  }

  apply(msg: SignupMessage | null) {
    if (!msg) return;
    if (msg.kind === 'cancel') this.cancelled = true;
    if (msg.kind === 'finish') {
      if (msg.wabaId) this.wabaId = msg.wabaId;
      if (msg.phoneNumberId) this.phoneNumberId = msg.phoneNumberId;
    }
  }

  get ready(): boolean {
    return !!(this.code && this.wabaId && this.phoneNumberId);
  }
}
