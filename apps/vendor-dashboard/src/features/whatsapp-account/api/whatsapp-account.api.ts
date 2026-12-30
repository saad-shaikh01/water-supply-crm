import { apiClient } from '@water-supply-crm/data-access';

/** Per-vendor WhatsApp sender — contract mirrors apps/api-backend/.../whatsapp (WhatsAppAccountService). */

export type WhatsAppAccountStatus = 'NOT_CONFIGURED' | 'READY' | 'TOKEN_INVALID' | 'SUSPENDED';
export type WhatsAppAccountMode = 'SHARED' | 'DEDICATED';
export type WhatsAppConnectionMethod = 'MANUAL' | 'EMBEDDED_SIGNUP';

export interface WhatsAppAccountSummary {
  id: string;
  label: string;
  wabaId: string | null;
  phoneNumberId: string | null;
  displayNumber: string | null;
  verifiedName: string | null;
  status: WhatsAppAccountStatus;
  qualityRating: string | null;
  lastHealthCheckAt: string | null;
  lastHealthError: string | null;
  hasToken: boolean;
  /** This vendor's template-name suffix (a vendor setting). */
  templateSuffix: string | null;
  /** Derived by the server: SHARED when more than one vendor uses this sender. */
  mode: WhatsAppAccountMode;
  connectionMethod: WhatsAppConnectionMethod;
  templatesSyncedAt: string | null;
  sharedWith: Array<{ id: string; name: string }>;
  sharedCount: number;
}

export interface TemplateItem {
  name: string;
  /** Exactly what must be created on Meta (name + brand suffix when several brands share one WABA). */
  finalName: string;
  title: string;
  usedFor: string;
  required: boolean;
  internal: boolean;
  header: { type: 'NONE' | 'DOCUMENT' | 'IMAGE' | 'TEXT'; text?: string };
  /** Text with the Company Profile name filled in (what a vendor on the old, manual flow copies). */
  body: string;
  /** Catalogue text with a {{brand}} placeholder — the page fills in the name typed at submit time. */
  rawBody: string;
  /** Same text with no business name at all ("Thank you for choosing us."). */
  neutralBody: string;
  variables: string[];
  sample: string[];
  /** APPROVED | PENDING | REJECTED | PAUSED | … | NOT_FOUND (synced, absent on Meta) | UNKNOWN (never synced) */
  status: string;
  rejectedReason: string | null;
  /** May be created on Meta from the portal right now. */
  canSubmit: boolean;
  /** Why not (already on Meta, number not ready, name collision, server cannot upload samples…). */
  submitBlockedReason: string | null;
}

export interface TemplatesView {
  brand: string;
  templateSuffix: string | null;
  wabaId: string | null;
  hasAccount: boolean;
  syncedAt: string | null;
  canSync: boolean;
  /** Other brands using the same WhatsApp Business Account (count only — their names are never sent to a vendor). */
  sharedWithCount: number;
  sharedSender: boolean;
  /** Why "Submit to Meta" is unavailable for the whole account (null = available). */
  submitBlockedReason: string | null;
  /** The server can upload the sample file Meta needs for document / image templates. */
  sampleUploadAvailable: boolean;
  approvedRequired: number;
  totalRequired: number;
  items: TemplateItem[];
  canEdit: boolean;
}

export interface SubmitTemplatesPayload {
  /** Catalogue base names. Omit = every required template that is missing. */
  names?: string[];
  /** With no names: also the optional / staff templates. */
  includeOptional?: boolean;
  /** Write a business name into the text. Default (omitted/false): no name at all. */
  includeBrand?: boolean;
  /** The name to write (only with includeBrand); omitted = the Company Profile name. */
  brandName?: string;
  /** Own wording for ONE template (exactly one entry in `names`). */
  customBody?: string;
}

/** A template's text as it is on WhatsApp right now. */
export interface TemplateText {
  name: string;
  finalName: string;
  status: string;
  body: string;
  editable: boolean;
}

