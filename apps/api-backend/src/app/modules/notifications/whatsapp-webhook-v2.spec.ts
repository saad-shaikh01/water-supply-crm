import { createHmac } from 'crypto';
import { ForbiddenException, Logger } from '@nestjs/common';
import { extractEvents, extractStatuses } from './whatsapp-webhook.util';
import { WhatsAppStatusService } from './whatsapp-status.service';
import { WhatsAppEventsService } from './whatsapp-events.service';
import { WhatsAppWebhookController } from './whatsapp-webhook.controller';

const SECRET = 'app-secret';
const sign = (body: Buffer, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const WABA = '1000000000001';

const change = (field: string, value: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id: WABA, time: 1795094400, changes: [{ field, value }], ...extra });
const body = (...entries: unknown[]) => ({ object: 'whatsapp_business_account', entry: entries });
const templateEvent = (event: string, over: Record<string, unknown> = {}) => ({
  event, message_template_id: 1, message_template_name: 'delivery_receipt_lorem', message_template_language: 'en', reason: 'NONE', ...over,
});

describe('extractEvents / extractStatuses', () => {
  it('lifts field, WABA id (entry.id) and phone-number id (value.metadata) out of every change', () => {
    const evs = extractEvents(
      body(
        change('messages', { metadata: { phone_number_id: 'PN1' }, statuses: [{ id: 'w1', status: 'delivered' }] }),
        change('message_template_status_update', templateEvent('APPROVED')),
      ),
    );
    expect(evs.map((e) => [e.field, e.wabaId, e.phoneNumberId])).toEqual([
      ['messages', WABA, 'PN1'],
      ['message_template_status_update', WABA, null],
    ]);
    expect(evs[0].time).toBe(1795094400);
  });

  it('extractStatuses also returns the sending phone-number id', () => {
    const s = extractStatuses(body(change('messages', { metadata: { phone_number_id: 'PN1' }, statuses: [{ id: 'w1', status: 'read' }] })));
    expect(s).toEqual([{ id: 'w1', status: 'read', phoneNumberId: 'PN1' }]);
  });

  it('never throws on junk', () => {
    for (const junk of [null, undefined, 'x', 1, {}, { entry: 'x' }, { entry: [null, { changes: [null, 5] }] }]) {
      expect(() => extractEvents(junk)).not.toThrow();
    }
  });
});

