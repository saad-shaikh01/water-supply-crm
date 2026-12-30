/**
 * Credentials of one WhatsApp Cloud API sender. When omitted, the provider uses the platform
 * (env-level) credentials — the legacy single-number setup that Blue Ice still runs on.
 */
export interface WhatsAppCredentials {
  accessToken: string;
  phoneNumberId: string;
  apiVersion?: string;
}

export type PhoneNumberInfoResult =
  | { ok: true; displayNumber: string | null; verifiedName: string | null; qualityRating: string | null }
  | { ok: false; status: number; code: number | null; message: string };

export interface MetaTemplateRecord {
  name: string;
  language: string;
  category: string | null;
  status: string;
  rejectedReason: string | null;
}

export type ListTemplatesResult =
  | { ok: true; templates: MetaTemplateRecord[] }
  | { ok: false; status: number; code: number | null; message: string };

/** Meta's reply to creating a message template (`POST /{waba}/message_templates`). */
export type CreateTemplateResult =
  | { ok: true; id: string; status: string; category: string | null }
  | {
      ok: false;
      status: number;
      code: number | null;
      subcode: number | null;
      message: string;
      /** A template with this name + language already exists on the WABA (so: not an error, just sync). */
      alreadyExists: boolean;
      /** The token lacks `whatsapp_business_management` / the business permission to manage templates. */
      permissionDenied: boolean;
    };

/** One template as it exists on the WABA right now (needed to edit it). */
export type FindTemplateResult =
  | { ok: true; template: { id: string; status: string; components: Array<Record<string, unknown>> } | null }
  | { ok: false; status: number; code: number | null; message: string };

/** Meta's reply to editing a template (`POST /{template-id}`). */
export type EditTemplateResult = { ok: true } | { ok: false; status: number; code: number | null; message: string };

/** Header-sample upload (Resumable Upload API) result — `handle` goes into a template's `header_handle`. */
export type UploadTemplateSampleResult =
  | { ok: true; handle: string }
  | { ok: false; status: number; code: number | null; message: string; notConfigured: boolean };

/**
 * Why a send did not go out. `retryable` is true ONLY when the message provably never reached WhatsApp
 * (media upload dropped, connection refused, Meta 429/5xx) — re-sending can then never duplicate it.
 * Timeouts and mid-request connection resets are ambiguous and are never marked retryable.
 */
export interface SendFailure {
  retryable: boolean;
  stage: 'config' | 'upload' | 'message';
  code?: string | number;
  reason: string;
}

/** `messageId` is Meta's wamid — what the delivery webhook later refers to. */
export type SendResult = { ok: true; messageId?: string } | ({ ok: false } & SendFailure);

export type ExchangeCodeResult =
  | { ok: true; accessToken: string }
  | { ok: false; status: number; code: number | null; message: string };

export type SubscribeAppResult = { ok: true } | { ok: false; status: number; code: number | null; message: string };

export interface IWhatsAppProvider {
  sendMessage(phone: string, message: string, creds?: WhatsAppCredentials): Promise<boolean>;
  sendDocument(phone: string, pdfBuffer: Buffer, filename: string, caption?: string, creds?: WhatsAppCredentials): Promise<boolean>;
  sendTemplate(
    phone: string,
    templateName: string,
    bodyParams: string[],
    document?: { buffer: Buffer; filename: string },
    // Alternative header media: a publicly-fetchable URL (e.g. a short-lived Wasabi
    // signed URL) sent as an Image header component — used instead of `document`
    // when there's already a stored file and no in-memory buffer to upload.
    // Never pass both — a template's header type is fixed to one kind.
    imageUrl?: string,
    creds?: WhatsAppCredentials,
  ): Promise<boolean>;
  /** Same send as `sendTemplate`, but reports WHY it failed and whether trying again is safe. */
  sendTemplateDetailed(
    phone: string,
    templateName: string,
    bodyParams: string[],
    document?: { buffer: Buffer; filename: string },
    imageUrl?: string,
    creds?: WhatsAppCredentials,
  ): Promise<SendResult>;
  /** Platform credentials by default; pass `creds` to ask about a specific sender. */
  isReady(creds?: WhatsAppCredentials): boolean;
  /** Reads the sender's own phone-number record (token + number id validity, display number, quality rating). */
  fetchPhoneNumberInfo(creds: WhatsAppCredentials): Promise<PhoneNumberInfoResult>;
  /** Reads the message templates (name + review status) of a WhatsApp Business Account. Read-only. */
  listTemplates(creds: WhatsAppCredentials, wabaId: string): Promise<ListTemplatesResult>;
  /** Creates a message template on a WABA (goes into Meta review). Never retried automatically. */
  createTemplate(creds: WhatsAppCredentials, wabaId: string, payload: Record<string, unknown>): Promise<CreateTemplateResult>;
  /** The template with this exact name + language, with its Meta id and components (null = not on the WABA). */
  findTemplate(creds: WhatsAppCredentials, wabaId: string, name: string, language: string): Promise<FindTemplateResult>;
  /** Replaces the components of an existing template (goes back into Meta review). Never retried automatically. */
  editTemplate(creds: WhatsAppCredentials, templateId: string, components: Array<Record<string, unknown>>): Promise<EditTemplateResult>;
  /** Uploads a sample header file (PDF/image) for a template via Meta's Resumable Upload API. Needs META_APP_ID. */
  uploadTemplateSample(creds: WhatsAppCredentials, file: { buffer: Buffer; mimeType: string; filename: string }): Promise<UploadTemplateSampleResult>;
  /** Whether sample-file uploads can run on this server (META_APP_ID present). */
  templateSampleUploadConfigured(): boolean;
  /** META_APP_ID + META_WA_APP_SECRET present — i.e. Embedded Signup codes can be exchanged on this server. */
  embeddedSignupConfigured(): boolean;
  /** Embedded Signup: swaps the one-time OAuth code for the business token. Neither is ever logged. */
  exchangeCode(code: string): Promise<ExchangeCodeResult>;
  /** Subscribes this app to a WABA's webhooks (delivery reports, template + account events). */
  subscribeApp(wabaId: string, accessToken: string): Promise<SubscribeAppResult>;
}

export const WHATSAPP_PROVIDER = 'WHATSAPP_PROVIDER';
