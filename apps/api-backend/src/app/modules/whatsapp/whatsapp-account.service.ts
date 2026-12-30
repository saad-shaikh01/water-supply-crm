import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '@water-supply-crm/database';
import { JOB_NAMES, QUEUE_NAMES } from '@water-supply-crm/queue';
import type { AuthUser } from '@water-supply-crm/types';
import type { Prisma, WhatsAppAccount, WhatsAppAccountStatus, WhatsAppConnectionMethod } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { evaluateGate, gateMode, isBlocked, isLegacyVendor } from '../../common/tenant-gate/legacy-vendor-gate';
import { SecretBoxError, openSecret, sealSecret, secretKeyConfigured } from '../../common/crypto/secret-box';
import { IWhatsAppProvider, WHATSAPP_PROVIDER, WhatsAppCredentials } from './providers/whatsapp-provider.interface';
import { ConnectWhatsAppAccountDto, EmbeddedSignupDto, UpdateWhatsAppSettingsDto } from './dto/whatsapp-account.dto';
import { TEMPLATE_CATALOG, renderNeutralBody, renderTemplateBody, templateNameFor } from './templates/template-catalog';
import { SUBMIT_LANGUAGE, TemplateSubmitError, bodyComponent, buildSubmitPayload, checkCustomBody, headerMediaKind } from './templates/template-submit';
import { sampleFor } from './templates/template-samples';

/** How a send leaves the building. */
export interface WhatsAppRoute {
  /** undefined => the platform (env) credentials — the legacy single-number path. */
  creds?: WhatsAppCredentials;
  source: 'ACCOUNT' | 'PLATFORM';
  /** Set when source = ACCOUNT. */
  accountId?: string;
  /** Brand suffix for template names on a shared WABA (null = plain names). */
  templateSuffix?: string | null;
}

interface VendorLookup {
  /** The vendor pressed "Go live" (or predates the onboarding flow). */
  live: boolean;
  account: ReadyAccount | null;
}

interface ReadyAccount {
  creds: WhatsAppCredentials;
  accountId: string;
  templateSuffix: string | null;
}

export interface WhatsAppAccountView {
  /** WHATSAPP_ENABLED — the platform-wide master switch. */
  masterEnabled: boolean;
  /** Can this server store tokens at all (WHATSAPP_TOKEN_KEY set)? */
  keyConfigured: boolean;
  /** Are platform-level (env) credentials present — lets a super admin adopt them for a vendor. */
  platformCredentials: boolean;
  account: null | {
    id: string;
    label: string;
    wabaId: string | null;
    phoneNumberId: string | null;
    displayNumber: string | null;
    verifiedName: string | null;
    status: WhatsAppAccountStatus;
    qualityRating: string | null;
    lastHealthCheckAt: Date | null;
    lastHealthError: string | null;
    hasToken: boolean;
    /** THIS vendor's template-name suffix (vendor setting; falls back to the legacy account value). */
    templateSuffix: string | null;
    /** Derived, never stored: SHARED when more than one vendor uses this sender, else DEDICATED. */
    mode: WhatsAppAccountMode;
    connectionMethod: WhatsAppConnectionMethod;
    templatesSyncedAt: Date | null;
    /** Other vendors using the same sender (names are for the platform admin only). */
    sharedWith: Array<{ id: string; name: string }>;
    sharedCount: number;
  };
  /** Would a customer message for this vendor actually be sent right now? */
  sending: { allowed: boolean; via: 'ACCOUNT' | 'PLATFORM' | 'NONE' };
  /** The vendor may replace the credentials itself (false for a shared sender — platform admin only). */
  canEdit: boolean;
  /** The template suffix is a vendor setting: always editable by the vendor, shared sender or not. */
  canEditSuffix: boolean;
}

export type WhatsAppAccountMode = 'SHARED' | 'DEDICATED';

/** Derived from how many vendors use the sender — never persisted. */
export function accountMode(vendorCount: number): WhatsAppAccountMode {
  return vendorCount > 1 ? 'SHARED' : 'DEDICATED';
}

export type EmbeddedSignupResult = WhatsAppAccountView & {
  /** false when the app could not be subscribed to the account's webhooks — the owner must retry. */
  webhooksSubscribed: boolean;
  warning?: string;
};

/** Outcome of "Submit to Meta" for one batch — every requested template lands in exactly one list. */
export interface TemplateSubmitResult {
  submitted: Array<{ name: string; finalName: string; status: string }>;
  skipped: Array<{ name: string; finalName: string; reason: string }>;
  failed: Array<{ name: string; finalName: string; message: string }>;
  /** Set when the run stopped early (token cannot manage templates) — the rest were NOT attempted. */
  aborted: string | null;
}

/** Statuses that mean "Meta already has this template" — never submit it again. */
const ON_META_STATUSES = new Set(['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED', 'IN_APPEAL', 'PENDING_DELETION', 'LIMIT_EXCEEDED', 'FLAGGED']);

/** Statuses Meta lets a business edit. */
const EDITABLE_STATUSES = new Set(['APPROVED', 'REJECTED', 'PAUSED']);

const READY_CACHE_TTL_MS = 60_000;
const HEALTH_CRON = '10 3 * * *';
const HEALTH_TZ = 'Asia/Karachi';
const HEALTH_JOB_ID = 'whatsapp-account-health';

