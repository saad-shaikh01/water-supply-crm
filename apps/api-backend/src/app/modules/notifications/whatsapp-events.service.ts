import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@water-supply-crm/database';
import { WhatsAppAccountService } from '../whatsapp/whatsapp-account.service';
import type { MetaWebhookEvent } from './whatsapp-webhook.util';

/** Template review states we store. Anything else Meta invents is kept upper-cased (it is not APPROVED, so it blocks sends). */
const TEMPLATE_STATUS: Record<string, string> = {
  APPROVED: 'APPROVED',
  REINSTATED: 'APPROVED',
  REJECTED: 'REJECTED',
  PENDING: 'PENDING',
  IN_APPEAL: 'PENDING',
  PAUSED: 'PAUSED',
  FLAGGED: 'FLAGGED',
  DISABLED: 'DISABLED',
  PENDING_DELETION: 'DISABLED',
};

/**
 * Account-level webhook events (everything that is not a delivery report):
 *  - message_template_status_update -> mirror the review status into WhatsAppTemplate for every account on that WABA
 *  - phone_number_quality_update / account_update -> re-verify the accounts on that WABA with Meta
 * Idempotent (an upsert of the same facts), out-of-order safe (an event older than what we already hold is
 * ignored), and it NEVER throws — the webhook must answer 200 so Meta does not retry for days.
 */
@Injectable()
export class WhatsAppEventsService {
  private readonly logger = new Logger(WhatsAppEventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: WhatsAppAccountService,
  ) {}

  /** Returns true when the event's field is one this service owns. */
  handles(field: string): boolean {
    return field === 'message_template_status_update' || field === 'phone_number_quality_update' || field === 'account_update';
  }

  async handle(ev: MetaWebhookEvent): Promise<void> {
    try {
      if (!ev.wabaId) {
        this.logger.debug(`WhatsApp ${ev.field} event without a WABA id — ignored`);
        return;
      }
      if (ev.field === 'message_template_status_update') await this.templateStatus(ev);
      else if (ev.field === 'phone_number_quality_update' || ev.field === 'account_update') await this.reverify(ev);
    } catch (err) {
      this.logger.warn(`WhatsApp ${ev.field} event for WABA ${ev.wabaId} failed: ${(err as Error)?.message ?? String(err)}`);
    }
  }

  private async templateStatus(ev: MetaWebhookEvent) {
    const v = ev.value ?? {};
    const name = typeof v.message_template_name === 'string' ? v.message_template_name : '';
    const rawStatus = typeof v.event === 'string' ? v.event.toUpperCase() : '';
    if (!name || !rawStatus) {
      this.logger.debug('WhatsApp template event without a name or status — ignored');
      return;
    }
    const language = typeof v.message_template_language === 'string' && v.message_template_language ? v.message_template_language : 'en';
    const status = TEMPLATE_STATUS[rawStatus] ?? rawStatus;
    const reason = typeof v.reason === 'string' && v.reason && v.reason.toUpperCase() !== 'NONE' && status !== 'APPROVED' ? v.reason.slice(0, 300) : null;
    const category = typeof v.message_template_category === 'string' ? v.message_template_category : null;
    const at = ev.time ? new Date(ev.time * 1000) : new Date();

    const accounts = await this.prisma.whatsAppAccount.findMany({ where: { wabaId: ev.wabaId as string }, select: { id: true } });
    if (accounts.length === 0) {
      this.logger.debug(`WhatsApp template event for unknown WABA ${ev.wabaId} — ignored`);
      return;
    }
    const touched: string[] = [];
    for (const { id: accountId } of accounts) {
      const existing = await this.prisma.whatsAppTemplate.findUnique({
        where: { accountId_name_language: { accountId, name, language } },
        select: { syncedAt: true },
      });
      // Out of order / replayed: what we hold is already newer than this event.
      if (existing && existing.syncedAt.getTime() > at.getTime()) continue;
      await this.prisma.whatsAppTemplate.upsert({
        where: { accountId_name_language: { accountId, name, language } },
        create: { accountId, name, language, category, status, rejectedReason: reason, syncedAt: at },
        update: { status, rejectedReason: reason, syncedAt: at, ...(category ? { category } : {}) },
      });
      touched.push(accountId);
    }
    if (touched.length) this.accounts.invalidateTemplates(touched);
  }

  private async reverify(ev: MetaWebhookEvent) {
    const n = await this.accounts.reverifyByWaba(ev.wabaId as string);
    this.logger.log(`WhatsApp ${ev.field} for WABA ${ev.wabaId}: re-verified ${n} account(s)`);
  }
}
