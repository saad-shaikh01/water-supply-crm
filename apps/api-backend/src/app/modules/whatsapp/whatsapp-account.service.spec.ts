import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { WhatsAppAccountService } from './whatsapp-account.service';
import { openSecret, sealSecret } from '../../common/crypto/secret-box';
import { resetGateLogThrottle } from '../../common/tenant-gate/legacy-vendor-gate';
import { TEMPLATE_CATALOG } from './templates/template-catalog';

const ENV = [
  'WHATSAPP_GUARD_MODE', 'WHATSAPP_ALLOWED_VENDOR_IDS', 'WHATSAPP_TOKEN_KEY', 'WHATSAPP_TOKEN_KEY_VERSION',
  'META_WA_ACCESS_TOKEN', 'META_WA_PHONE_NUMBER_ID', 'WHATSAPP_ENABLED',
] as const;
const KEY = Buffer.alloc(32, 5).toString('base64');
const actor = { userId: 'u1', name: 'Admin', vendorId: 'v-lorem' } as never;
const dto = { wabaId: '1000000000001', phoneNumberId: '2000000000002', accessToken: 'EAAB-valid-token-1234567890' };

const acctRow = (over: Record<string, unknown> = {}) => {
  const sealed = sealSecret('EAAB-stored-token');
  return {
    id: 'acc-1', label: 'Lorem', wabaId: '1', phoneNumberId: '2000000000002', displayNumber: '+92 300 1111111', verifiedName: 'Lorem',
    tokenCipher: sealed.cipher, tokenIv: sealed.iv, tokenTag: sealed.tag, keyVersion: sealed.keyVersion,
    status: 'READY', qualityRating: 'GREEN', lastHealthCheckAt: null, lastHealthError: null, templateSuffix: null, templatesSyncedAt: null,
    createdAt: new Date(), updatedAt: new Date(),
    ...over,
  };
};

