import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { CreateTemplateResult, EditTemplateResult, FindTemplateResult, ExchangeCodeResult, IWhatsAppProvider, UploadTemplateSampleResult, ListTemplatesResult, SubscribeAppResult, MetaTemplateRecord, PhoneNumberInfoResult, SendResult, WhatsAppCredentials } from './whatsapp-provider.interface';
import { normalizePhone } from '../phone.util';

const TIMEOUT_MS = 12_000;
const MAX_RETRIES = 2; // only for HTTP 429/5xx — Meta guarantees these mean "not processed"
const RETRY_BACKOFF_MS = [500, 1500];
// Network errors that prove the request never left this server — safe to retry even for a message send.
const PRE_SEND_NETWORK_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

type PostOutcome =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; retryable: boolean; code?: string | number; reason: string };

@Injectable()
export class MetaCloudApiProvider implements IWhatsAppProvider, OnModuleInit {
  private readonly logger = new Logger(MetaCloudApiProvider.name);
  private readonly enabled = process.env['WHATSAPP_ENABLED'] === 'true';
  private readonly accessToken = process.env['META_WA_ACCESS_TOKEN'] || '';
  private readonly phoneNumberId = process.env['META_WA_PHONE_NUMBER_ID'] || '';
  private readonly apiVersion = process.env['META_WA_API_VERSION'] || 'v21.0';

  /** The credentials a call runs with: the given sender's, or (when omitted) the platform env ones. */
  private creds(c?: WhatsAppCredentials): Required<WhatsAppCredentials> {
    return c
      ? { accessToken: c.accessToken, phoneNumberId: c.phoneNumberId, apiVersion: c.apiVersion ?? this.apiVersion }
      : { accessToken: this.accessToken, phoneNumberId: this.phoneNumberId, apiVersion: this.apiVersion };
  }

  onModuleInit() {
    if (!this.enabled) {
      this.logger.warn('WhatsApp disabled (WHATSAPP_ENABLED != true). Set env to enable.');
      return;
    }
    if (!this.accessToken || !this.phoneNumberId) {
      this.logger.warn(
        'WhatsApp enabled but misconfigured — META_WA_ACCESS_TOKEN / META_WA_PHONE_NUMBER_ID missing. Messages will not send.',
      );
      return;
    }
    this.logger.log(
      `🟢 WhatsApp Cloud API configured (phoneNumberId=${this.phoneNumberId}, apiVersion=${this.apiVersion})`,
    );
  }

  isReady(creds?: WhatsAppCredentials): boolean {
    const c = this.creds(creds);
    return this.enabled && !!c.accessToken && !!c.phoneNumberId;
  }