describe('WhatsAppStatusService — phone-number mismatch is warn-only', () => {
  it('applies the report anyway and logs a warning when the number differs', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const prisma = {
      notificationLog: {
        findFirst: jest.fn().mockResolvedValue({ id: 'log1', deliveryStatus: null, deliveredAt: null, errorCode: null, phoneNumberId: 'PN-SENT' }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const svc = new WhatsAppStatusService(prisma as never);
    const matched = await svc.handle(body(change('messages', { metadata: { phone_number_id: 'PN-OTHER' }, statuses: [{ id: 'w1', status: 'delivered' }] })));
    expect(matched).toBe(1);
    expect(prisma.notificationLog.update).toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(' ')).toMatch(/PN-OTHER.*PN-SENT/);
    warn.mockRestore();
  });

  it('stays silent when the numbers match or the row has none (older rows)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const prisma = { notificationLog: { findFirst: jest.fn(), update: jest.fn().mockResolvedValue({}) } };
    const svc = new WhatsAppStatusService(prisma as never);
    for (const rowPhone of ['PN1', null]) {
      prisma.notificationLog.findFirst.mockResolvedValue({ id: 'l', deliveryStatus: null, deliveredAt: null, errorCode: null, phoneNumberId: rowPhone });
      await svc.handle(body(change('messages', { metadata: { phone_number_id: 'PN1' }, statuses: [{ id: 'w', status: 'delivered' }] })));
    }
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('WhatsAppEventsService', () => {
  let prisma: any;
  let accounts: { invalidateTemplates: jest.Mock; reverifyByWaba: jest.Mock };
  let svc: WhatsAppEventsService;
  const ev = (field: string, value: Record<string, unknown>, time: number | null = 1795094400) => extractEvents(body({ ...change(field, value), time: time ?? undefined }))[0];

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    prisma = {
      whatsAppAccount: { findMany: jest.fn().mockResolvedValue([{ id: 'acc-1' }, { id: 'acc-2' }]) },
      whatsAppTemplate: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn().mockResolvedValue({}) },
    };
    accounts = { invalidateTemplates: jest.fn(), reverifyByWaba: jest.fn().mockResolvedValue(2) };
    svc = new WhatsAppEventsService(prisma, accounts as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it('owns exactly the three account-level fields', () => {
    expect(['message_template_status_update', 'phone_number_quality_update', 'account_update', 'messages', 'history', 'smb_message_echoes'].map((f) => svc.handles(f))).toEqual([true, true, true, false, false, false]);
  });

  it.each([
    ['APPROVED', 'APPROVED', null],
    ['REJECTED', 'REJECTED', 'INVALID_FORMAT'],
    ['PENDING', 'PENDING', null],
    ['PAUSED', 'PAUSED', null],
    ['DISABLED', 'DISABLED', null],
  ])('template %s -> upserted as %s on EVERY account of that WABA, and the template cache cleared', async (event, status, reason) => {
    await svc.handle(ev('message_template_status_update', templateEvent(event, reason ? { reason } : {})));
    expect(prisma.whatsAppAccount.findMany).toHaveBeenCalledWith({ where: { wabaId: WABA }, select: { id: true } });
    expect(prisma.whatsAppTemplate.upsert).toHaveBeenCalledTimes(2);
    const first = prisma.whatsAppTemplate.upsert.mock.calls[0][0];
    expect(first.where).toEqual({ accountId_name_language: { accountId: 'acc-1', name: 'delivery_receipt_lorem', language: 'en' } });
    expect(first.update).toMatchObject({ status, rejectedReason: reason });
    expect(first.create).toMatchObject({ accountId: 'acc-1', name: 'delivery_receipt_lorem', status, rejectedReason: reason });
    expect(accounts.invalidateTemplates).toHaveBeenCalledWith(['acc-1', 'acc-2']);
  });

  it('is idempotent: the same event twice writes the same facts', async () => {
    const e = ev('message_template_status_update', templateEvent('APPROVED'));
    await svc.handle(e);
    await svc.handle(e);
    const [a, b] = [prisma.whatsAppTemplate.upsert.mock.calls[0][0], prisma.whatsAppTemplate.upsert.mock.calls[2][0]];
    expect(b).toEqual(a);
  });

  it('is out-of-order safe: an event older than what we already hold is ignored', async () => {
    prisma.whatsAppTemplate.findUnique.mockResolvedValue({ syncedAt: new Date(1795094500 * 1000) }); // newer than the event
    await svc.handle(ev('message_template_status_update', templateEvent('REJECTED', { reason: 'X' })));
    expect(prisma.whatsAppTemplate.upsert).not.toHaveBeenCalled();
    expect(accounts.invalidateTemplates).not.toHaveBeenCalled();
    prisma.whatsAppTemplate.findUnique.mockResolvedValue({ syncedAt: new Date(1795094300 * 1000) }); // older -> applied
    await svc.handle(ev('message_template_status_update', templateEvent('APPROVED')));
    expect(prisma.whatsAppTemplate.upsert).toHaveBeenCalledTimes(2);
  });

  it.each(['phone_number_quality_update', 'account_update'])('%s re-verifies the accounts on that WABA', async (field) => {
    await svc.handle(ev(field, { event: 'FLAGGED', current_limit: 'TIER_1K' }));
    expect(accounts.reverifyByWaba).toHaveBeenCalledWith(WABA);
  });

  it('never throws — a database or provider failure is swallowed', async () => {
    prisma.whatsAppAccount.findMany.mockRejectedValue(new Error('db down'));
    await expect(svc.handle(ev('message_template_status_update', templateEvent('APPROVED')))).resolves.toBeUndefined();
    accounts.reverifyByWaba.mockRejectedValue(new Error('meta down'));
    await expect(svc.handle(ev('account_update', {}))).resolves.toBeUndefined();
    await expect(svc.handle({ field: 'account_update', wabaId: null, phoneNumberId: null, time: null, value: null })).resolves.toBeUndefined();
  });

  it('ignores malformed template events and unknown WABAs', async () => {
    await svc.handle(ev('message_template_status_update', {}));
    prisma.whatsAppAccount.findMany.mockResolvedValue([]);
    await svc.handle(ev('message_template_status_update', templateEvent('APPROVED')));
    expect(prisma.whatsAppTemplate.upsert).not.toHaveBeenCalled();
  });
});

describe('WhatsAppWebhookController — dispatch by field', () => {
  const OLD = process.env;
  let statuses: { handleEvent: jest.Mock };
  let events: { handles: jest.Mock; handle: jest.Mock };
  let controller: WhatsAppWebhookController;
  const post = (b: unknown, signature?: string) => {
    const raw = Buffer.from(JSON.stringify(b));
    return controller.receive({ rawBody: raw } as never, signature ?? sign(raw), b);
  };

  beforeEach(() => {
    process.env = { ...OLD, META_WA_APP_SECRET: SECRET };
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    statuses = { handleEvent: jest.fn().mockResolvedValue(1) };
    events = { handles: jest.fn((f: string) => ['message_template_status_update', 'phone_number_quality_update', 'account_update'].includes(f)), handle: jest.fn().mockResolvedValue(undefined) };
    controller = new WhatsAppWebhookController(statuses as never, events as never);
  });
  afterEach(() => {
    process.env = OLD;
    jest.restoreAllMocks();
  });

  it('routes messages -> statuses and the three account fields -> events', async () => {
    const res = await post(
      body(
        change('messages', { metadata: { phone_number_id: 'PN1' }, statuses: [{ id: 'w1', status: 'delivered' }] }),
        change('message_template_status_update', templateEvent('APPROVED')),
        change('phone_number_quality_update', {}),
        change('account_update', {}),
      ),
    );
    expect(res).toEqual({ received: true, matched: 1 });
    expect(statuses.handleEvent).toHaveBeenCalledTimes(1);
    expect(events.handle.mock.calls.map((c) => c[0].field)).toEqual(['message_template_status_update', 'phone_number_quality_update', 'account_update']);
  });

  it('unknown fields (history, smb_*, anything new) are acknowledged with 200 and touch nothing', async () => {
    const res = await post(body(change('history', { messages: [{ text: { body: 'secret' } }] }), change('smb_message_echoes', {}), change('smb_app_state_sync', {}), change('brand_new_field', {})));
    expect(res).toEqual({ received: true, matched: 0 });
    expect(statuses.handleEvent).not.toHaveBeenCalled();
    expect(events.handle).not.toHaveBeenCalled();
  });

  it('inbound customer message content is never read (no status ever extracted from it)', async () => {
    const real = new WhatsAppStatusService({ notificationLog: { findFirst: jest.fn(), update: jest.fn() } } as never);
    const ctl = new WhatsAppWebhookController(real, events as never);
    const b = body(change('messages', { metadata: { phone_number_id: 'PN1' }, messages: [{ id: 'in1', from: '923001234567', text: { body: 'hello' } }] }));
    const raw = Buffer.from(JSON.stringify(b));
    await expect(ctl.receive({ rawBody: raw } as never, sign(raw), b)).resolves.toEqual({ received: true, matched: 0 });
  });

  it('answers 200 even when handling one event fails', async () => {
    statuses.handleEvent.mockRejectedValue(new Error('db down'));
    events.handle.mockRejectedValue(new Error('boom'));
    await expect(post(body(change('messages', { statuses: [{ id: 'w', status: 'read' }] }), change('account_update', {})))).resolves.toEqual({ received: true, matched: 0 });
  });

  it('the signature is STILL enforced for every field — forged template/account events change nothing', async () => {
    const forged = body(change('message_template_status_update', templateEvent('APPROVED')));
    await expect(post(forged, sign(Buffer.from('other'), 'attacker'))).rejects.toThrow(ForbiddenException);
    await expect(post(forged, 'sha256=00')).rejects.toThrow(ForbiddenException);
    expect(events.handle).not.toHaveBeenCalled();
    expect(statuses.handleEvent).not.toHaveBeenCalled();
  });
});