@Injectable()
export class WhatsAppAccountService implements OnModuleInit {
  private readonly logger = new Logger(WhatsAppAccountService.name);
  private readonly readyCache = new Map<string, { at: number; found: VendorLookup | null }>();
  private readonly templateCache = new Map<string, { at: number; byName: Map<string, string> | null }>();
  private lastDecryptWarn = 0;
  /** Accounts with a template submission in flight (one run per WABA at a time; Meta's own unique-name rule is the hard guard). */
  private readonly submitting = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(WHATSAPP_PROVIDER) private readonly provider: IWhatsAppProvider,
    private readonly audit: AuditService,
    @InjectQueue(QUEUE_NAMES.WHATSAPP_HEALTH) private readonly healthQueue: Queue,
  ) {}

  async onModuleInit() {
    try {
      await this.healthQueue.upsertJobScheduler(
        HEALTH_JOB_ID,
        { pattern: HEALTH_CRON, tz: HEALTH_TZ },
        { name: JOB_NAMES.WHATSAPP_ACCOUNT_HEALTH, opts: { removeOnComplete: 30, removeOnFail: 20 } },
      );
      this.logger.log(`WhatsApp account health check scheduled (${HEALTH_CRON} ${HEALTH_TZ})`);
    } catch (err) {
      this.logger.error(`Failed to schedule WhatsApp account health check: ${(err as Error)?.message ?? String(err)}`);
    }
  }

  // ── Routing (used by WhatsAppService on every send) ────────────────────────

  /**
   * Which credentials may this vendor's message use?
   *  1. the vendor's own READY account                      -> that account
   *  2. otherwise, if the P0 gate lets the vendor through
   *     (default `shadow`, `off`, or the legacy allow-list)  -> the platform env credentials
   *  3. otherwise                                             -> null (blocked, never silently borrowed)
   * A broken/undecryptable account therefore degrades Blue Ice to the env path but never opens the platform
   * number to anyone else.
   */
  async routeFor(vendorId: string | null | undefined, feature: string, quiet = false): Promise<WhatsAppRoute | null> {
    const found = vendorId ? await this.lookup(vendorId) : null;
    if (vendorId && found && this.notLive(vendorId, found)) {
      if (!quiet) this.logNotLive(vendorId, feature);
      return null;
    }
    const acct = found?.account;
    if (acct) return { creds: acct.creds, source: 'ACCOUNT', accountId: acct.accountId, templateSuffix: acct.templateSuffix };
    const blocked = quiet ? isBlocked(vendorId) : evaluateGate(vendorId, feature).blocked;
    if (!blocked) return { source: 'PLATFORM' };
    return null;
  }

  /** Side-effect-free twin of routeFor (no gate logging) — for "can this vendor send at all?" checks. */
  async canSend(vendorId: string | null | undefined): Promise<boolean> {
    const found = vendorId ? await this.lookup(vendorId) : null;
    if (vendorId && found && this.notLive(vendorId, found)) return false;
    if (found?.account) return true;
    return !isBlocked(vendorId);
  }

  /**
   * Customer-facing WhatsApp stays off until the vendor goes live — but only while the gate ENFORCES
   * (default `shadow` changes nothing) and never for the legacy allow-list (Blue Ice).
   */
  private notLive(vendorId: string, found: VendorLookup): boolean {
    return gateMode() === 'enforce' && !isLegacyVendor(vendorId) && !found.live;
  }

  private readonly notLiveLogged = new Map<string, number>();

  private logNotLive(vendorId: string, feature: string) {
    const last = this.notLiveLogged.get(vendorId) ?? 0;
    if (Date.now() - last < 60_000) return;
    this.notLiveLogged.set(vendorId, Date.now());
    this.logger.warn(`BLOCKED ${feature} for vendor=${vendorId}: the vendor has not gone live yet (Settings -> onboarding checklist)`);
  }

  private async lookup(vendorId: string): Promise<VendorLookup | null> {
    const hit = this.readyCache.get(vendorId);
    if (hit && Date.now() - hit.at < READY_CACHE_TTL_MS) return hit.found;

    let account: ReadyAccount | null = null;
    let live = false;
    try {
      const vendor = await this.prisma.vendor.findUnique({ where: { id: vendorId }, select: { goLiveAt: true, whatsappTemplateSuffix: true, whatsappAccount: true } });
      if (!vendor) return null; // unknown vendor: the gate decides
      live = !!vendor.goLiveAt;
      const acct = vendor.whatsappAccount;
      if (acct && acct.status === 'READY' && acct.phoneNumberId && acct.tokenCipher && acct.tokenIv && acct.tokenTag) {
        account = {
          accountId: acct.id,
          // The suffix is a VENDOR setting (several vendors can share one account); the account value is a legacy fallback.
          templateSuffix: vendor.whatsappTemplateSuffix ?? acct.templateSuffix ?? null,
          creds: {
            phoneNumberId: acct.phoneNumberId,
            accessToken: openSecret({ cipher: acct.tokenCipher, iv: acct.tokenIv, tag: acct.tokenTag, keyVersion: acct.keyVersion }),
          },
        };
      }
    } catch (err) {
      // DB hiccup or undecryptable token: fall through to the gate decision (never throws into a send).
      if (Date.now() - this.lastDecryptWarn > 60_000) {
        this.lastDecryptWarn = Date.now();
        this.logger.warn(`WhatsApp account for vendor ${vendorId} unusable: ${err instanceof SecretBoxError ? err.message : (err as Error).message}`);
      }
      return null; // not cached — retry next send
    }
    const found: VendorLookup = { live, account };
    this.readyCache.set(vendorId, { at: Date.now(), found });
    return found;
  }

  /** Forget the cached template statuses of these accounts (after a webhook changed them). */
  invalidateTemplates(accountIds: string[]) {
    for (const id of accountIds) this.templateCache.delete(id);
  }

  /**
   * A webhook (quality / account update) says something changed on this WABA: re-check every account on it with
   * Meta right now and drop the caches. Never throws; returns how many accounts were checked.
   */
  async reverifyByWaba(wabaId: string): Promise<number> {
    const accounts = await this.prisma.whatsAppAccount.findMany({ where: { wabaId } });
    let n = 0;
    for (const a of accounts) {
      try {
        await this.verifyAccount(a);
        n++;
      } catch (err) {
        this.logger.warn(`Re-verify of account ${a.id} failed: ${(err as Error)?.message ?? String(err)}`);
      }
    }
    this.invalidate();
    return n;
  }

  invalidate(vendorId?: string) {
    if (vendorId) this.readyCache.delete(vendorId);
    else {
      this.readyCache.clear();
      this.templateCache.clear();
    }
  }

  // ── Read ────────────────────────────────────────────────────────────────────

  async getView(vendorId: string, opts: { isSuperAdmin?: boolean } = {}): Promise<WhatsAppAccountView> {
    const vendor = await this.prisma.vendor.findUnique({ where: { id: vendorId }, select: { id: true, whatsappTemplateSuffix: true, whatsappAccount: true } });
    if (!vendor) throw new NotFoundException('Vendor not found');
    const acct = vendor.whatsappAccount;

    let sharedWith: Array<{ id: string; name: string }> = [];
    if (acct) {
      sharedWith = await this.prisma.vendor.findMany({
        where: { whatsappAccountId: acct.id, id: { not: vendorId } },
        select: { id: true, name: true },
      });
    }

    const masterEnabled = process.env['WHATSAPP_ENABLED'] === 'true';
    const ready = !!acct && acct.status === 'READY' && !!acct.tokenCipher;
    const platform = !isBlocked(vendorId) && this.provider.isReady();
    return {
      masterEnabled,
      keyConfigured: secretKeyConfigured(),
      platformCredentials: !!process.env['META_WA_ACCESS_TOKEN'] && !!process.env['META_WA_PHONE_NUMBER_ID'],
      account: acct
        ? {
            id: acct.id,
            label: acct.label,
            wabaId: acct.wabaId,
            phoneNumberId: acct.phoneNumberId,
            displayNumber: acct.displayNumber,
            verifiedName: acct.verifiedName,
            status: acct.status,
            qualityRating: acct.qualityRating,
            lastHealthCheckAt: acct.lastHealthCheckAt,
            lastHealthError: acct.lastHealthError,
            hasToken: !!acct.tokenCipher,
            templateSuffix: vendor.whatsappTemplateSuffix ?? acct.templateSuffix ?? null,
            mode: accountMode(sharedWith.length + 1),
            connectionMethod: acct.connectionMethod ?? 'MANUAL',
            templatesSyncedAt: acct.templatesSyncedAt,
            sharedWith: opts.isSuperAdmin ? sharedWith : [],
            sharedCount: sharedWith.length,
          }
        : null,
      sending: !masterEnabled
        ? { allowed: false, via: 'NONE' }
        : ready
          ? { allowed: true, via: 'ACCOUNT' }
          : platform
            ? { allowed: true, via: 'PLATFORM' }
            : { allowed: false, via: 'NONE' },
      canEdit: !!opts.isSuperAdmin || sharedWith.length === 0,
      canEditSuffix: !!acct,
    };
  }

  async listAccounts() {
    const accounts = await this.prisma.whatsAppAccount.findMany({
      orderBy: { createdAt: 'asc' },
      include: { vendors: { select: { id: true, name: true } } },
    });
    return accounts.map((a) => ({
      id: a.id,
      label: a.label,
      wabaId: a.wabaId,
      phoneNumberId: a.phoneNumberId,
      displayNumber: a.displayNumber,
      status: a.status,
      qualityRating: a.qualityRating,
      lastHealthCheckAt: a.lastHealthCheckAt,
      lastHealthError: a.lastHealthError,
      mode: accountMode(a.vendors.length),
      connectionMethod: a.connectionMethod,
      vendors: a.vendors,
    }));
  }

  // ── Platform admin (P3 observability): list / assign / unassign / verify by account id ──────────

  /** Explicit allow-list serializer — never spreads the row, so token columns cannot leak. */
  private serializePlatformAccount(a: any) {
    return {
      id: a.id,
      label: a.label,
      wabaId: a.wabaId ?? null,
      phoneNumberId: a.phoneNumberId ?? null,
      displayNumber: a.displayNumber ?? null,
      verifiedName: a.verifiedName ?? null,
      status: a.status,
      qualityRating: a.qualityRating ?? null,
      lastHealthCheckAt: a.lastHealthCheckAt ?? null,
      lastHealthError: a.lastHealthError ?? null,
      hasToken: !!a.tokenCipher,
      templateSuffix: a.templateSuffix ?? null,
      mode: accountMode((a.vendors ?? []).length),
      connectionMethod: a.connectionMethod ?? 'MANUAL',
      templatesSyncedAt: a.templatesSyncedAt ?? null,
      vendorsCount: (a.vendors ?? []).length,
      vendors: (a.vendors ?? []).map((v: any) => ({ id: v.id, name: v.name, isActive: v.isActive })),
    };
  }

  private static readonly PLATFORM_VENDORS_INCLUDE = { vendors: { select: { id: true, name: true, isActive: true }, orderBy: { name: 'asc' as const } } };

  async listAccountsDetailed(query: { status?: WhatsAppAccountStatus; q?: string; page?: number; limit?: number }) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Record<string, any> = {};
    if (query.status) where.status = query.status;
    if (query.q) {
      const contains = { contains: query.q, mode: 'insensitive' as const };
      where.OR = [{ label: contains }, { displayNumber: contains }, { verifiedName: contains }, { phoneNumberId: contains }];
    }
    const [rows, total] = await Promise.all([
      this.prisma.whatsAppAccount.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit, include: WhatsAppAccountService.PLATFORM_VENDORS_INCLUDE }),
      this.prisma.whatsAppAccount.count({ where }),
    ]);
    return { data: rows.map((r) => this.serializePlatformAccount(r)), meta: { total, page, limit, totalPages: Math.ceil(total / limit) } };
  }

  /** Vendors with no WhatsApp account — id + name only (max 50). */
  async assignableVendors(q?: string) {
    return this.prisma.vendor.findMany({
      where: { whatsappAccountId: null, ...(q ? { name: { contains: q, mode: 'insensitive' } } : {}) },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 50,
    });
  }

  private async loadPlatformAccount(accountId: string) {
    const a = await this.prisma.whatsAppAccount.findUnique({ where: { id: accountId }, include: WhatsAppAccountService.PLATFORM_VENDORS_INCLUDE });
    if (!a) throw new NotFoundException('WhatsApp account not found');
    return a;
  }

  async assignVendor(accountId: string, vendorId: string, opts: { replace?: boolean; templateSuffix?: string | null }, actor: AuthUser) {
    const account = await this.prisma.whatsAppAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException('WhatsApp account not found');
    const vendor = await this.prisma.vendor.findUnique({ where: { id: vendorId }, select: { id: true, whatsappAccountId: true, whatsappTemplateSuffix: true } });
    if (!vendor) throw new NotFoundException('Vendor not found');
    if (vendor.whatsappAccountId !== accountId) {
      if (vendor.whatsappAccountId && !opts.replace) {
        throw new ConflictException({ statusCode: 409, code: 'VENDOR_HAS_ACCOUNT', message: 'This vendor already has a different WhatsApp account. Pass replace=true to switch it.' });
      }
      const suffixData = await this.suffixForLink(account, vendor, opts.templateSuffix);
      await this.prisma.vendor.update({ where: { id: vendorId }, data: { whatsappAccountId: accountId, ...suffixData } });
      this.invalidate(vendorId);
      await this.audit.log({
        vendorId,
        userId: actor.userId,
        userName: actor.name,
        action: 'ASSIGN',
        entity: 'WhatsAppAccount',
        entityId: accountId,
        changes: { before: { accountId: vendor.whatsappAccountId }, after: { accountId } },
      });
    }
    return this.serializePlatformAccount(await this.loadPlatformAccount(accountId));
  }

  /** Non-destructive: detaches the vendor only; the account row (and its stored token) is kept. */
  async unassignVendor(accountId: string, vendorId: string, actor: AuthUser) {
    const account = await this.prisma.whatsAppAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException('WhatsApp account not found');
    const vendor = await this.prisma.vendor.findUnique({ where: { id: vendorId }, select: { id: true, whatsappAccountId: true } });
    if (!vendor || vendor.whatsappAccountId !== accountId) throw new BadRequestException('This vendor is not assigned to that WhatsApp account.');
    await this.prisma.vendor.update({ where: { id: vendorId }, data: { whatsappAccountId: null } });
    this.invalidate(vendorId);
    await this.audit.log({
      vendorId,
      userId: actor.userId,
      userName: actor.name,
      action: 'UNASSIGN',
      entity: 'WhatsAppAccount',
      entityId: accountId,
      changes: { before: { accountId }, after: { accountId: null } },
    });
    return this.serializePlatformAccount(await this.loadPlatformAccount(accountId));
  }

  /** Re-check one account with Meta right now (a transient provider error keeps the status). */
  async verifyAccountById(accountId: string, actor: AuthUser) {
    const account = await this.prisma.whatsAppAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException('WhatsApp account not found');
    await this.verifyAccount(account);
    this.invalidate();
    await this.audit.log({ userId: actor.userId, userName: actor.name, action: 'VERIFY', entity: 'WhatsAppAccount', entityId: accountId });
    return this.serializePlatformAccount(await this.loadPlatformAccount(accountId));
  }

  // ── Write ───────────────────────────────────────────────────────────────────

  /**
   * Save a vendor's own sender. The credentials are verified against Meta FIRST — an invalid
   * token / wrong phone-number id is rejected and nothing is stored.
   */
  async connect(
    vendorId: string,
    dto: Omit<ConnectWhatsAppAccountDto, 'wabaId'> & { wabaId?: string },
    actor: AuthUser,
    opts: { isSuperAdmin?: boolean } = {},
  ): Promise<WhatsAppAccountView> {
    this.requireKey();
    const vendor = await this.requireVendor(vendorId);
    const existing = vendor.whatsappAccount;
    await this.assertMayReplaceCredentials(vendorId, existing, opts);
    const suffix = dto.templateSuffix === undefined ? (vendor.whatsappTemplateSuffix ?? existing?.templateSuffix ?? null) : dto.templateSuffix;
    await this.assertPhoneFree(dto.phoneNumberId, existing?.id);
    await this.assertSuffixFree(dto.wabaId ?? existing?.wabaId ?? null, suffix, vendorId);

    const info = await this.provider.fetchPhoneNumberInfo({ accessToken: dto.accessToken, phoneNumberId: dto.phoneNumberId });
    if (info.ok === false) {
      throw new BadRequestException(`WhatsApp rejected these credentials${info.code ? ` (code ${info.code})` : ''}: ${info.message}`);
    }
    await this.saveVerifiedAccount({
      vendor, existing, vendorId, actor,
      wabaId: dto.wabaId ?? existing?.wabaId ?? null,
      phoneNumberId: dto.phoneNumberId,
      accessToken: dto.accessToken,
      label: dto.label,
      suffix,
      info,
      method: 'MANUAL',
    });
    return this.getView(vendorId, opts);
  }

  /**
   * Meta Embedded Signup (V4 / Coexistence): the browser hands us the one-time OAuth `code` plus the WABA and
   * phone-number ids the signup produced. We exchange the code for a business token server-side, verify it,
   * store it sealed, then subscribe the app to the WABA's webhooks. The code and the token are never logged,
   * audited or returned. A failed webhook subscription does NOT roll the connection back — it is reported so
   * the owner can retry.
   */
  async connectViaEmbeddedSignup(
    vendorId: string,
    dto: EmbeddedSignupDto,
    actor: AuthUser,
    opts: { isSuperAdmin?: boolean } = {},
  ): Promise<EmbeddedSignupResult> {
    this.requireKey();
    if (!this.provider.embeddedSignupConfigured()) {
      throw new ServiceUnavailableException('Embedded Signup is not configured on this server yet. Contact the platform administrator.');
    }
    const vendor = await this.requireVendor(vendorId);
    const existing = vendor.whatsappAccount;
    await this.assertMayReplaceCredentials(vendorId, existing, opts);

    const exchanged = await this.provider.exchangeCode(dto.code);
    if (exchanged.ok === false) {
      throw new BadRequestException(`WhatsApp did not accept the sign-in${exchanged.code ? ` (code ${exchanged.code})` : ''}: ${exchanged.message}. Please start the sign-in again.`);
    }
    const accessToken = exchanged.accessToken;

    await this.assertPhoneFree(dto.phoneNumberId, existing?.id);
    const suffix = vendor.whatsappTemplateSuffix ?? existing?.templateSuffix ?? null;
    await this.assertSuffixFree(dto.wabaId, suffix, vendorId);

    const info = await this.provider.fetchPhoneNumberInfo({ accessToken, phoneNumberId: dto.phoneNumberId });
    if (info.ok === false) {
      throw new BadRequestException(`WhatsApp rejected the connected number${info.code ? ` (code ${info.code})` : ''}: ${info.message}`);
    }
    await this.saveVerifiedAccount({
      vendor, existing, vendorId, actor,
      wabaId: dto.wabaId,
      phoneNumberId: dto.phoneNumberId,
      accessToken,
      label: undefined,
      suffix,
      info,
      method: 'EMBEDDED_SIGNUP',
    });

    const sub = await this.provider.subscribeApp(dto.wabaId, accessToken);
    const view = await this.getView(vendorId, opts);
    if (sub.ok === true) return { ...view, webhooksSubscribed: true };
    this.logger.warn(`Embedded Signup for vendor ${vendorId}: webhooks not subscribed on WABA ${dto.wabaId} (${sub.message})`);
    return { ...view, webhooksSubscribed: false, warning: 'Connected, but webhooks are not subscribed yet — delivery reports will not arrive until you retry.' };
  }

  private requireKey() {
    if (!secretKeyConfigured()) {
      throw new ServiceUnavailableException('This server cannot store WhatsApp credentials yet (WHATSAPP_TOKEN_KEY is not configured). Contact the platform administrator.');
    }
  }

  /** Replacing the credentials of a sender that other brands also use is a platform-admin decision. */
  private async assertMayReplaceCredentials(vendorId: string, existing: WhatsAppAccount | null, opts: { isSuperAdmin?: boolean }) {
    if (!existing || opts.isSuperAdmin) return;
    const others = await this.prisma.vendor.count({ where: { whatsappAccountId: existing.id, id: { not: vendorId } } });
    if (others > 0) throw new ForbiddenException('This WhatsApp number is shared with other brands — ask the platform administrator to change it.');
  }

  private async assertPhoneFree(phoneNumberId: string, ownAccountId?: string) {
    const clash = await this.prisma.whatsAppAccount.findFirst({ where: { phoneNumberId, ...(ownAccountId ? { id: { not: ownAccountId } } : {}) } });
    if (clash) {
      throw new ConflictException('This Phone Number ID is already connected to another account. If the same company owns both brands, ask the platform administrator to link them.');
    }
  }

  /** Shared persistence of a VERIFIED sender (manual paste and Embedded Signup): seal the token, upsert, link, audit. */
  private async saveVerifiedAccount(p: {
    vendor: { name: string; whatsappTemplateSuffix?: string | null };
    existing: WhatsAppAccount | null;
    vendorId: string;
    actor: AuthUser;
    wabaId: string | null;
    phoneNumberId: string;
    accessToken: string;
    label?: string;
    suffix: string | null;
    info: { displayNumber: string | null; verifiedName: string | null; qualityRating: string | null };
    method: WhatsAppConnectionMethod;
  }): Promise<WhatsAppAccount> {
    const { existing, vendorId, actor, info } = p;
    const sealed = sealSecret(p.accessToken);
    const data = {
      label: p.label ?? existing?.label ?? p.vendor.name,
      wabaId: p.wabaId,
      phoneNumberId: p.phoneNumberId,
      displayNumber: info.displayNumber,
      verifiedName: info.verifiedName,
      qualityRating: info.qualityRating,
      tokenCipher: sealed.cipher,
      tokenIv: sealed.iv,
      tokenTag: sealed.tag,
      keyVersion: sealed.keyVersion,
      connectionMethod: p.method,
      status: 'READY' as const,
      lastHealthCheckAt: new Date(),
      lastHealthError: null,
    };
    const account = existing
      ? await this.prisma.whatsAppAccount.update({ where: { id: existing.id }, data })
      : await this.prisma.whatsAppAccount.create({ data });
    // The suffix is a vendor setting. Write it (and the link) only when something actually changes.
    const vendorData: Record<string, unknown> = {};
    if (!existing) vendorData['whatsappAccountId'] = account.id;
    if ((p.vendor.whatsappTemplateSuffix ?? null) !== p.suffix) vendorData['whatsappTemplateSuffix'] = p.suffix;
    if (Object.keys(vendorData).length) await this.prisma.vendor.update({ where: { id: vendorId }, data: vendorData });

    this.invalidateAccount(account.id, vendorId);
    await this.audit.log({
      vendorId,
      userId: actor.userId,
      userName: actor.name,
      action: existing ? 'UPDATE' : 'CREATE',
      entity: 'WhatsAppAccount',
      entityId: account.id,
      // never the token (or the sign-in code)
      changes: { after: { wabaId: p.wabaId, phoneNumberId: p.phoneNumberId, displayNumber: info.displayNumber, status: 'READY', connectionMethod: p.method } },
    });
    return account;
  }

  /** Re-check the sender with Meta right now (and refresh status / quality rating). */
  async verifyVendor(vendorId: string, actor: AuthUser, opts: { isSuperAdmin?: boolean } = {}): Promise<WhatsAppAccountView> {
    const vendor = await this.requireVendor(vendorId);
    if (!vendor.whatsappAccount) throw new BadRequestException('No WhatsApp account is connected for this vendor.');
    await this.verifyAccount(vendor.whatsappAccount);
    this.invalidateAccount(vendor.whatsappAccount.id, vendorId);
    await this.audit.log({ vendorId, userId: actor.userId, userName: actor.name, action: 'VERIFY', entity: 'WhatsAppAccount', entityId: vendor.whatsappAccount.id });
    return this.getView(vendorId, opts);
  }

  async disconnect(vendorId: string, actor: AuthUser, opts: { isSuperAdmin?: boolean } = {}): Promise<WhatsAppAccountView> {
    const vendor = await this.requireVendor(vendorId);
    const acct = vendor.whatsappAccount;
    if (!acct) return this.getView(vendorId, opts);

    const others = await this.prisma.vendor.count({ where: { whatsappAccountId: acct.id, id: { not: vendorId } } });
    if (others > 0 && !opts.isSuperAdmin) {
      throw new ForbiddenException('This WhatsApp number is shared with other brands — ask the platform administrator.');
    }
    await this.prisma.vendor.update({ where: { id: vendorId }, data: { whatsappAccountId: null } });
    if (others === 0) await this.prisma.whatsAppAccount.delete({ where: { id: acct.id } }); // token goes with the row
    this.invalidateAccount(acct.id, vendorId);
    await this.audit.log({ vendorId, userId: actor.userId, userName: actor.name, action: 'DELETE', entity: 'WhatsAppAccount', entityId: acct.id, changes: { before: { phoneNumberId: acct.phoneNumberId, displayNumber: acct.displayNumber } } });
    return this.getView(vendorId, opts);
  }

  /** Platform admin: let sister brands (same owner) share one sender. */
  async linkVendor(vendorId: string, accountId: string, actor: AuthUser, templateSuffix?: string | null): Promise<WhatsAppAccountView> {
    const vendor = await this.requireVendor(vendorId);
    const account = await this.prisma.whatsAppAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new NotFoundException('WhatsApp account not found');
    const suffixData = await this.suffixForLink(account, vendor, templateSuffix);
    await this.prisma.vendor.update({ where: { id: vendorId }, data: { whatsappAccountId: accountId, ...suffixData } });
    this.invalidate(vendorId);
    await this.audit.log({ vendorId, userId: actor.userId, userName: actor.name, action: 'LINK', entity: 'WhatsAppAccount', entityId: accountId, changes: { after: { phoneNumberId: account.phoneNumberId } } });
    return this.getView(vendorId, { isSuperAdmin: true });
  }

  /**
   * Platform admin: adopt the platform's env credentials (META_WA_ACCESS_TOKEN / META_WA_PHONE_NUMBER_ID)
   * as this vendor's own account — how Blue Ice moves from env to the database without pasting a token.
   */
  async importPlatformCredentials(vendorId: string, actor: AuthUser): Promise<WhatsAppAccountView> {
    const accessToken = process.env['META_WA_ACCESS_TOKEN'];
    const phoneNumberId = process.env['META_WA_PHONE_NUMBER_ID'];
    if (!accessToken || !phoneNumberId) throw new BadRequestException('Platform WhatsApp credentials are not set in the server environment.');
    const existing = await this.prisma.whatsAppAccount.findUnique({ where: { phoneNumberId } });
    if (existing) return this.linkVendor(vendorId, existing.id, actor);
    return this.connect(vendorId, { wabaId: process.env['META_WA_WABA_ID'] || undefined, phoneNumberId, accessToken }, actor, { isSuperAdmin: true });
  }

  // ── Health ──────────────────────────────────────────────────────────────────

  /** Daily job: re-verify every stored sender. Only updates the account; a failure never blocks Blue Ice (env fallback). */
  async runHealthCheck(): Promise<{ checked: number; invalid: number }> {
    const accounts = await this.prisma.whatsAppAccount.findMany({ where: { tokenCipher: { not: null } } });
    let invalid = 0;
    for (const a of accounts) {
      const status = await this.verifyAccount(a);
      if (status === 'TOKEN_INVALID') invalid++;
      else if (status === 'READY' && a.wabaId) await this.syncAccountTemplates(a).catch((e) => this.logger.warn(`Template sync failed for account ${a.id}: ${(e as Error).message}`));
    }
    this.invalidate();
    this.logger.log(`WhatsApp account health check: ${accounts.length} checked, ${invalid} with an invalid token`);
    return { checked: accounts.length, invalid };
  }

  private async verifyAccount(a: WhatsAppAccount): Promise<WhatsAppAccountStatus> {
    if (!a.tokenCipher || !a.tokenIv || !a.tokenTag || !a.phoneNumberId) {
      return this.saveHealth(a, 'NOT_CONFIGURED', 'No credentials stored');
    }
    let token: string;
    try {
      token = openSecret({ cipher: a.tokenCipher, iv: a.tokenIv, tag: a.tokenTag, keyVersion: a.keyVersion });
    } catch (err) {
      return this.saveHealth(a, 'TOKEN_INVALID', err instanceof SecretBoxError ? err.message : 'Stored token could not be read');
    }
    const info = await this.provider.fetchPhoneNumberInfo({ accessToken: token, phoneNumberId: a.phoneNumberId });
    if (info.ok === true) {
      await this.prisma.whatsAppAccount.update({
        where: { id: a.id },
        data: { status: a.status === 'SUSPENDED' ? 'SUSPENDED' : 'READY', displayNumber: info.displayNumber ?? a.displayNumber, verifiedName: info.verifiedName ?? a.verifiedName, qualityRating: info.qualityRating, lastHealthCheckAt: new Date(), lastHealthError: null },
      });
      return a.status === 'SUSPENDED' ? 'SUSPENDED' : 'READY';
    }
    // 401 / OAuth error 190 => the token is dead. Anything else (network, 5xx, rate limit) is transient: keep the status.
    if (info.status === 401 || info.code === 190) return this.saveHealth(a, 'TOKEN_INVALID', info.message);
    await this.prisma.whatsAppAccount.update({ where: { id: a.id }, data: { lastHealthCheckAt: new Date(), lastHealthError: info.message } });
    return a.status;
  }

  private async saveHealth(a: WhatsAppAccount, status: WhatsAppAccountStatus, error: string): Promise<WhatsAppAccountStatus> {
    await this.prisma.whatsAppAccount.update({ where: { id: a.id }, data: { status, lastHealthCheckAt: new Date(), lastHealthError: error.slice(0, 300) } });
    if (status === 'TOKEN_INVALID') this.logger.warn(`WhatsApp account ${a.id} (${a.label}) token invalid: ${error}`);
    return status;
  }

  // ── Templates ───────────────────────────────────────────────────────────────

  /**
   * May this template be sent through this account? Blocks only what we KNOW Meta has not approved:
   * after a successful sync, a template that is missing or not APPROVED is skipped (with the clear
   * reason in the log) instead of failing at Meta. Before the first sync nothing is blocked.
   */
  async templateSendable(accountId: string, finalName: string): Promise<boolean> {
    const hit = this.templateCache.get(accountId);
    let byName: Map<string, string> | null;
    if (hit && Date.now() - hit.at < READY_CACHE_TTL_MS) {
      byName = hit.byName;
    } else {
      try {
        const acct = await this.prisma.whatsAppAccount.findUnique({ where: { id: accountId }, select: { templatesSyncedAt: true, templates: { select: { name: true, status: true } } } });
        byName = acct?.templatesSyncedAt ? new Map(acct.templates.map((t) => [t.name, t.status])) : null;
      } catch {
        return true; // never block a send on a lookup failure
      }
      this.templateCache.set(accountId, { at: Date.now(), byName });
    }
    if (!byName) return true;
    const ok = byName.get(finalName) === 'APPROVED';
    if (!ok) this.logger.warn(`WhatsApp template "${finalName}" is not approved on account ${accountId} (${byName.get(finalName) ?? 'not found on Meta'}) — send skipped`);
    return ok;
  }

  /** The catalogue of templates this vendor needs, rendered with ITS brand name, with each one's review status. */
  async getTemplates(vendorId: string, opts: { isSuperAdmin?: boolean } = {}) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id: vendorId },
      select: { name: true, whatsappTemplateSuffix: true, branding: { select: { displayName: true } }, whatsappAccount: { select: { id: true, wabaId: true, status: true, templateSuffix: true, templatesSyncedAt: true, templates: true } } },
    });
    if (!vendor) throw new NotFoundException('Vendor not found');
    const acct = vendor.whatsappAccount;
    const brand = vendor.branding?.displayName ?? vendor.name;
    const byName = new Map((acct?.templates ?? []).map((t) => [t.name, t]));
    const synced = !!acct?.templatesSyncedAt;
    const suffix = vendor.whatsappTemplateSuffix ?? acct?.templateSuffix ?? null;
    const submit = await this.submitAvailability(vendorId, acct, suffix);
    const sampleUploadAvailable = this.provider.templateSampleUploadConfigured();

    const items = TEMPLATE_CATALOG.map((t) => {
      const finalName = templateNameFor(t.name, suffix);
      const found = byName.get(finalName);
      const status = !acct || !synced ? 'UNKNOWN' : (found?.status ?? 'NOT_FOUND');
      const submitBlockedReason =
        submit.blockedReason ?? (ON_META_STATUSES.has(status) ? `Already on WhatsApp (${status.toLowerCase()})` : null);
      const needsSample = headerMediaKind(t) !== null && !sampleUploadAvailable;
      return {
        name: t.name,
        finalName,
        title: t.title,
        usedFor: t.usedFor,
        required: t.required,
        internal: !!t.internal,
        header: t.header,
        body: renderTemplateBody(t, brand),
        /** The catalogue text with a {{brand}} placeholder, and the same text with no business name — the page picks one. */
        rawBody: t.body,
        neutralBody: renderNeutralBody(t),
        variables: t.variables,
        sample: t.sample,
        status,
        rejectedReason: found?.rejectedReason ?? null,
        canSubmit: !submitBlockedReason && !needsSample,
        submitBlockedReason: submitBlockedReason ?? (needsSample ? 'This server cannot upload the sample file Meta needs for this template (META_APP_ID is not configured)' : null),
      };
    });
    return {
      brand,
      templateSuffix: suffix,
      wabaId: acct?.wabaId ?? null,
      hasAccount: !!acct,
      syncedAt: acct?.templatesSyncedAt ?? null,
      canSync: !!acct?.wabaId,
      /** Other brands that use the same WhatsApp Business Account (names are never exposed to a vendor). */
      sharedWithCount: submit.sharedWithCount,
      sharedSender: submit.sharedWithCount > 0,
      /** Why "Submit to Meta" is unavailable for the whole account (null = available). */
      submitBlockedReason: submit.blockedReason,
      sampleUploadAvailable,
      approvedRequired: items.filter((i) => i.required && i.status === 'APPROVED').length,
      totalRequired: items.filter((i) => i.required).length,
      items,
      // The suffix is a vendor setting — editable by the vendor itself once a number is connected.
      canEdit: !!acct,
    };
  }

  /** Refresh template review statuses from Meta now (read-only call). */
  async syncVendorTemplates(vendorId: string, actor: AuthUser, opts: { isSuperAdmin?: boolean } = {}) {
    const vendor = await this.requireVendor(vendorId);
    const acct = vendor.whatsappAccount;
    if (!acct) throw new BadRequestException('Connect a WhatsApp number first.');
    if (!acct.wabaId) throw new BadRequestException('The WhatsApp Business Account ID is missing — re-enter your credentials including the WABA ID to read template statuses.');
    await this.syncAccountTemplates(acct, true);
    await this.audit.log({ vendorId, userId: actor.userId, userName: actor.name, action: 'SYNC', entity: 'WhatsAppTemplate', entityId: acct.id });
    return this.getTemplates(vendorId, opts);
  }

  /**
   * Can this vendor submit templates to Meta right now? Account-level reasons only (per-template status is added by
   * the caller). Also counts the OTHER brands on the same WhatsApp Business Account — template names are per WABA,
   * so brands on different numbers of one WABA collide exactly like brands on one number.
   */
  private async submitAvailability(
    vendorId: string,
    acct: Pick<WhatsAppAccount, 'id' | 'wabaId' | 'status'> | null | undefined,
    suffix: string | null,
  ): Promise<{ blockedReason: string | null; sharedWithCount: number }> {
    if (!acct) return { blockedReason: 'Connect a WhatsApp number first.', sharedWithCount: 0 };
    const sharing: Prisma.VendorWhereInput[] = [{ whatsappAccountId: acct.id }];
    if (acct.wabaId) sharing.push({ whatsappAccount: { wabaId: acct.wabaId } });
    const sharedWithCount = await this.prisma.vendor.count({ where: { id: { not: vendorId }, OR: sharing } });
    if (!acct.wabaId) return { blockedReason: 'The WhatsApp Business Account ID is missing — re-enter your credentials including the WABA ID.', sharedWithCount };
    if (acct.status !== 'READY') return { blockedReason: 'Your WhatsApp number is not active — fix the connection (re-connect or verify) before submitting templates.', sharedWithCount };
    // Brands on one WABA must not use the same template names. Same rule as when the suffix is set.
    const clash = await this.suffixClash(acct.wabaId, suffix, vendorId);
    return { blockedReason: clash, sharedWithCount };
  }

  /** Randomised 1–3 s gap between Meta calls (never a fixed interval). Overridable in tests. */
  protected async pauseBetweenSubmits(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 1000 + Math.floor(Math.random() * 2000)));
  }

  /**
   * Submit missing catalogue templates to Meta for review, named and worded for THIS vendor (its suffix, its brand).
   * Only ever creates templates that do not exist on the WABA yet — an existing one (any status) is skipped, so a
   * brand already approved (Blue Ice) is never touched and a double click / two brands cannot create duplicates.
   */
  async submitVendorTemplates(
    vendorId: string,
    actor: AuthUser,
    opts: { names?: string[]; includeOptional?: boolean; includeBrand?: boolean; brandName?: string; customBody?: string } = {},
    ctx: { isSuperAdmin?: boolean } = {},
  ): Promise<TemplateSubmitResult & { templates: Awaited<ReturnType<WhatsAppAccountService['getTemplates']>> }> {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id: vendorId },
      select: { name: true, whatsappTemplateSuffix: true, branding: { select: { displayName: true } }, whatsappAccount: true },
    });
    if (!vendor) throw new NotFoundException('Vendor not found');
    const acct = vendor.whatsappAccount;
    const suffix = vendor.whatsappTemplateSuffix ?? acct?.templateSuffix ?? null;
    // The business name written into the text: none by default ("Thank you for choosing us."), or the one typed at submit
    // time, or the Company Profile name. null = no name at all.
    const profileBrand = vendor.branding?.displayName ?? vendor.name;
    const brand: string | null = opts.includeBrand === true ? (opts.brandName?.trim() || profileBrand) : null;

    const availability = await this.submitAvailability(vendorId, acct, suffix);
    if (availability.blockedReason || !acct) throw new BadRequestException(availability.blockedReason ?? 'Connect a WhatsApp number first.');
    if (!acct.tokenCipher || !acct.tokenIv || !acct.tokenTag) throw new BadRequestException('No access token is stored for this WhatsApp number — re-enter your credentials.');

    let requested: Set<string> | null = null;
    if (opts.names?.length) {
      const known = new Set<string>(TEMPLATE_CATALOG.map((t) => t.name));
      const unknown = opts.names.filter((n) => !known.has(n));
      if (unknown.length) throw new BadRequestException(`Unknown template: ${unknown.join(', ')}`);
      requested = new Set(opts.names);
    }

    if (opts.customBody !== undefined && requested?.size !== 1) throw new BadRequestException('Your own message text can only be submitted for one template at a time.');

    if (this.submitting.has(acct.id)) throw new ConflictException('A template submission is already running for this WhatsApp number — wait a minute and check the statuses.');
    this.submitting.add(acct.id);
    const result: TemplateSubmitResult = { submitted: [], skipped: [], failed: [], aborted: null };
    try {
      let token: string;
      try {
        token = openSecret({ cipher: acct.tokenCipher, iv: acct.tokenIv, tag: acct.tokenTag, keyVersion: acct.keyVersion });
      } catch {
        throw new BadRequestException('Stored access token could not be read — re-enter your credentials.');
      }
      const creds: WhatsAppCredentials = { accessToken: token, phoneNumberId: acct.phoneNumberId ?? '' };

      // Look at Meta right now: never submit what already exists there.
      await this.syncAccountTemplates(acct, true);
      const existing = new Map(
        (await this.prisma.whatsAppTemplate.findMany({ where: { accountId: acct.id, language: SUBMIT_LANGUAGE } })).map((t) => [t.name, t.status]),
      );

      const todo = TEMPLATE_CATALOG.filter((t) => (requested ? requested.has(t.name) : t.required || !!opts.includeOptional));
      const handles = new Map<'DOCUMENT' | 'IMAGE', { handle?: string; error?: string }>();
      let attempted = 0;

      for (const t of todo) {
        const finalName = templateNameFor(t.name, suffix);
        const onMeta = existing.get(finalName);
        if (onMeta) {
          result.skipped.push({ name: t.name, finalName, reason: `Already on WhatsApp (${onMeta.toLowerCase()})` });
          continue;
        }
        if (result.aborted) {
          result.skipped.push({ name: t.name, finalName, reason: 'Not attempted — the run was stopped' });
          continue;
        }

        let headerHandle: string | undefined;
        const kind = headerMediaKind(t);
        if (kind) {
          let entry = handles.get(kind);
          if (!entry) {
            entry = await this.uploadSample(creds, kind);
            handles.set(kind, entry);
          }
          if (!entry.handle) {
            result.failed.push({ name: t.name, finalName, message: entry.error ?? 'Sample file upload failed' });
            continue;
          }
          headerHandle = entry.handle;
        }

        let payload;
        try {
          payload = buildSubmitPayload(t, brand, finalName, headerHandle, opts.customBody);
        } catch (err) {
          if (!(err instanceof TemplateSubmitError)) throw err;
          result.failed.push({ name: t.name, finalName, message: err.message });
          continue;
        }

        if (attempted > 0) await this.pauseBetweenSubmits();
        attempted++;
        const res = await this.provider.createTemplate(creds, acct.wabaId as string, payload as unknown as Record<string, unknown>);
        if (res.ok === true) {
          result.submitted.push({ name: t.name, finalName, status: res.status });
          await this.prisma.whatsAppTemplate.upsert({
            where: { accountId_name_language: { accountId: acct.id, name: finalName, language: SUBMIT_LANGUAGE } },
            create: { accountId: acct.id, name: finalName, language: SUBMIT_LANGUAGE, category: res.category, status: res.status, rejectedReason: null, syncedAt: new Date() },
            update: { category: res.category, status: res.status, rejectedReason: null, syncedAt: new Date() },
          });
          await this.audit.log({ vendorId, userId: actor.userId, userName: actor.name, action: 'SUBMIT', entity: 'WhatsAppTemplate', entityId: acct.id, changes: { after: { name: finalName, status: res.status, businessNameInText: brand } } });
        } else if (res.alreadyExists) {
          result.skipped.push({ name: t.name, finalName, reason: 'Already on WhatsApp' });
        } else if (res.permissionDenied) {
          result.failed.push({ name: t.name, finalName, message: res.message });
          result.aborted = 'Your WhatsApp access token is not allowed to create templates. Re-connect the number and grant the "whatsapp_business_management" permission, then try again.';
        } else if (res.code === 190) {
          result.failed.push({ name: t.name, finalName, message: res.message });
          result.aborted = 'Your WhatsApp access token is no longer valid. Re-connect the number and try again.';
        } else {
          // status 0 = timeout / dropped connection: Meta may or may not have created it — the final sync below tells.
          result.failed.push({ name: t.name, finalName, message: res.status === 0 ? `${res.message} — check the status after syncing` : res.message });
        }
      }

      // Reconcile with Meta (covers ambiguous timeouts) — a failure here must not hide what was submitted.
      if (attempted > 0) await this.syncAccountTemplates(acct, false);
    } finally {
      this.submitting.delete(acct.id);
    }
    this.templateCache.delete(acct.id);
    return { ...result, templates: await this.getTemplates(vendorId, ctx) };
  }

  /** The text a template has on WhatsApp right now (it may differ from the catalogue), and whether it can be edited. */
  async getTemplateText(vendorId: string, name: string) {
    const { t, acct, finalName, creds } = await this.templateContext(vendorId, name);
    const found = await this.findOnMeta(creds, acct, finalName);
    const body = found.components.find((c) => c['type'] === 'BODY')?.['text'];
    return { name: t.name, finalName, status: found.status, body: typeof body === 'string' ? body : '', editable: EDITABLE_STATUSES.has(found.status) };
  }

  /**
   * Replace the message text of a template that already exists on the WABA. Header / footer / buttons are kept; the
   * template goes back into Meta review. Meta limits an approved template to 1 edit a day and 10 in 30 days.
   */
  async editVendorTemplate(vendorId: string, actor: AuthUser, name: string, newBody: string, ctx: { isSuperAdmin?: boolean } = {}) {
    const { t, acct, finalName, creds } = await this.templateContext(vendorId, name);
    let body: string;
    try {
      body = checkCustomBody(t, newBody);
    } catch (err) {
      if (err instanceof TemplateSubmitError) throw new BadRequestException(err.message);
      throw err;
    }

    if (this.submitting.has(acct.id)) throw new ConflictException('A template submission is already running for this WhatsApp number — wait a minute and check the statuses.');
    this.submitting.add(acct.id);
    try {
      const found = await this.findOnMeta(creds, acct, finalName);
      if (!EDITABLE_STATUSES.has(found.status)) throw new BadRequestException(`A template that is ${found.status.toLowerCase()} cannot be edited — wait for Meta to finish reviewing it.`);
      const before = found.components.find((c) => c['type'] === 'BODY')?.['text'];

      // Meta replaces ALL components with what is sent, so everything that must stay is sent back.
      const components: Array<Record<string, unknown>> = [];
      for (const c of found.components) {
        if (c['type'] === 'BODY') continue;
        if (c['type'] === 'HEADER' && (c['format'] === 'DOCUMENT' || c['format'] === 'IMAGE')) {
          // The returned sample is a download URL, which Meta does not accept back — upload a fresh one.
          const sample = await this.uploadSample(creds, c['format']);
          if (!sample.handle) throw new BadRequestException(sample.error ?? 'Sample file upload failed');
          components.push({ type: 'HEADER', format: c['format'], example: { header_handle: [sample.handle] } });
        } else {
          components.push(c);
        }
      }
      components.push(bodyComponent(t, body) as unknown as Record<string, unknown>);

      const res = await this.provider.editTemplate(creds, found.id, components);
      if (res.ok === false) {
        const hint = res.status === 0 ? ' — refresh the status to see whether the change arrived' : '';
        throw new BadRequestException(`WhatsApp did not accept the change${res.code ? ` (code ${res.code})` : ''}: ${res.message}${hint}`);
      }
      // Stop treating it as approved until Meta says so again (the sync below brings the real status).
      await this.prisma.whatsAppTemplate.updateMany({ where: { accountId: acct.id, name: finalName, language: SUBMIT_LANGUAGE }, data: { status: 'PENDING', rejectedReason: null } });
      await this.audit.log({ vendorId, userId: actor.userId, userName: actor.name, action: 'UPDATE', entity: 'WhatsAppTemplate', entityId: acct.id, changes: { before: { name: finalName, body: before ?? null }, after: { name: finalName, body } } });
      await this.syncAccountTemplates(acct, false);
    } finally {
      this.submitting.delete(acct.id);
    }
    this.templateCache.delete(acct.id);
    return this.getTemplates(vendorId, ctx);
  }

  /** Shared checks for reading / editing one template: known name, usable account, no name clash on the WABA. */
  private async templateContext(vendorId: string, name: string) {
    const t = TEMPLATE_CATALOG.find((c) => c.name === name);
    if (!t) throw new BadRequestException(`Unknown template: ${name}`);
    const vendor = await this.requireVendor(vendorId);
    const acct = vendor.whatsappAccount;
    const suffix = vendor.whatsappTemplateSuffix ?? acct?.templateSuffix ?? null;
    const availability = await this.submitAvailability(vendorId, acct, suffix);
    if (availability.blockedReason || !acct) throw new BadRequestException(availability.blockedReason ?? 'Connect a WhatsApp number first.');
    if (!acct.tokenCipher || !acct.tokenIv || !acct.tokenTag) throw new BadRequestException('No access token is stored for this WhatsApp number — re-enter your credentials.');
    let token: string;
    try {
      token = openSecret({ cipher: acct.tokenCipher, iv: acct.tokenIv, tag: acct.tokenTag, keyVersion: acct.keyVersion });
    } catch {
      throw new BadRequestException('Stored access token could not be read — re-enter your credentials.');
    }
    const creds: WhatsAppCredentials = { accessToken: token, phoneNumberId: acct.phoneNumberId ?? '' };
    return { t, acct, finalName: templateNameFor(t.name, suffix), creds };
  }

  private async findOnMeta(creds: WhatsAppCredentials, acct: WhatsAppAccount, finalName: string) {
    const res = await this.provider.findTemplate(creds, acct.wabaId as string, finalName, SUBMIT_LANGUAGE);
    if (res.ok === false) throw new BadRequestException(`WhatsApp could not read the template${res.code ? ` (code ${res.code})` : ''}: ${res.message}`);
    if (!res.template) throw new NotFoundException(`"${finalName}" is not on WhatsApp yet`);
    return res.template;
  }

  private async uploadSample(creds: WhatsAppCredentials, kind: 'DOCUMENT' | 'IMAGE'): Promise<{ handle?: string; error?: string }> {
    if (!this.provider.templateSampleUploadConfigured()) {
      return { error: 'This server cannot upload the sample file Meta needs for this template (META_APP_ID is not configured).' };
    }
    const file = await sampleFor(kind);
    const up = await this.provider.uploadTemplateSample(creds, file);
    return up.ok === true ? { handle: up.handle } : { error: `Sample file upload failed${up.code ? ` (code ${up.code})` : ''}: ${up.message}` };
  }

  private async syncAccountTemplates(a: WhatsAppAccount, throwOnError = false): Promise<void> {
    if (!a.wabaId || !a.tokenCipher || !a.tokenIv || !a.tokenTag) return;
    let token: string;
    try {
      token = openSecret({ cipher: a.tokenCipher, iv: a.tokenIv, tag: a.tokenTag, keyVersion: a.keyVersion });
    } catch {
      if (throwOnError) throw new BadRequestException('Stored access token could not be read — re-enter your credentials.');
      return;
    }
    const res = await this.provider.listTemplates({ accessToken: token, phoneNumberId: a.phoneNumberId ?? '' }, a.wabaId);
    if (res.ok === false) {
      if (throwOnError) throw new BadRequestException(`WhatsApp could not list templates${res.code ? ` (code ${res.code})` : ''}: ${res.message}`);
      this.logger.warn(`Template sync for account ${a.id} failed: ${res.message}`);
      return;
    }
    const now = new Date();
    const names = res.templates.map((t) => t.name);
    await this.prisma.$transaction([
      ...res.templates.map((t) =>
        this.prisma.whatsAppTemplate.upsert({
          where: { accountId_name_language: { accountId: a.id, name: t.name, language: t.language } },
          create: { accountId: a.id, name: t.name, language: t.language, category: t.category, status: t.status, rejectedReason: t.rejectedReason, syncedAt: now },
          update: { category: t.category, status: t.status, rejectedReason: t.rejectedReason, syncedAt: now },
        }),
      ),
      this.prisma.whatsAppTemplate.deleteMany({ where: { accountId: a.id, name: { notIn: names } } }),
      this.prisma.whatsAppAccount.update({ where: { id: a.id }, data: { templatesSyncedAt: now } }),
    ]);
    this.templateCache.delete(a.id);
  }

  /**
   * This vendor's template-name suffix (a VENDOR setting — vendors sharing one account/WABA each get their own,
   * so their template names and brand wording never collide). Not a credential edit: no platform-admin needed.
   */
  async updateSettings(vendorId: string, dto: UpdateWhatsAppSettingsDto, actor: AuthUser, opts: { isSuperAdmin?: boolean } = {}): Promise<WhatsAppAccountView> {
    const vendor = await this.requireVendor(vendorId);
    const acct = vendor.whatsappAccount;
    if (!acct) throw new BadRequestException('Connect a WhatsApp number first.');
    const suffix = dto.templateSuffix ?? null;
    const before = vendor.whatsappTemplateSuffix ?? null;

    // The deprecated account-level suffix is only a fallback for vendors with no suffix of their own. Clear it
    // once every other vendor on the account has its own, so an explicit "no suffix" can really mean none.
    const others = await this.prisma.vendor.findMany({ where: { whatsappAccountId: acct.id, id: { not: vendorId } }, select: { whatsappTemplateSuffix: true } });
    const canClearLegacy = others.every((o) => o.whatsappTemplateSuffix != null);
    const effective = suffix ?? (canClearLegacy ? null : (acct.templateSuffix ?? null));
    await this.assertSuffixFree(acct.wabaId, effective, vendorId);

    await this.prisma.vendor.update({ where: { id: vendorId }, data: { whatsappTemplateSuffix: suffix } });
    if (acct.templateSuffix && canClearLegacy) await this.prisma.whatsAppAccount.update({ where: { id: acct.id }, data: { templateSuffix: null } });
    this.invalidateAccount(acct.id, vendorId);
    this.templateCache.delete(acct.id);
    await this.audit.log({ vendorId, userId: actor.userId, userName: actor.name, action: 'UPDATE', entity: 'WhatsAppAccount', entityId: acct.id, changes: { before: { templateSuffix: before }, after: { templateSuffix: suffix } } });
    return this.getView(vendorId, opts);
  }

  /**
   * Template names are per WABA, so among the vendors whose account sits on the same WABA at most one may use the
   * plain names (no suffix) and every other suffix must be unique. `suffix` is the suffix `selfVendorId` WILL use.
   */
  private async assertSuffixFree(wabaId: string | null, suffix: string | null, selfVendorId: string) {
    const message = await this.suffixClash(wabaId, suffix, selfVendorId);
    if (message) throw new ConflictException(message);
  }

  /** The message `assertSuffixFree` would throw, or null when `suffix` is free on this WABA. */
  private async suffixClash(wabaId: string | null, suffix: string | null, selfVendorId: string): Promise<string | null> {
    if (!wabaId) return null;
    const others = await this.prisma.vendor.findMany({
      where: { id: { not: selfVendorId }, whatsappAccount: { wabaId } },
      select: { whatsappTemplateSuffix: true, whatsappAccount: { select: { templateSuffix: true } } },
    });
    const wanted = suffix ?? null;
    const clash = others.some((o) => (o.whatsappTemplateSuffix ?? o.whatsappAccount?.templateSuffix ?? null) === wanted);
    if (!clash) return null;
    return wanted
      ? `Another brand on this WhatsApp Business Account already uses the template suffix "${wanted}". Choose a different suffix.`
      : `Another brand on this WhatsApp Business Account already uses the plain template names — give this brand its own template suffix (e.g. its short name).`;
  }

  /**
   * Linking a vendor to an existing account: the suffix it will end up with must not collide with a vendor already
   * on that WABA. Returns the vendor columns to write (only when the caller supplied a suffix).
   */
  private async suffixForLink(
    account: { wabaId: string | null; templateSuffix: string | null },
    vendor: { id: string; whatsappTemplateSuffix?: string | null },
    requested: string | null | undefined,
  ): Promise<{ whatsappTemplateSuffix?: string | null }> {
    const effective = requested !== undefined ? requested : (vendor.whatsappTemplateSuffix ?? account.templateSuffix ?? null);
    await this.assertSuffixFree(account.wabaId, effective, vendor.id);
    return requested !== undefined ? { whatsappTemplateSuffix: requested } : {};
  }

  // ── helpers ─────────────────────────────────────────────────────────────────

  private invalidateAccount(accountId: string, vendorId: string) {
    // every vendor sharing the account must re-read it
    this.readyCache.delete(vendorId);
    void this.prisma.vendor
      .findMany({ where: { whatsappAccountId: accountId }, select: { id: true } })
      .then((vs) => vs.forEach((v) => this.readyCache.delete(v.id)))
      .catch(() => this.readyCache.clear());
  }

  private async requireVendor(vendorId: string) {
    const vendor = await this.prisma.vendor.findUnique({ where: { id: vendorId }, select: { id: true, name: true, whatsappTemplateSuffix: true, whatsappAccount: true } });
    if (!vendor) throw new NotFoundException('Vendor not found');
    return vendor;
  }
}