export interface SubmitTemplatesResult {
  submitted: Array<{ name: string; finalName: string; status: string }>;
  skipped: Array<{ name: string; finalName: string; reason: string }>;
  failed: Array<{ name: string; finalName: string; message: string }>;
  /** Set when the run stopped early — the remaining templates were NOT attempted. */
  aborted: string | null;
  templates: TemplatesView;
}

export interface WhatsAppAccountView {
  masterEnabled: boolean;
  keyConfigured: boolean;
  platformCredentials: boolean;
  account: WhatsAppAccountSummary | null;
  sending: { allowed: boolean; via: 'ACCOUNT' | 'PLATFORM' | 'NONE' };
  /** May replace the credentials (false on a shared sender unless platform admin). */
  canEdit: boolean;
  /** May change the template suffix (a vendor setting — true whenever a number is connected). */
  canEditSuffix: boolean;
}

/** Result of Embedded Signup. The OAuth code goes up once; nothing secret ever comes back. */
export interface EmbeddedSignupPayload {
  code: string;
  wabaId: string;
  phoneNumberId: string;
}

export type EmbeddedSignupResponse = WhatsAppAccountView & { webhooksSubscribed: boolean; warning?: string };

export interface ConnectWhatsAppPayload {
  wabaId: string;
  phoneNumberId: string;
  /** Write-only: sent once, never returned. */
  accessToken: string;
  label?: string;
}

export interface PlatformWhatsAppAccount {
  id: string;
  label: string;
  phoneNumberId: string | null;
  displayNumber: string | null;
  status: WhatsAppAccountStatus;
  mode?: WhatsAppAccountMode;
  vendors: Array<{ id: string; name: string }>;
}

/** Vendor admins use `/whatsapp/account`; a SUPER_ADMIN acting for a vendor uses `/vendors/:id/whatsapp-account`. */
const base = (vendorId?: string) => (vendorId ? `/vendors/${vendorId}/whatsapp-account` : '/whatsapp/account');

export const whatsAppAccountApi = {
  get: (vendorId?: string) => apiClient.get<WhatsAppAccountView>(base(vendorId)),
  connect: (payload: ConnectWhatsAppPayload, vendorId?: string) => apiClient.put<WhatsAppAccountView>(base(vendorId), payload),
  embeddedSignup: (payload: EmbeddedSignupPayload, vendorId?: string) =>
    apiClient.post<EmbeddedSignupResponse>(`${base(vendorId)}/embedded-signup`, payload),
  verify: (vendorId?: string) => apiClient.post<WhatsAppAccountView>(`${base(vendorId)}/verify`),
  disconnect: (vendorId?: string) => apiClient.delete<WhatsAppAccountView>(base(vendorId)),
  templates: (vendorId?: string) => apiClient.get<TemplatesView>(`${base(vendorId)}/templates`),
  syncTemplates: (vendorId?: string) => apiClient.post<TemplatesView>(`${base(vendorId)}/templates/sync`),
  submitTemplates: (payload: SubmitTemplatesPayload, vendorId?: string) =>
    apiClient.post<SubmitTemplatesResult>(`${base(vendorId)}/templates/submit`, payload),
  templateText: (name: string, vendorId?: string) => apiClient.get<TemplateText>(`${base(vendorId)}/templates/${name}/text`),
  editTemplate: (name: string, body: string, vendorId?: string) => apiClient.patch<TemplatesView>(`${base(vendorId)}/templates/${name}`, { body }),
  saveSettings: (templateSuffix: string | null, vendorId?: string) =>
    apiClient.patch<WhatsAppAccountView>(`${base(vendorId)}/settings`, { templateSuffix }),
  // platform admin only
  link: (vendorId: string, accountId: string, templateSuffix?: string | null) =>
    apiClient.post<WhatsAppAccountView>(`${base(vendorId)}/link`, { accountId, ...(templateSuffix ? { templateSuffix } : {}) }),
  importPlatform: (vendorId: string) => apiClient.post<WhatsAppAccountView>(`${base(vendorId)}/import-platform`),
  listAccounts: () => apiClient.get<PlatformWhatsAppAccount[]>('/platform/whatsapp-accounts'),
};