  async fetchPhoneNumberInfo(creds: WhatsAppCredentials): Promise<PhoneNumberInfoResult> {
    const c = this.creds(creds);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(
        `https://graph.facebook.com/${c.apiVersion}/${encodeURIComponent(c.phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`,
        { headers: { Authorization: `Bearer ${c.accessToken}` }, signal: controller.signal },
      );
      const body: any = await res.json().catch(() => null);
      if (res.ok) {
        return {
          ok: true,
          displayNumber: body?.display_phone_number ?? null,
          verifiedName: body?.verified_name ?? null,
          qualityRating: body?.quality_rating ?? null,
        };
      }
      return { ok: false, status: res.status, code: body?.error?.code ?? null, message: String(body?.error?.message ?? `HTTP ${res.status}`).slice(0, 300) };
    } catch (err: any) {
      return { ok: false, status: 0, code: null, message: err?.name === 'AbortError' ? 'Timed out reaching WhatsApp' : String(err?.message ?? err).slice(0, 300) };
    } finally {
      clearTimeout(timer);
    }
  }

  async listTemplates(creds: WhatsAppCredentials, wabaId: string): Promise<ListTemplatesResult> {
    const c = this.creds(creds);
    const templates: MetaTemplateRecord[] = [];
    let url: string | null =
      `https://graph.facebook.com/${c.apiVersion}/${encodeURIComponent(wabaId)}/message_templates?fields=name,language,category,status,rejected_reason&limit=200`;
    for (let page = 0; url && page < 10; page++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${c.accessToken}` }, signal: controller.signal });
        const body: any = await res.json().catch(() => null);
        if (!res.ok) {
          return { ok: false, status: res.status, code: body?.error?.code ?? null, message: String(body?.error?.message ?? `HTTP ${res.status}`).slice(0, 300) };
        }
        for (const t of body?.data ?? []) {
          templates.push({
            name: String(t.name),
            language: String(t.language ?? 'en'),
            category: t.category ?? null,
            status: String(t.status ?? 'UNKNOWN'),
            rejectedReason: t.rejected_reason && t.rejected_reason !== 'NONE' ? String(t.rejected_reason) : null,
          });
        }
        url = body?.paging?.next ?? null;
      } catch (err: any) {
        return { ok: false, status: 0, code: null, message: err?.name === 'AbortError' ? 'Timed out reaching WhatsApp' : String(err?.message ?? err).slice(0, 300) };
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: true, templates };
  }

  async createTemplate(creds: WhatsAppCredentials, wabaId: string, payload: Record<string, unknown>): Promise<CreateTemplateResult> {
    const c = this.creds(creds);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/${encodeURIComponent(wabaId)}/message_templates`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const body: any = await res.json().catch(() => null);
      if (res.ok && body?.id) {
        return { ok: true, id: String(body.id), status: String(body.status ?? 'PENDING'), category: body.category ? String(body.category) : null };
      }
      const code: number | null = body?.error?.code ?? null;
      const subcode: number | null = body?.error?.error_subcode ?? null;
      // error_user_msg is Meta's human-readable reason ("Message template already exists…", "Invalid parameter"…).
      const message = String(body?.error?.error_user_msg ?? body?.error?.message ?? `HTTP ${res.ok ? 'reply without a template id' : res.status}`).slice(0, 300);
      return {
        ok: false,
        status: res.status,
        code,
        subcode,
        message,
        alreadyExists: subcode === 2388024 || /already exist/i.test(message),
        permissionDenied: code === 10 || code === 200,
      };
    } catch (err: any) {
      // A timeout / reset is ambiguous (Meta may have created it) — the caller re-syncs instead of assuming failure.
      return {
        ok: false, status: 0, code: null, subcode: null, alreadyExists: false, permissionDenied: false,
        message: err?.name === 'AbortError' ? 'Timed out reaching WhatsApp' : String(err?.message ?? err).slice(0, 300),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async findTemplate(creds: WhatsAppCredentials, wabaId: string, name: string, language: string): Promise<FindTemplateResult> {
    const c = this.creds(creds);
    const params = new URLSearchParams({ name, fields: 'id,name,language,status,components', limit: '200' });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/${encodeURIComponent(wabaId)}/message_templates?${params.toString()}`, {
        headers: { Authorization: `Bearer ${c.accessToken}` },
        signal: controller.signal,
      });
      const body: any = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, status: res.status, code: body?.error?.code ?? null, message: String(body?.error?.message ?? `HTTP ${res.status}`).slice(0, 300) };
      // Meta's `name` filter also returns longer names (delivery_receipt → delivery_receipt_lorem): match exactly.
      const found = (body?.data ?? []).find((t: any) => t.name === name && t.language === language);
      return { ok: true, template: found ? { id: String(found.id), status: String(found.status ?? 'UNKNOWN'), components: found.components ?? [] } : null };
    } catch (err: any) {
      return { ok: false, status: 0, code: null, message: err?.name === 'AbortError' ? 'Timed out reaching WhatsApp' : String(err?.message ?? err).slice(0, 300) };
    } finally {
      clearTimeout(timer);
    }
  }

  async editTemplate(creds: WhatsAppCredentials, templateId: string, components: Array<Record<string, unknown>>): Promise<EditTemplateResult> {
    const c = this.creds(creds);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`https://graph.facebook.com/${c.apiVersion}/${encodeURIComponent(templateId)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ components }),
        signal: controller.signal,
      });
      const body: any = await res.json().catch(() => null);
      if (res.ok && body?.success !== false) return { ok: true };
      const message = String(body?.error?.error_user_msg ?? body?.error?.message ?? `HTTP ${res.status}`).slice(0, 300);
      return { ok: false, status: res.status, code: body?.error?.code ?? null, message };
    } catch (err: any) {
      return { ok: false, status: 0, code: null, message: err?.name === 'AbortError' ? 'Timed out reaching WhatsApp' : String(err?.message ?? err).slice(0, 300) };
    } finally {
      clearTimeout(timer);
    }
  }

  templateSampleUploadConfigured(): boolean {
    return !!process.env['META_APP_ID'];
  }

  /**
   * Resumable Upload API: (1) open an upload session on the app, (2) send the bytes → file handle.
   * The handle is only valid as a template `header_handle` example. Token is never logged or echoed.
   */
  async uploadTemplateSample(creds: WhatsAppCredentials, file: { buffer: Buffer; mimeType: string; filename: string }): Promise<UploadTemplateSampleResult> {
    const appId = process.env['META_APP_ID'];
    if (!appId) return { ok: false, status: 0, code: null, notConfigured: true, message: 'META_APP_ID is not configured on this server' };
    const c = this.creds(creds);
    const fail = (status: number, body: any, fallback: string): UploadTemplateSampleResult => ({
      ok: false, status, code: body?.error?.code ?? null, notConfigured: false,
      message: String(body?.error?.message ?? fallback).slice(0, 300),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS * 2);
    try {
      const params = new URLSearchParams({ file_length: String(file.buffer.length), file_type: file.mimeType, file_name: file.filename });
      const open = await fetch(`https://graph.facebook.com/${c.apiVersion}/${encodeURIComponent(appId)}/uploads?${params.toString()}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c.accessToken}` },
        signal: controller.signal,
      });
      const openBody: any = await open.json().catch(() => null);
      if (!open.ok || !openBody?.id) return fail(open.status, openBody, `HTTP ${open.status}`);

      const send = await fetch(`https://graph.facebook.com/${c.apiVersion}/${String(openBody.id)}`, {
        method: 'POST',
        headers: { Authorization: `OAuth ${c.accessToken}`, file_offset: '0' },
        body: new Uint8Array(file.buffer),
        signal: controller.signal,
      });
      const sendBody: any = await send.json().catch(() => null);
      if (!send.ok || !sendBody?.h) return fail(send.status, sendBody, `HTTP ${send.status}`);
      return { ok: true, handle: String(sendBody.h) };
    } catch (err: any) {
      return { ok: false, status: 0, code: null, notConfigured: false, message: err?.name === 'AbortError' ? 'Timed out reaching WhatsApp' : String(err?.message ?? err).slice(0, 300) };
    } finally {
      clearTimeout(timer);
    }
  }

  embeddedSignupConfigured(): boolean {
    return !!process.env['META_APP_ID'] && !!process.env['META_WA_APP_SECRET'];
  }

  /**
   * Embedded Signup: GET /oauth/access_token swaps the popup's one-time `code` for the business token.
   * The code, the app secret and the token are never logged; error text has the code scrubbed out.
   */
  async exchangeCode(code: string): Promise<ExchangeCodeResult> {
    const appId = process.env['META_APP_ID'];
    const secret = process.env['META_WA_APP_SECRET'];
    if (!appId || !secret) return { ok: false, status: 0, code: null, message: 'Embedded Signup is not configured on this server' };
    const params = new URLSearchParams({ client_id: appId, client_secret: secret, code });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`https://graph.facebook.com/${this.apiVersion}/oauth/access_token?${params.toString()}`, { signal: controller.signal });
      const body: any = await res.json().catch(() => null);
      const token = body?.access_token;
      if (res.ok && typeof token === 'string' && token) return { ok: true, accessToken: token };
      const message = String(body?.error?.message ?? (res.ok ? 'No access token returned' : `HTTP ${res.status}`)).split(code).join('[code]').slice(0, 300);
      this.logger.warn(`Embedded Signup code exchange failed: status=${res.status} code=${body?.error?.code}`);
      return { ok: false, status: res.status, code: body?.error?.code ?? null, message };
    } catch (err: any) {
      const message = err?.name === 'AbortError' ? 'Timed out reaching WhatsApp' : String(err?.message ?? err).split(code).join('[code]').slice(0, 300);
      this.logger.warn(`Embedded Signup code exchange failed: ${err?.name === 'AbortError' ? 'timeout' : 'network error'}`);
      return { ok: false, status: 0, code: null, message };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Subscribes the app to the WABA's webhook fields (POST /{waba_id}/subscribed_apps). */
  async subscribeApp(wabaId: string, accessToken: string): Promise<SubscribeAppResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`https://graph.facebook.com/${this.apiVersion}/${encodeURIComponent(wabaId)}/subscribed_apps`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: controller.signal,
      });
      const body: any = await res.json().catch(() => null);
      if (res.ok && body?.success !== false) return { ok: true };
      return { ok: false, status: res.status, code: body?.error?.code ?? null, message: String(body?.error?.message ?? `HTTP ${res.status}`).slice(0, 300) };
    } catch (err: any) {
      return { ok: false, status: 0, code: null, message: err?.name === 'AbortError' ? 'Timed out reaching WhatsApp' : String(err?.message ?? err).slice(0, 300) };
    } finally {
      clearTimeout(timer);
    }
  }

  async sendMessage(phone: string, message: string, creds?: WhatsAppCredentials): Promise<boolean> {
    if (!this.isReady(creds)) return false;
    const to = normalizePhone(phone);
    const result = await this.postGraph(
      '/messages',
      { messaging_product: 'whatsapp', to, type: 'text', text: { body: message } },
      `text message to ${to}`,
      creds,
    );
    if (result) this.logger.log(`✅ WhatsApp text sent to ${to}`);
    return !!result;
  }

  async sendDocument(
    phone: string,
    pdfBuffer: Buffer,
    filename: string,
    caption?: string,
    creds?: WhatsAppCredentials,
  ): Promise<boolean> {
    if (!this.isReady(creds)) return false;
    const to = normalizePhone(phone);

    const mediaId = await this.uploadMedia(pdfBuffer, filename, 'application/pdf', `document upload for ${to}`, creds);
    if (!mediaId) return false;

    const result = await this.postGraph(
      '/messages',
      {
        messaging_product: 'whatsapp',
        to,
        type: 'document',
        document: { id: mediaId, filename, caption: caption ?? '' },
      },
      `document message to ${to}`,
      creds,
    );
    if (result) this.logger.log(`✅ WhatsApp document sent to ${to}: ${filename}`);
    return !!result;
  }

  async sendTemplate(
    phone: string,
    templateName: string,
    bodyParams: string[],
    document?: { buffer: Buffer; filename: string },
    imageUrl?: string,
    creds?: WhatsAppCredentials,
  ): Promise<boolean> {
    return (await this.sendTemplateDetailed(phone, templateName, bodyParams, document, imageUrl, creds)).ok;
  }

  async sendTemplateDetailed(
    phone: string,
    templateName: string,
    bodyParams: string[],
    document?: { buffer: Buffer; filename: string },
    imageUrl?: string,
    creds?: WhatsAppCredentials,
  ): Promise<SendResult> {
    if (!this.isReady(creds)) {
      return { ok: false, retryable: false, stage: 'config', reason: 'WhatsApp is not configured or enabled' };
    }
    const to = normalizePhone(phone);

    let mediaId: string | null = null;
    if (document) {
      const upload = await this.uploadMediaDetailed(document.buffer, document.filename, 'application/pdf', `template media for ${to}`, creds);
      if (upload.ok === false) return { ok: false, retryable: upload.retryable, stage: 'upload', code: upload.code, reason: upload.reason };
      mediaId = upload.id;
    }

    const components: Array<Record<string, unknown>> = [];
    if (mediaId && document) {
      components.push({
        type: 'header',
        parameters: [{ type: 'document', document: { id: mediaId, filename: document.filename } }],
      });
    } else if (imageUrl) {
      // Image header by link — Meta fetches the URL itself, no upload round-trip needed.
      // Caller must pass a URL that's fetchable for at least a few minutes (a short-lived
      // signed URL is fine; it's used once, right after generation).
      components.push({
        type: 'header',
        parameters: [{ type: 'image', image: { link: imageUrl } }],
      });
    }

    // Meta rejects empty-string template variables outright — coerce falsy values.
    // It also rejects (#132012) variables containing newlines, tabs or 4+ consecutive
    // spaces, so collapse all whitespace runs (customer names are free-text).
    const safeParams = bodyParams.map((p) => {
      const clean = p ? String(p).replace(/\s+/g, ' ').trim() : '';
      return clean || '-';
    });
    components.push({
      type: 'body',
      parameters: safeParams.map((text) => ({ type: 'text', text })),
    });

    const outcome = await this.post(
      '/messages',
      {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: { name: templateName, language: { code: 'en' }, components },
      },
      `template "${templateName}" to ${to}`,
      creds,
    );
    if (outcome.ok === false) {
      return { ok: false, retryable: outcome.retryable, stage: 'message', code: outcome.code, reason: outcome.reason };
    }
    this.logger.log(`✅ WhatsApp template "${templateName}" sent to ${to}`);
    const messages = outcome.data['messages'];
    const messageId = Array.isArray(messages) ? (messages[0] as { id?: unknown } | undefined)?.id : undefined;
    return { ok: true, messageId: typeof messageId === 'string' ? messageId : undefined };
  }

  /** Uploads a document to Meta's /media endpoint, returning the media id (or null on failure). */
  private async uploadMedia(
    buffer: Buffer,
    filename: string,
    mimeType: string,
    context: string,
    creds?: WhatsAppCredentials,
  ): Promise<string | null> {
    const upload = await this.uploadMediaDetailed(buffer, filename, mimeType, context, creds);
    return upload.ok === true ? upload.id : null;
  }

  private async uploadMediaDetailed(
    buffer: Buffer,
    filename: string,
    mimeType: string,
    context: string,
    creds?: WhatsAppCredentials,
  ): Promise<{ ok: true; id: string } | { ok: false; retryable: boolean; code?: string | number; reason: string }> {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('file', new Blob([Uint8Array.from(buffer)], { type: mimeType }), filename);

    // An upload only stores a file at Meta — nothing reaches the customer — so ANY network failure is safe to retry.
    const outcome = await this.post('/media', form, context, creds, { idempotent: true });
    if (outcome.ok === false) return outcome;
    const id = outcome.data['id'];
    if (typeof id !== 'string' || !id) {
      return { ok: false, retryable: false, reason: 'Meta accepted the upload but returned no media id' };
    }
    return { ok: true, id };
  }

  /** Back-compat wrapper: the parsed response body, or null on any failure. */
  private async postGraph(path: string, body: unknown, context: string, creds?: WhatsAppCredentials): Promise<Record<string, unknown> | null> {
    const outcome = await this.post(path, body, context, creds);
    return outcome.ok === true ? outcome.data : null;
  }

  /**
   * Shared POST helper for every outbound Graph API call.
   * - Every call is wrapped in a 12s AbortController timeout, cleared in `finally`.
   *   A timeout on a message send is NEVER retried — Meta's response never arrived, so it's ambiguous
   *   whether the request was already processed; retrying risks a duplicate WhatsApp message landing
   *   on a customer's phone.
   * - Retries (max 2, backoff 500ms/1500ms) apply to HTTP 429/5xx, which Meta's docs guarantee mean the
   *   request was NOT processed, and to network failures that provably happened before the request was
   *   sent (connection refused / DNS / connect timeout). `idempotent` calls (media upload — it stores a
   *   file, nothing reaches the customer) retry on ANY network failure, including timeouts and resets.
   * - Non-2xx responses have their Graph API error body parsed and logged with
   *   full context (status/code/subcode/message/fbtrace_id) so failures are
   *   diagnosable instead of a bare `false`.
   * - The outcome carries `retryable` so a queue-level retry can make the same safe/unsafe call.
   */
  private async post(
    path: string,
    body: unknown,
    context: string,
    creds?: WhatsAppCredentials,
    opts: { idempotent?: boolean } = {},
  ): Promise<PostOutcome> {
    const c = this.creds(creds);
    const url = `https://graph.facebook.com/${c.apiVersion}/${c.phoneNumberId}${path}`;
    const isForm = body instanceof FormData;
    const idempotent = !!opts.idempotent;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${c.accessToken}`,
            ...(isForm ? {} : { 'Content-Type': 'application/json' }),
          },
          body: isForm ? (body as FormData) : JSON.stringify(body),
          signal: controller.signal,
        });

        if (res.ok) {
          return { ok: true, data: await res.json().catch(() => ({})) };
        }

        const errorBody: any = await res.json().catch(() => null);
        const graphError = errorBody?.error;
        this.logger.error(
          `WhatsApp Graph API error (${context}): status=${res.status} code=${graphError?.code} ` +
            `subcode=${graphError?.error_subcode} message="${graphError?.message}" ` +
            `details="${graphError?.error_data?.details}" fbtrace_id=${graphError?.fbtrace_id}`,
        );

        const retriable = res.status === 429 || res.status >= 500;
        if (retriable && attempt < MAX_RETRIES) {
          await this.sleep(RETRY_BACKOFF_MS[attempt] ?? 1500);
          continue;
        }
        return {
          ok: false,
          retryable: retriable,
          code: graphError?.code ?? res.status,
          reason: String(graphError?.error_data?.details ?? graphError?.message ?? `HTTP ${res.status}`).slice(0, 300),
        };
      } catch (err: any) {
        const timedOut = err?.name === 'AbortError';
        const cause: string | undefined = err?.cause?.code ?? err?.code;
        const retryable = idempotent || (!timedOut && !!cause && PRE_SEND_NETWORK_CODES.has(cause));

        if (timedOut) {
          this.logger.error(
            `WhatsApp request timed out after ${TIMEOUT_MS}ms (${context})` +
              (retryable ? '' : ' — not retried (delivery status unknown, avoiding duplicate send)'),
          );
        } else {
          this.logger.error(
            `WhatsApp request failed (${context}): ${err?.message ?? err}${cause ? ` [cause=${cause}${err?.cause?.message ? `: ${err.cause.message}` : ''}]` : ''}`,
          );
        }

        if (retryable && attempt < MAX_RETRIES) {
          this.logger.warn(`WhatsApp retrying (${context}) — attempt ${attempt + 2}/${MAX_RETRIES + 1} after ${timedOut ? 'timeout' : (cause ?? 'network error')}`);
          await this.sleep(RETRY_BACKOFF_MS[attempt] ?? 1500);
          continue;
        }
        return {
          ok: false,
          retryable,
          code: timedOut ? 'TIMEOUT' : (cause ?? 'NETWORK'),
          reason: timedOut
            ? `Timed out reaching WhatsApp after ${TIMEOUT_MS}ms`
            : `Network error reaching WhatsApp${cause ? ` (${cause})` : ''}: ${err?.message ?? err}`,
        };
      } finally {
        clearTimeout(timer);
      }
    }
    return { ok: false, retryable: false, reason: 'WhatsApp request failed' };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