describe('WhatsAppAccountService', () => {
  const saved: Record<string, string | undefined> = {};
  let prisma: any;
  let provider: { fetchPhoneNumberInfo: jest.Mock; isReady: jest.Mock; listTemplates: jest.Mock; createTemplate: jest.Mock; uploadTemplateSample: jest.Mock; templateSampleUploadConfigured: jest.Mock };
  let audit: { log: jest.Mock };
  let service: WhatsAppAccountService;

  beforeEach(() => {
    ENV.forEach((k) => {
      saved[k] = process.env[k];
      delete process.env[k];
    });
    process.env['WHATSAPP_TOKEN_KEY'] = KEY;
    resetGateLogThrottle();
    prisma = {
      vendor: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0), update: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(async (ops: unknown[]) => Promise.all(ops)),
      whatsAppTemplate: { upsert: jest.fn((a: unknown) => a), deleteMany: jest.fn((a: unknown) => a) },
      whatsAppAccount: {
        findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }: any) => ({ id: 'acc-new', ...data })), update: jest.fn(async ({ data, where }: any) => ({ id: where.id, ...data })), delete: jest.fn().mockResolvedValue({}),
      },
    };
    provider = {
      isReady: jest.fn().mockReturnValue(true),
      fetchPhoneNumberInfo: jest.fn().mockResolvedValue({ ok: true, displayNumber: '+92 300 1111111', verifiedName: 'Lorem', qualityRating: 'GREEN' }),
      listTemplates: jest.fn().mockResolvedValue({ ok: true, templates: [] }),
      createTemplate: jest.fn(),
      uploadTemplateSample: jest.fn(),
      templateSampleUploadConfigured: jest.fn().mockReturnValue(true),
    };
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    service = new WhatsAppAccountService(prisma, provider as never, audit as never, {} as never);
  });
  afterEach(() => {
    ENV.forEach((k) => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  });

  describe('routing', () => {
    it("uses the vendor's READY account (decrypted in memory) and caches the lookup", async () => {
      prisma.vendor.findUnique.mockResolvedValue({ goLiveAt: new Date(), whatsappAccount: acctRow() });
      const r = await service.routeFor('v-lorem', 'f');
      expect(r).toEqual({ source: 'ACCOUNT', accountId: 'acc-1', templateSuffix: null, creds: { phoneNumberId: '2000000000002', accessToken: 'EAAB-stored-token' } });
      await service.routeFor('v-lorem', 'f');
      expect(prisma.vendor.findUnique).toHaveBeenCalledTimes(1);
    });

    it('a vendor without an account falls back to the platform path only while the gate allows it (shadow/off/allow-list)', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ goLiveAt: new Date(), whatsappAccount: null });
      expect(await service.routeFor('v-x', 'f')).toEqual({ source: 'PLATFORM' }); // default shadow
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      process.env['WHATSAPP_ALLOWED_VENDOR_IDS'] = 'v-bi';
      expect(await service.routeFor('v-bi', 'f')).toEqual({ source: 'PLATFORM' });
      expect(await service.routeFor('v-x2', 'f')).toBeNull();
      expect(await service.routeFor(undefined, 'f')).toBeNull();
    });

    it('TOKEN_INVALID / NOT_CONFIGURED accounts are not used: Blue Ice degrades to the env path, others are blocked', async () => {
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      process.env['WHATSAPP_ALLOWED_VENDOR_IDS'] = 'v-bi';
      prisma.vendor.findUnique.mockResolvedValue({ goLiveAt: new Date(), whatsappAccount: acctRow({ status: 'TOKEN_INVALID' }) });
      expect(await service.routeFor('v-bi', 'f')).toEqual({ source: 'PLATFORM' });
      expect(await service.routeFor('v-lorem', 'f')).toBeNull();
    });

    it('an undecryptable stored token never throws into a send: same degradation, and it is not cached', async () => {
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      process.env['WHATSAPP_ALLOWED_VENDOR_IDS'] = 'v-bi';
      const row = acctRow();
      process.env['WHATSAPP_TOKEN_KEY'] = Buffer.alloc(32, 6).toString('base64'); // key changed behind our back
      prisma.vendor.findUnique.mockResolvedValue({ goLiveAt: new Date(), whatsappAccount: row });
      expect(await service.routeFor('v-bi', 'f')).toEqual({ source: 'PLATFORM' });
      expect(await service.routeFor('v-lorem', 'f')).toBeNull();
      expect(prisma.vendor.findUnique).toHaveBeenCalledTimes(2); // retried, not cached as "no account"
    });

    it('a database error also degrades via the gate and never throws', async () => {
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      process.env['WHATSAPP_ALLOWED_VENDOR_IDS'] = 'v-bi';
      prisma.vendor.findUnique.mockRejectedValue(new Error('db down'));
      expect(await service.routeFor('v-bi', 'f')).toEqual({ source: 'PLATFORM' });
      expect(await service.routeFor('v-lorem', 'f')).toBeNull();
    });

    it('canSend is the side-effect-free twin', async () => {
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      process.env['WHATSAPP_ALLOWED_VENDOR_IDS'] = 'v-bi';
      prisma.vendor.findUnique.mockResolvedValue({ goLiveAt: new Date(), whatsappAccount: null });
      expect(await service.canSend('v-bi')).toBe(true);
      expect(await service.canSend('v-lorem')).toBe(false);
      prisma.vendor.findUnique.mockResolvedValue({ goLiveAt: new Date(), whatsappAccount: acctRow() });
      service.invalidate();
      expect(await service.canSend('v-lorem')).toBe(true);
    });
  });

  describe('go-live gate (enforce only)', () => {
    const notLive = (account: unknown = acctRow()) => ({ goLiveAt: null, whatsappAccount: account });

    it('a vendor that has not gone live sends nothing — even with a READY account — while the gate enforces', async () => {
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      process.env['WHATSAPP_ALLOWED_VENDOR_IDS'] = 'v-bi';
      prisma.vendor.findUnique.mockResolvedValue(notLive());
      expect(await service.routeFor('v-lorem', 'f')).toBeNull();
      expect(await service.canSend('v-lorem')).toBe(false);
    });

    it('after "Go live" the same vendor sends through its account', async () => {
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      prisma.vendor.findUnique.mockResolvedValue({ goLiveAt: new Date(), whatsappAccount: acctRow() });
      expect((await service.routeFor('v-lorem', 'f'))?.source).toBe('ACCOUNT');
    });

    it('the default shadow mode ignores it (nothing changes until the gate is switched on)', async () => {
      prisma.vendor.findUnique.mockResolvedValue(notLive(null));
      expect(await service.routeFor('v-lorem', 'f')).toEqual({ source: 'PLATFORM' });
    });

    it('the legacy allow-list (Blue Ice) is never held back by it', async () => {
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      process.env['WHATSAPP_ALLOWED_VENDOR_IDS'] = 'v-bi';
      prisma.vendor.findUnique.mockResolvedValue(notLive(null));
      expect(await service.routeFor('v-bi', 'f')).toEqual({ source: 'PLATFORM' });
    });
  });

  describe('connect', () => {
    beforeEach(() => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappAccount: null });
    });

    it('verifies with Meta FIRST, stores the token only encrypted, links the vendor and audits without the token', async () => {
      await service.connect('v-lorem', dto, actor);
      expect(provider.fetchPhoneNumberInfo).toHaveBeenCalledWith({ accessToken: dto.accessToken, phoneNumberId: dto.phoneNumberId });
      const saved = prisma.whatsAppAccount.create.mock.calls[0][0].data;
      expect(JSON.stringify(saved)).not.toContain(dto.accessToken);
      expect(openSecret({ cipher: saved.tokenCipher, iv: saved.tokenIv, tag: saved.tokenTag, keyVersion: saved.keyVersion })).toBe(dto.accessToken);
      expect(saved).toMatchObject({ label: 'Lorem', wabaId: dto.wabaId, phoneNumberId: dto.phoneNumberId, status: 'READY', displayNumber: '+92 300 1111111' });
      expect(prisma.vendor.update).toHaveBeenCalledWith({ where: { id: 'v-lorem' }, data: { whatsappAccountId: 'acc-new' } });
      expect(JSON.stringify(audit.log.mock.calls)).not.toContain(dto.accessToken);
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ vendorId: 'v-lorem', entity: 'WhatsAppAccount', action: 'CREATE' }));
    });

    it('rejects credentials Meta refuses — nothing is stored', async () => {
      provider.fetchPhoneNumberInfo.mockResolvedValue({ ok: false, status: 401, code: 190, message: 'Invalid OAuth access token' });
      await expect(service.connect('v-lorem', dto, actor)).rejects.toThrow(/rejected these credentials \(code 190\)/);
      expect(prisma.whatsAppAccount.create).not.toHaveBeenCalled();
      expect(prisma.vendor.update).not.toHaveBeenCalled();
    });

    it('cannot store a token when the server has no encryption key', async () => {
      delete process.env['WHATSAPP_TOKEN_KEY'];
      await expect(service.connect('v-lorem', dto, actor)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(provider.fetchPhoneNumberInfo).not.toHaveBeenCalled();
    });

    it('a Phone Number ID already used by another account is a conflict (link it instead)', async () => {
      prisma.whatsAppAccount.findFirst.mockResolvedValue({ id: 'other' });
      await expect(service.connect('v-lorem', dto, actor)).rejects.toBeInstanceOf(ConflictException);
    });

    it('a vendor sharing a sender with sister brands cannot change it; the platform admin can', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappAccount: acctRow() });
      prisma.vendor.count.mockResolvedValue(1);
      await expect(service.connect('v-lorem', dto, actor)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.connect('v-lorem', dto, actor, { isSuperAdmin: true })).resolves.toBeDefined();
      expect(prisma.whatsAppAccount.update).toHaveBeenCalled();
    });

    it('re-connecting updates the vendor’s own account in place', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappAccount: acctRow() });
      await service.connect('v-lorem', { ...dto, label: 'Lorem Main' }, actor);
      expect(prisma.whatsAppAccount.create).not.toHaveBeenCalled();
      expect(prisma.whatsAppAccount.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'acc-1' }, data: expect.objectContaining({ label: 'Lorem Main', status: 'READY' }) }));
    });
  });

  describe('disconnect / link / import', () => {
    it('disconnecting a sole account deletes it (the token goes with the row); a shared one is only unlinked', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappAccount: acctRow() });
      await service.disconnect('v-lorem', actor);
      expect(prisma.whatsAppAccount.delete).toHaveBeenCalledWith({ where: { id: 'acc-1' } });

      prisma.whatsAppAccount.delete.mockClear();
      prisma.vendor.count.mockResolvedValue(2);
      await expect(service.disconnect('v-lorem', actor)).rejects.toBeInstanceOf(ForbiddenException);
      await service.disconnect('v-lorem', actor, { isSuperAdmin: true });
      expect(prisma.whatsAppAccount.delete).not.toHaveBeenCalled();
      expect(prisma.vendor.update).toHaveBeenCalledWith({ where: { id: 'v-lorem' }, data: { whatsappAccountId: null } });
    });

    it('links sister brands to one sender', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-dear', name: 'Dear', whatsappAccount: null });
      prisma.whatsAppAccount.findUnique.mockResolvedValue({ id: 'acc-1', phoneNumberId: '2000000000002' });
      await service.linkVendor('v-dear', 'acc-1', actor);
      expect(prisma.vendor.update).toHaveBeenCalledWith({ where: { id: 'v-dear' }, data: { whatsappAccountId: 'acc-1' } });
    });

    it('imports the platform env credentials as the vendor’s own account (Blue Ice env -> DB)', async () => {
      process.env['META_WA_ACCESS_TOKEN'] = 'EAAB-platform-token-123456';
      process.env['META_WA_PHONE_NUMBER_ID'] = '9990001112223';
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-bi', name: 'Blue Ice', whatsappAccount: null });
      await service.importPlatformCredentials('v-bi', actor);
      const saved = prisma.whatsAppAccount.create.mock.calls[0][0].data;
      expect(saved.phoneNumberId).toBe('9990001112223');
      expect(saved.label).toBe('Blue Ice');
      expect(JSON.stringify(saved)).not.toContain('EAAB-platform-token');
    });

    it('refuses to import when the platform has no credentials', async () => {
      await expect(service.importPlatformCredentials('v-bi', actor)).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('health check', () => {
    it('marks a dead token TOKEN_INVALID (401 / code 190) but treats network errors as transient', async () => {
      prisma.whatsAppAccount.findMany.mockResolvedValue([acctRow({ id: 'a1', wabaId: null }), acctRow({ id: 'a2', wabaId: null }), acctRow({ id: 'a3', wabaId: null })]);
      provider.fetchPhoneNumberInfo
        .mockResolvedValueOnce({ ok: false, status: 401, code: 190, message: 'expired' })
        .mockResolvedValueOnce({ ok: false, status: 0, code: null, message: 'Timed out reaching WhatsApp' })
        .mockResolvedValueOnce({ ok: true, displayNumber: '+92', verifiedName: 'L', qualityRating: 'YELLOW' });
      const res = await service.runHealthCheck();
      expect(res).toEqual({ checked: 3, invalid: 1 });
      const updates = prisma.whatsAppAccount.update.mock.calls.map((c: any) => [c[0].where.id, c[0].data.status, c[0].data.lastHealthError]);
      expect(updates).toEqual([
        ['a1', 'TOKEN_INVALID', 'expired'],
        ['a2', undefined, 'Timed out reaching WhatsApp'], // status untouched
        ['a3', 'READY', null],
      ]);
    });

    it('a stored token that cannot be decrypted is TOKEN_INVALID, never a crash', async () => {
      const row = acctRow();
      process.env['WHATSAPP_TOKEN_KEY'] = Buffer.alloc(32, 8).toString('base64');
      prisma.whatsAppAccount.findMany.mockResolvedValue([row]);
      expect(await service.runHealthCheck()).toEqual({ checked: 1, invalid: 1 });
      expect(provider.fetchPhoneNumberInfo).not.toHaveBeenCalled();
    });

    it('a SUSPENDED account stays suspended even when Meta answers OK', async () => {
      prisma.whatsAppAccount.findMany.mockResolvedValue([acctRow({ status: 'SUSPENDED' })]);
      await service.runHealthCheck();
      expect(prisma.whatsAppAccount.update.mock.calls[0][0].data.status).toBe('SUSPENDED');
    });
  });

  describe('templates', () => {
    const vendorWith = (acct: Record<string, unknown> | null, brand: string | null = null) => ({
      id: 'v-lorem', name: 'Lorem Water', branding: brand ? { displayName: brand } : null, whatsappAccount: acct,
    });

    it('templateSendable: unknown before the first sync, then only APPROVED passes', async () => {
      prisma.whatsAppAccount.findUnique.mockResolvedValue({ templatesSyncedAt: null, templates: [] });
      expect(await service.templateSendable('acc-1', 'anything')).toBe(true);
      service.invalidate();
      prisma.whatsAppAccount.findUnique.mockResolvedValue({
        templatesSyncedAt: new Date(),
        templates: [{ name: 'balance_reminder', status: 'APPROVED' }, { name: 'delivery_receipt', status: 'PENDING' }],
      });
      expect(await service.templateSendable('acc-1', 'balance_reminder')).toBe(true);
      expect(await service.templateSendable('acc-1', 'delivery_receipt')).toBe(false); // not approved yet
      expect(await service.templateSendable('acc-1', 'order_approved')).toBe(false); // never created on Meta
    });

    it('a lookup failure never blocks a send', async () => {
      prisma.whatsAppAccount.findUnique.mockRejectedValue(new Error('db'));
      expect(await service.templateSendable('acc-1', 'x')).toBe(true);
    });

    it('the catalogue is rendered with the vendor’s OWN brand and carries each template’s status', async () => {
      prisma.vendor.findUnique.mockResolvedValue(
        vendorWith({
          id: 'acc-1', wabaId: '1000', templateSuffix: 'lorem', templatesSyncedAt: new Date(),
          templates: [{ name: 'delivery_receipt_lorem', status: 'APPROVED', rejectedReason: null }, { name: 'balance_reminder_lorem', status: 'REJECTED', rejectedReason: 'INVALID_FORMAT' }],
        }, 'LOREM WATER'),
      );
      const view = await service.getTemplates('v-lorem');
      const receipt = view.items.find((i) => i.name === 'delivery_receipt')!;
      expect(receipt.finalName).toBe('delivery_receipt_lorem');
      expect(receipt.status).toBe('APPROVED');
      expect(receipt.body).toContain('Thank you for choosing LOREM WATER.');
      expect(view.items.find((i) => i.name === 'balance_reminder')).toMatchObject({ status: 'REJECTED', rejectedReason: 'INVALID_FORMAT' });
      expect(view.items.find((i) => i.name === 'order_approved')!.status).toBe('NOT_FOUND');
      expect(JSON.stringify(view)).not.toMatch(/Blue Ice/);
      expect(view.approvedRequired).toBe(1);
    });

    it('before connecting / before a sync every template is UNKNOWN (not wrongly "missing")', async () => {
      prisma.vendor.findUnique.mockResolvedValue(vendorWith(null));
      expect((await service.getTemplates('v-lorem')).items.every((i) => i.status === 'UNKNOWN')).toBe(true);
    });

    it('sync mirrors Meta into the database (upserts, removes vanished templates, stamps the sync time)', async () => {
      const acct = acctRow({ wabaId: '1000' });
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappAccount: acct, branding: null });
      provider.listTemplates.mockResolvedValue({
        ok: true,
        templates: [{ name: 'balance_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED', rejectedReason: null }],
      });
      await service.syncVendorTemplates('v-lorem', actor);
      expect(provider.listTemplates).toHaveBeenCalledWith({ accessToken: 'EAAB-stored-token', phoneNumberId: '2000000000002' }, '1000');
      expect(prisma.whatsAppTemplate.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { accountId_name_language: { accountId: 'acc-1', name: 'balance_reminder', language: 'en' } } }));
      expect(prisma.whatsAppTemplate.deleteMany).toHaveBeenCalledWith({ where: { accountId: 'acc-1', name: { notIn: ['balance_reminder'] } } });
      expect(prisma.whatsAppAccount.update).toHaveBeenCalledWith({ where: { id: 'acc-1' }, data: { templatesSyncedAt: expect.any(Date) } });
    });

    it('sync explains itself when it cannot run (no account / no WABA id / Meta refuses)', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappAccount: null, branding: null });
      await expect(service.syncVendorTemplates('v-lorem', actor)).rejects.toThrow(/Connect a WhatsApp number/);
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappAccount: acctRow({ wabaId: null }), branding: null });
      await expect(service.syncVendorTemplates('v-lorem', actor)).rejects.toThrow(/Account ID is missing/);
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappAccount: acctRow({ wabaId: '1000' }), branding: null });
      provider.listTemplates.mockResolvedValue({ ok: false, status: 400, code: 100, message: 'Unsupported get request' });
      await expect(service.syncVendorTemplates('v-lorem', actor)).rejects.toThrow(/could not list templates \(code 100\)/);
    });

    it('two brands on one WABA cannot both use the plain names or the same suffix', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappTemplateSuffix: null, whatsappAccount: null });
      // another vendor already on this WABA uses the plain names
      prisma.vendor.findMany.mockResolvedValueOnce([{ whatsappTemplateSuffix: null, whatsappAccount: { templateSuffix: null } }]);
      await expect(service.connect('v-lorem', { ...dto, templateSuffix: undefined }, actor)).rejects.toBeInstanceOf(ConflictException);
      prisma.vendor.findMany.mockResolvedValue([]);
      await service.connect('v-lorem', { ...dto, templateSuffix: 'lorem' }, actor);
      // the suffix is a VENDOR setting now, not written on the (shareable) account
      expect(prisma.vendor.update.mock.calls.at(-1)[0]).toEqual({ where: { id: 'v-lorem' }, data: { whatsappAccountId: 'acc-new', whatsappTemplateSuffix: 'lorem' } });
      expect(prisma.whatsAppAccount.create.mock.calls.at(-1)[0].data.templateSuffix).toBeUndefined();
    });

    it('updateSettings: the suffix is the vendor’s own setting — no platform admin needed, even on a shared sender', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappTemplateSuffix: null, whatsappAccount: acctRow({ wabaId: '1000' }) });
      prisma.vendor.count.mockResolvedValue(1);
      await service.updateSettings('v-lorem', { templateSuffix: 'lorem' }, actor);
      expect(prisma.vendor.update).toHaveBeenCalledWith({ where: { id: 'v-lorem' }, data: { whatsappTemplateSuffix: 'lorem' } });
    });

    it('credential edits on a shared sender are still the platform admin’s', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem', whatsappTemplateSuffix: null, whatsappAccount: acctRow({ wabaId: '1000' }) });
      prisma.vendor.count.mockResolvedValue(1);
      await expect(service.connect('v-lorem', dto, actor)).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('submit templates to Meta', () => {
    const vendorRow = (over: Record<string, unknown> = {}, acct: Record<string, unknown> | null = acctRow({ wabaId: '1000' })) => ({
      id: 'v-lorem', name: 'Lorem Water', whatsappTemplateSuffix: 'lorem', branding: { displayName: 'LOREM WATER' }, whatsappAccount: acct, ...over,
    });
    const created = (id = '1') => ({ ok: true, id, status: 'PENDING', category: 'UTILITY' });
    let existing: Array<{ name: string; status: string }>;

    beforeEach(() => {
      existing = [];
      prisma.whatsAppTemplate.findMany = jest.fn(async () => existing);
      prisma.vendor.findUnique.mockResolvedValue(vendorRow());
      provider.createTemplate.mockResolvedValue(created());
      provider.uploadTemplateSample.mockResolvedValue({ ok: true, handle: '4::h' });
      jest.spyOn(service as any, 'pauseBetweenSubmits').mockResolvedValue(undefined);
    });

    const required = TEMPLATE_CATALOG.filter((t) => t.required);

    it('by default writes NO business name into the text; the suffix still keeps the template names apart', async () => {
      const res = await service.submitVendorTemplates('v-lorem', actor);
      expect(res.submitted).toHaveLength(required.length);
      const all = JSON.stringify(provider.createTemplate.mock.calls);
      expect(all).not.toContain('LOREM WATER');
      expect(all).not.toContain('Lorem Water');
      expect(all).not.toContain('{{brand}}');
      const reminder = provider.createTemplate.mock.calls.find((c) => c[2].name === 'balance_reminder_lorem')![2];
      expect(reminder.components.at(-1).text).toContain('Thank you for choosing us.');
      expect(audit.log.mock.calls[0][0].changes.after.businessNameInText).toBeNull();
    });

    it('includeBrand uses the name typed at submit time — it can differ from the Company Profile', async () => {
      await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'], includeBrand: true, brandName: 'Arsalan Traders' });
      const text = provider.createTemplate.mock.calls[0][2].components.at(-1).text;
      expect(text).toContain('Thank you for choosing Arsalan Traders.');
      expect(text).not.toContain('LOREM WATER');
      expect(audit.log.mock.calls[0][0].changes.after.businessNameInText).toBe('Arsalan Traders');
    });

    it('includeBrand without a typed name falls back to the Company Profile name', async () => {
      await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'], includeBrand: true });
      expect(provider.createTemplate.mock.calls[0][2].components.at(-1).text).toContain('choosing LOREM WATER.');
    });

    it('a typed name is ignored unless includeBrand is on (no accidental name in the text)', async () => {
      await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'], brandName: 'Arsalan Traders' });
      expect(provider.createTemplate.mock.calls[0][2].components.at(-1).text).toContain('choosing us.');
    });

    it('an unusable typed name (formatting characters) fails that template with a clear message and never reaches Meta', async () => {
      const res = await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'], includeBrand: true, brandName: 'Ars*lan' });
      expect(res.failed[0].message).toMatch(/formatting/);
      expect(provider.createTemplate).not.toHaveBeenCalled();
    });

    it('submits every REQUIRED template under THIS vendor’s suffix and brand, one create call each', async () => {
      const res = await service.submitVendorTemplates('v-lorem', actor, { includeBrand: true });
      expect(res.submitted).toHaveLength(required.length);
      expect(res.failed).toEqual([]);
      expect(provider.createTemplate).toHaveBeenCalledTimes(required.length);
      const [creds, waba, payload] = provider.createTemplate.mock.calls[0];
      expect(creds).toEqual({ accessToken: 'EAAB-stored-token', phoneNumberId: '2000000000002' });
      expect(waba).toBe('1000');
      expect(payload.name).toMatch(/_lorem$/);
      expect(payload.category).toBe('UTILITY');
      expect(JSON.stringify(provider.createTemplate.mock.calls)).toContain('LOREM WATER');
      expect(JSON.stringify(provider.createTemplate.mock.calls)).not.toMatch(/Blue Ice|Dasani/);
      expect(audit.log).toHaveBeenCalledTimes(required.length);
      expect(audit.log.mock.calls[0][0]).toMatchObject({ action: 'SUBMIT', entity: 'WhatsAppTemplate' });
      expect(JSON.stringify(audit.log.mock.calls)).not.toContain('EAAB');
    });

    it('records each created template as PENDING right away (before the next sync)', async () => {
      await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'] });
      expect(prisma.whatsAppTemplate.upsert).toHaveBeenCalledWith(expect.objectContaining({
        where: { accountId_name_language: { accountId: 'acc-1', name: 'balance_reminder_lorem', language: 'en' } },
        create: expect.objectContaining({ status: 'PENDING', category: 'UTILITY' }),
      }));
    });

    it('never submits what already exists on Meta (any status) — nothing is created, nothing is overwritten', async () => {
      existing = [{ name: 'balance_reminder_lorem', status: 'APPROVED' }, { name: 'order_approved_lorem', status: 'REJECTED' }, { name: 'ticket_replied_lorem', status: 'PENDING' }];
      const res = await service.submitVendorTemplates('v-lorem', actor);
      expect(res.skipped.map((s) => s.name)).toEqual(expect.arrayContaining(['balance_reminder', 'order_approved', 'ticket_replied']));
      const sent = provider.createTemplate.mock.calls.map((c) => c[2].name);
      expect(sent).not.toContain('balance_reminder_lorem');
      expect(sent).not.toContain('order_approved_lorem');
      expect(res.submitted).toHaveLength(required.length - 3);
    });

    it('Blue Ice (plain names, all approved) submits nothing at all', async () => {
      prisma.vendor.findUnique.mockResolvedValue(vendorRow({ whatsappTemplateSuffix: null, branding: { displayName: 'Blue Ice' } }));
      existing = TEMPLATE_CATALOG.map((t) => ({ name: t.name, status: 'APPROVED' }));
      const res = await service.submitVendorTemplates('v-lorem', actor);
      expect(res.submitted).toEqual([]);
      expect(provider.createTemplate).not.toHaveBeenCalled();
      expect(provider.uploadTemplateSample).not.toHaveBeenCalled();
    });

    it('optional/internal templates only with includeOptional, or when named explicitly', async () => {
      const all = await service.submitVendorTemplates('v-lorem', actor, { includeOptional: true });
      expect(all.submitted).toHaveLength(TEMPLATE_CATALOG.length);
      provider.createTemplate.mockClear();
      const one = await service.submitVendorTemplates('v-lorem', actor, { names: ['salary_slip'] });
      expect(one.submitted.map((s) => s.name)).toEqual(['salary_slip']);
      expect(provider.createTemplate).toHaveBeenCalledTimes(1);
    });

    it('rejects an unknown template name before touching Meta', async () => {
      await expect(service.submitVendorTemplates('v-lorem', actor, { names: ['nope'] })).rejects.toThrow(/Unknown template/);
      expect(provider.createTemplate).not.toHaveBeenCalled();
    });

    it('uploads one sample per header kind (not per template) and passes its handle to Meta', async () => {
      await service.submitVendorTemplates('v-lorem', actor, { includeOptional: true });
      expect(provider.uploadTemplateSample).toHaveBeenCalledTimes(2); // one PDF + one image
      const docCall = provider.createTemplate.mock.calls.find((c) => c[2].name === 'monthly_statement_lorem')!;
      expect(docCall[2].components[0]).toEqual({ type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['4::h'] } });
    });

    it('a template whose sample upload fails is reported failed; others still go', async () => {
      provider.uploadTemplateSample.mockResolvedValue({ ok: false, status: 400, code: 100, message: 'bad app', notConfigured: false });
      const res = await service.submitVendorTemplates('v-lorem', actor);
      expect(res.failed.length).toBeGreaterThan(0);
      expect(res.failed[0].message).toMatch(/Sample file upload failed \(code 100\)/);
      expect(res.submitted.length).toBeGreaterThan(0);
      expect(res.submitted.length + res.failed.length).toBe(required.length);
    });

    it('without META_APP_ID document templates fail clearly, text-only ones still submit', async () => {
      provider.templateSampleUploadConfigured.mockReturnValue(false);
      const res = await service.submitVendorTemplates('v-lorem', actor);
      expect(res.failed.every((f) => /META_APP_ID/.test(f.message))).toBe(true);
      expect(res.submitted.length).toBeGreaterThan(0);
      expect(provider.uploadTemplateSample).not.toHaveBeenCalled();
    });

    it('"already exists" from Meta is a skip, not an error', async () => {
      provider.createTemplate.mockResolvedValue({ ok: false, status: 400, code: 100, subcode: 2388024, message: 'already exists', alreadyExists: true, permissionDenied: false });
      const res = await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'] });
      expect(res.skipped).toEqual([{ name: 'balance_reminder', finalName: 'balance_reminder_lorem', reason: 'Already on WhatsApp' }]);
      expect(res.failed).toEqual([]);
    });

    it('a token that cannot manage templates stops the whole run after the first call', async () => {
      provider.createTemplate.mockResolvedValue({ ok: false, status: 403, code: 200, subcode: null, message: '(#200) permission', alreadyExists: false, permissionDenied: true });
      const res = await service.submitVendorTemplates('v-lorem', actor);
      expect(provider.createTemplate).toHaveBeenCalledTimes(1);
      expect(res.aborted).toMatch(/whatsapp_business_management/);
      expect(res.submitted).toEqual([]);
      expect(res.failed).toHaveLength(1);
      expect(res.skipped.length).toBe(required.length - 1); // reported, not silently dropped
    });

    it('one template failing does not stop the rest', async () => {
      provider.createTemplate.mockResolvedValueOnce({ ok: false, status: 400, code: 100, subcode: 1, message: 'Invalid parameter', alreadyExists: false, permissionDenied: false });
      const res = await service.submitVendorTemplates('v-lorem', actor);
      expect(res.failed).toHaveLength(1);
      expect(res.submitted).toHaveLength(required.length - 1);
      expect(res.aborted).toBeNull();
    });

    it('waits a randomised gap between Meta calls (not before the first)', async () => {
      const pause = jest.spyOn(service as any, 'pauseBetweenSubmits').mockResolvedValue(undefined);
      await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder', 'balance_clear', 'order_approved'] });
      expect(pause).toHaveBeenCalledTimes(2);
    });

    it('syncs BEFORE (to see what exists) and AFTER (to reconcile) — and not at all when nothing was attempted', async () => {
      await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'] });
      expect(provider.listTemplates).toHaveBeenCalledTimes(2);
      provider.listTemplates.mockClear();
      existing = [{ name: 'balance_reminder_lorem', status: 'APPROVED' }];
      await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'] });
      expect(provider.listTemplates).toHaveBeenCalledTimes(1);
    });

    it('a second run on the same number while one is in flight is refused (no double submit)', async () => {
      let release!: () => void;
      provider.createTemplate.mockImplementation(() => new Promise((r) => { release = () => r(created()); }));
      const first = service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'] });
      await new Promise((r) => setImmediate(r));
      await expect(service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'] })).rejects.toBeInstanceOf(ConflictException);
      release();
      await first;
      provider.createTemplate.mockResolvedValue(created());
      await expect(service.submitVendorTemplates('v-lorem', actor, { names: ['balance_clear'] })).resolves.toBeDefined(); // lock released
    });

    it('the lock is released even when the run blows up', async () => {
      provider.listTemplates.mockResolvedValueOnce({ ok: false, status: 500, code: 1, message: 'down' });
      await expect(service.submitVendorTemplates('v-lorem', actor)).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.submitVendorTemplates('v-lorem', actor, { names: ['balance_clear'] })).resolves.toBeDefined();
    });

    describe('guards', () => {
      it('no account / no WABA id / inactive number are refused with a reason', async () => {
        prisma.vendor.findUnique.mockResolvedValue(vendorRow({}, null));
        await expect(service.submitVendorTemplates('v-lorem', actor)).rejects.toThrow(/Connect a WhatsApp number/);
        prisma.vendor.findUnique.mockResolvedValue(vendorRow({}, acctRow({ wabaId: null })));
        await expect(service.submitVendorTemplates('v-lorem', actor)).rejects.toThrow(/WABA ID/);
        prisma.vendor.findUnique.mockResolvedValue(vendorRow({}, acctRow({ wabaId: '1000', status: 'TOKEN_INVALID' })));
        await expect(service.submitVendorTemplates('v-lorem', actor)).rejects.toThrow(/not active/);
        expect(provider.createTemplate).not.toHaveBeenCalled();
      });

      it('on a shared WABA a brand using names another brand already owns is refused (would collide)', async () => {
        prisma.vendor.findUnique.mockResolvedValue(vendorRow({ whatsappTemplateSuffix: null }));
        prisma.vendor.findMany.mockResolvedValue([{ whatsappTemplateSuffix: null, whatsappAccount: { templateSuffix: null } }]); // Blue Ice holds the plain names
        await expect(service.submitVendorTemplates('v-lorem', actor)).rejects.toThrow(/already uses the plain template names/);
        expect(provider.createTemplate).not.toHaveBeenCalled();
      });

      it('the plain-name owner on a shared WABA is NOT blocked (its names are unique by construction)', async () => {
        prisma.vendor.findUnique.mockResolvedValue(vendorRow({ whatsappTemplateSuffix: null }));
        prisma.vendor.findMany.mockResolvedValue([{ whatsappTemplateSuffix: 'lorem', whatsappAccount: { templateSuffix: null } }]);
        prisma.vendor.count.mockResolvedValue(1);
        const res = await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'] });
        expect(res.submitted[0].finalName).toBe('balance_reminder');
      });

      it('two brands on one WABA with different suffixes get different template names', async () => {
        await service.submitVendorTemplates('v-lorem', actor, { names: ['balance_reminder'], includeBrand: true });
        prisma.vendor.findUnique.mockResolvedValue(vendorRow({ id: 'v-dear', whatsappTemplateSuffix: 'dear', branding: { displayName: 'DEAR' } }));
        await service.submitVendorTemplates('v-dear', actor, { names: ['balance_reminder'], includeBrand: true });
        const names = provider.createTemplate.mock.calls.map((c) => c[2].name);
        expect(names).toEqual(['balance_reminder_lorem', 'balance_reminder_dear']);
        expect(provider.createTemplate.mock.calls[1][2].components.at(-1).text).toContain('DEAR');
        expect(provider.createTemplate.mock.calls[1][2].components.at(-1).text).not.toContain('LOREM');
      });
    });

    describe('catalogue view (what the page shows)', () => {
      const acctView = (over: Record<string, unknown> = {}) => ({
        id: 'acc-1', wabaId: '1000', status: 'READY', templateSuffix: null, templatesSyncedAt: new Date(),
        templates: [{ name: 'balance_reminder_lorem', status: 'APPROVED', rejectedReason: null }, { name: 'order_approved_lorem', status: 'REJECTED', rejectedReason: 'INVALID_FORMAT' }],
        ...over,
      });

      it('every item carries the raw text and the name-free text so the page can preview either choice', async () => {
        prisma.vendor.findUnique.mockResolvedValue({ name: 'Lorem', whatsappTemplateSuffix: 'lorem', branding: { displayName: 'LOREM WATER' }, whatsappAccount: acctView() });
        const item = (await service.getTemplates('v-lorem')).items.find((i) => i.name === 'balance_reminder')!;
        expect(item.rawBody).toContain('{{brand}}');
        expect(item.neutralBody).toContain('choosing us.');
        expect(item.neutralBody).not.toContain('{{brand}}');
        expect(item.body).toContain('choosing LOREM WATER.'); // unchanged for existing consumers
      });

      it('missing templates can be submitted; ones already on Meta say so', async () => {
        prisma.vendor.findUnique.mockResolvedValue({ name: 'Lorem', whatsappTemplateSuffix: 'lorem', branding: null, whatsappAccount: acctView() });
        const view = await service.getTemplates('v-lorem');
        expect(view.submitBlockedReason).toBeNull();
        expect(view.items.find((i) => i.name === 'balance_clear')).toMatchObject({ canSubmit: true, submitBlockedReason: null });
        expect(view.items.find((i) => i.name === 'balance_reminder')).toMatchObject({ canSubmit: false, submitBlockedReason: 'Already on WhatsApp (approved)' });
        expect(view.items.find((i) => i.name === 'order_approved')).toMatchObject({ canSubmit: false });
      });

      it('reports sharing as a COUNT only (never other brands’ names) and blocks a colliding brand', async () => {
        prisma.vendor.findUnique.mockResolvedValue({ name: 'Lorem', whatsappTemplateSuffix: null, branding: null, whatsappAccount: acctView() });
        prisma.vendor.count.mockResolvedValue(2);
        prisma.vendor.findMany.mockResolvedValue([{ whatsappTemplateSuffix: null, whatsappAccount: { templateSuffix: null } }]);
        const view = await service.getTemplates('v-lorem');
        expect(view).toMatchObject({ sharedSender: true, sharedWithCount: 2 });
        expect(view.submitBlockedReason).toMatch(/plain template names/);
        expect(view.items.every((i) => !i.canSubmit)).toBe(true);
      });

      it('document/image templates are not submittable when the server cannot upload samples; text ones are', async () => {
        provider.templateSampleUploadConfigured.mockReturnValue(false);
        prisma.vendor.findUnique.mockResolvedValue({ name: 'Lorem', whatsappTemplateSuffix: 'lorem', branding: null, whatsappAccount: acctView({ templates: [] }) });
        const view = await service.getTemplates('v-lorem');
        expect(view.sampleUploadAvailable).toBe(false);
        expect(view.items.find((i) => i.name === 'monthly_statement')).toMatchObject({ canSubmit: false });
        expect(view.items.find((i) => i.name === 'monthly_statement')!.submitBlockedReason).toMatch(/META_APP_ID/);
        expect(view.items.find((i) => i.name === 'balance_clear')).toMatchObject({ canSubmit: true });
      });

      it('no account: nothing is submittable and the reason says to connect first', async () => {
        prisma.vendor.findUnique.mockResolvedValue({ name: 'Lorem', whatsappTemplateSuffix: null, branding: null, whatsappAccount: null });
        const view = await service.getTemplates('v-lorem');
        expect(view.submitBlockedReason).toMatch(/Connect a WhatsApp number/);
        expect(view.items.every((i) => !i.canSubmit)).toBe(true);
      });
    });
  });

  describe('edit template text', () => {
    const live = (status = 'APPROVED') => ({
      ok: true,
      template: { id: 'meta-1', status, components: [{ type: 'BODY', text: 'Old {{1}} and {{2}} text' }, { type: 'FOOTER', text: 'Footer' }] },
    });
    let p: any;

    beforeEach(() => {
      p = provider as any;
      p.findTemplate = jest.fn().mockResolvedValue(live());
      p.editTemplate = jest.fn().mockResolvedValue({ ok: true });
      prisma.whatsAppTemplate.updateMany = jest.fn().mockResolvedValue({ count: 1 });
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', name: 'Lorem Water', whatsappTemplateSuffix: 'lorem', branding: null, whatsappAccount: acctRow({ wabaId: '1000' }) });
    });

    it('sends the new body with its samples, keeps the other components and marks it pending', async () => {
      await service.editVendorTemplate('v-lorem', actor, 'balance_reminder', 'Salam {{1}}, baqaya Rs. {{2}} hai.');
      expect(p.findTemplate).toHaveBeenCalledWith(expect.anything(), '1000', 'balance_reminder_lorem', 'en');
      expect(p.editTemplate).toHaveBeenCalledWith(expect.anything(), 'meta-1', [
        { type: 'FOOTER', text: 'Footer' },
        { type: 'BODY', text: 'Salam {{1}}, baqaya Rs. {{2}} hai.', example: { body_text: [['Ahmed', '1500.00']] } },
      ]);
      expect(prisma.whatsAppTemplate.updateMany.mock.calls[0][0].data.status).toBe('PENDING');
    });

    it.each([
      ['a variable is removed', 'Salam {{1}}, shukriya.'],
      ['a variable is added', 'Salam {{1}} {{2}} {{3}} ok'],
      ['a variable is repeated', 'Salam {{1}} {{1}} {{2}} ok'],
      ['it ends with a variable', 'Salam {{1}}, Rs. {{2}}'],
    ])('rejects the text when %s', async (_why, body) => {
      await expect(service.editVendorTemplate('v-lorem', actor, 'balance_reminder', body)).rejects.toThrow(BadRequestException);
      expect(p.editTemplate).not.toHaveBeenCalled();
    });

    it('does not edit a template that Meta is still reviewing', async () => {
      p.findTemplate.mockResolvedValue(live('PENDING'));
      await expect(service.editVendorTemplate('v-lorem', actor, 'balance_reminder', 'A {{1}} B {{2}} C')).rejects.toThrow(/cannot be edited/);
      expect(p.editTemplate).not.toHaveBeenCalled();
    });

    it("passes on Meta's refusal (for example the once-a-day limit)", async () => {
      p.editTemplate.mockResolvedValue({ ok: false, status: 400, code: 100, message: 'Template can only be edited once every 24 hours' });
      await expect(service.editVendorTemplate('v-lorem', actor, 'balance_reminder', 'A {{1}} B {{2}} C')).rejects.toThrow(/once every 24 hours/);
      expect(prisma.whatsAppTemplate.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('view', () => {
    it('never exposes the token; shows who shares the sender only to the platform admin', async () => {
      process.env['WHATSAPP_ENABLED'] = 'true';
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', whatsappAccount: acctRow() });
      prisma.vendor.findMany.mockResolvedValue([{ id: 'v-dear', name: 'Dear' }]);
      const vendorView = await service.getView('v-lorem');
      const adminView = await service.getView('v-lorem', { isSuperAdmin: true });
      expect(JSON.stringify(vendorView)).not.toMatch(/tokenCipher|tokenIv|tokenTag|EAAB/);
      expect(vendorView.account).toMatchObject({ hasToken: true, sharedCount: 1, sharedWith: [] });
      expect(vendorView.canEdit).toBe(false);
      expect(adminView.account?.sharedWith).toEqual([{ id: 'v-dear', name: 'Dear' }]);
      expect(adminView.canEdit).toBe(true);
      expect(vendorView.sending).toEqual({ allowed: true, via: 'ACCOUNT' });
    });

    it('reports "not sending" when the platform master switch is off', async () => {
      prisma.vendor.findUnique.mockResolvedValue({ id: 'v-lorem', whatsappAccount: acctRow() });
      expect((await service.getView('v-lorem')).sending).toEqual({ allowed: false, via: 'NONE' });
    });
  });
});
