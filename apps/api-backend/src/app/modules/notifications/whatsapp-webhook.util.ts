import { createHmac, timingSafeEqual } from 'crypto';

/** Meta signs every webhook POST: `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body, keyed by the app secret>`. */
export function verifyMetaSignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header || !appSecret) return false;
  const [scheme, signature] = header.split('=');
  if (scheme !== 'sha256' || !signature) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(signature, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Constant-time string compare (for the webhook verify token). */
export function safeEqual(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** One `entry[].changes[]` item of Meta's webhook envelope, with the routing ids lifted out. */
export interface MetaWebhookEvent {
  /** Webhook field name: messages, message_template_status_update, phone_number_quality_update, account_update, … */
  field: string;
  /** entry.id — the WhatsApp Business Account the event belongs to. */
  wabaId: string | null;
  /** value.metadata.phone_number_id — the sending number (only on number-level fields such as `messages`). */
  phoneNumberId: string | null;
  /** entry.time (unix seconds) when Meta sent it — lets handlers ignore events older than what we already hold. */
  time: number | null;
  value: any;
}

/** Flattens the envelope into one event per change, whatever its `field`. Never throws. */
export function extractEvents(body: any): MetaWebhookEvent[] {
  const out: MetaWebhookEvent[] = [];
  for (const entry of body?.entry ?? []) {
    const time = Number(entry?.time);
    for (const change of entry?.changes ?? []) {
      if (!change || typeof change !== 'object') continue;
      const value = change.value ?? {};
      // Real deliveries always carry `field`; an envelope that only has statuses is treated as `messages`.
      const field = typeof change.field === 'string' && change.field ? change.field : value?.statuses ? 'messages' : '';
      const waba = entry?.id;
      const phone = value?.metadata?.phone_number_id;
      out.push({
        field,
        wabaId: waba !== undefined && waba !== null ? String(waba) : null,
        phoneNumberId: phone !== undefined && phone !== null ? String(phone) : null,
        time: Number.isFinite(time) && time > 0 ? time : null,
        value,
      });
    }
  }
  return out;
}

export interface MetaMessageStatus {
  id: string; // wamid
  status: 'sent' | 'delivered' | 'read' | 'failed' | string;
  timestamp?: string; // unix seconds
  recipient_id?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
  /** The sending number the report is for (value.metadata.phone_number_id), when Meta sent it. */
  phoneNumberId?: string | null;
}

/** Flattens Meta's webhook envelope (`entry[].changes[].value.statuses[]`) into the status updates it carries. */
export function extractStatuses(body: any): MetaMessageStatus[] {
  const out: MetaMessageStatus[] = [];
  for (const ev of extractEvents(body)) out.push(...statusesOf(ev));
  return out;
}

/** The delivery reports inside one event (each tagged with the event's phone-number id). */
export function statusesOf(ev: MetaWebhookEvent): MetaMessageStatus[] {
  const list = Array.isArray(ev.value?.statuses) ? ev.value.statuses : [];
  return list.filter((s: any) => s?.id && s?.status).map((s: MetaMessageStatus) => ({ ...s, phoneNumberId: ev.phoneNumberId }));
}
