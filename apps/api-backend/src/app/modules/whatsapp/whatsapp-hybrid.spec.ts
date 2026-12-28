import * as fs from 'fs';
import * as path from 'path';
import { BadRequestException, ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import { WhatsAppAccountService } from './whatsapp-account.service';
import { WhatsAppService } from './whatsapp.service';
import { MetaCloudApiProvider } from './providers/meta-cloud-api.provider';
import { openSecret, sealSecret } from '../../common/crypto/secret-box';
import { resetGateLogThrottle } from '../../common/tenant-gate/legacy-vendor-gate';

const ENV = [
  'WHATSAPP_GUARD_MODE', 'WHATSAPP_ALLOWED_VENDOR_IDS', 'WHATSAPP_TOKEN_KEY', 'META_WA_PHONE_NUMBER_ID', 'META_WA_ACCESS_TOKEN',
  'WHATSAPP_ENABLED', 'META_APP_ID', 'META_WA_APP_SECRET',
] as const;
const KEY = Buffer.alloc(32, 7).toString('base64');
const actor = { userId: 'u1', name: 'Admin', vendorId: 'A' } as never;
const WABA = '1000000000001';
const TOKEN = 'EAAB-exchanged-business-token-0001';
const CODE = 'AQD-one-time-oauth-code-9876';
const ES = { code: CODE, wabaId: '5550000000001', phoneNumberId: '6660000000001' };

/** An in-memory stand-in for the few Prisma calls the account service makes. */
function world() {
  const sealed = sealSecret('EAAB-stored-token-0001');
  const accounts: Record<string, any> = {
    'acc-1': {
      id: 'acc-1', label: 'Shared line', wabaId: WABA, phoneNumberId: '2000000000002', displayNumber: '+92 300 1111111', verifiedName: 'Shared',
      tokenCipher: sealed.cipher, tokenIv: sealed.iv, tokenTag: sealed.tag, keyVersion: sealed.keyVersion, status: 'READY', qualityRating: 'GREEN',
      lastHealthCheckAt: null, lastHealthError: null, templateSuffix: null, connectionMethod: 'MANUAL', templatesSyncedAt: null, templates: [],
      createdAt: new Date(), updatedAt: new Date(),
    },
  };
  const mk = (id: string, name: string, over: Record<string, unknown> = {}) => ({
    id, name, goLiveAt: new Date(), whatsappTemplateSuffix: null, whatsappAccountId: null, branding: { displayName: name.toUpperCase() }, isActive: true, ...over,
  });
  const vendors: Record<string, any> = {
    A: mk('A', 'Blue Co', { whatsappAccountId: 'acc-1' }),
    B: mk('B', 'Lorem Water', { whatsappAccountId: 'acc-1', whatsappTemplateSuffix: 'lorem' }),
    C: mk('C', 'Cee Water'),
  };
  const on = (accId: string) => Object.values(vendors).filter((v) => v.whatsappAccountId === accId);
  const withAcct = (v: any) => (v ? { ...v, whatsappAccount: v.whatsappAccountId ? accounts[v.whatsappAccountId] : null } : null);
  const prisma: any = {
    vendor: {
      findUnique: jest.fn(async ({ where }: any) => withAcct(vendors[where.id])),
      findMany: jest.fn(async ({ where }: any) => {
        if (where?.whatsappAccountId && typeof where.whatsappAccountId === 'string') {
          return on(where.whatsappAccountId).filter((v) => v.id !== where.id?.not);
        }
        if (where?.whatsappAccount?.wabaId) {
          return Object.values(vendors)
            .filter((v) => v.id !== where.id?.not && v.whatsappAccountId && accounts[v.whatsappAccountId]?.wabaId === where.whatsappAccount.wabaId)
            .map((v) => ({ whatsappTemplateSuffix: v.whatsappTemplateSuffix, whatsappAccount: { templateSuffix: accounts[v.whatsappAccountId].templateSuffix } }));
        }
        return [];
      }),
      count: jest.fn(async ({ where }: any) => on(where.whatsappAccountId).filter((v) => v.id !== where.id?.not).length),
      update: jest.fn(async ({ where, data }: any) => Object.assign(vendors[where.id], data)),
    },
    whatsAppAccount: {
      findUnique: jest.fn(async ({ where }: any) => (accounts[where.id] ? { ...accounts[where.id], vendors: on(where.id) } : null)),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn(async () => Object.values(accounts).map((a) => ({ ...a, vendors: on(a.id) }))),
      count: jest.fn(async () => Object.keys(accounts).length),
      create: jest.fn(async ({ data }: any) => (accounts['acc-new'] = { id: 'acc-new', createdAt: new Date(), updatedAt: new Date(), templates: [], templateSuffix: null, templatesSyncedAt: null, ...data })),
      update: jest.fn(async ({ where, data }: any) => Object.assign(accounts[where.id], data)),
      delete: jest.fn(),
    },
  };
  return { prisma, vendors, accounts };
}

describe('WhatsApp hybrid multi-tenant', () => {
  const saved: Record<string, string | undefined> = {};
  let w: ReturnType<typeof world>;
  let provider: Record<string, jest.Mock>;
  let audit: { log: jest.Mock };
  let accounts: WhatsAppAccountService;
  let cache: { get: jest.Mock; set: jest.Mock };
  let sender: WhatsAppService;
  let logged: string[];

  beforeEach(() => {
    ENV.forEach((k) => {
      saved[k] = process.env[k];
      delete process.env[k];
    });
    process.env['WHATSAPP_TOKEN_KEY'] = KEY;
    resetGateLogThrottle();
    logged = [];
    for (const m of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, m).mockImplementation(((...a: unknown[]) => void logged.push(a.map(String).join(' '))) as never);
    }
    w = world();
    provider = {
      isReady: jest.fn().mockReturnValue(true),
      sendTemplate: jest.fn().mockResolvedValue(true),
      sendTemplateDetailed: jest.fn().mockResolvedValue({ ok: true, messageId: 'wamid.1' }),
      fetchPhoneNumberInfo: jest.fn().mockResolvedValue({ ok: true, displayNumber: '+92 321 0000000', verifiedName: 'New Co', qualityRating: 'GREEN' }),
      listTemplates: jest.fn().mockResolvedValue({ ok: true, templates: [] }),
      templateSampleUploadConfigured: jest.fn().mockReturnValue(true),
      embeddedSignupConfigured: jest.fn().mockReturnValue(true),
      exchangeCode: jest.fn().mockResolvedValue({ ok: true, accessToken: TOKEN }),
      subscribeApp: jest.fn().mockResolvedValue({ ok: true }),
    };
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    accounts = new WhatsAppAccountService(w.prisma, provider as never, audit as never, {} as never);
    const store = new Map<string, unknown>();
    cache = { get: jest.fn(async (k: string) => store.get(k)), set: jest.fn(async (k: string, v: unknown) => void store.set(k, v)) };
    sender = new WhatsAppService(provider as never, cache as never, accounts);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    ENV.forEach((k) => {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    });
  });

  describe('two vendors on ONE account (SHARED isolation)', () => {
    it('send under different final template names from the same number', async () => {
      const a = await sender.sendTemplateDetailed('A', '923001234567', 'delivery_receipt', ['x']);
      const b = await sender.sendTemplateDetailed('B', '923007654321', 'delivery_receipt', ['y']);
      expect(provider['sendTemplateDetailed'].mock.calls[0][1]).toBe('delivery_receipt');
      expect(provider['sendTemplateDetailed'].mock.calls[1][1]).toBe('delivery_receipt_lorem');
      // same sender (number), reported on both results
      expect(provider['sendTemplateDetailed'].mock.calls[0][5]).toMatchObject({ phoneNumberId: '2000000000002' });
      expect(provider['sendTemplateDetailed'].mock.calls[1][5]).toMatchObject({ phoneNumberId: '2000000000002' });
      expect(a).toMatchObject({ ok: true, accountId: 'acc-1', phoneNumberId: '2000000000002' });
      expect(b).toMatchObject({ ok: true, accountId: 'acc-1', phoneNumberId: '2000000000002' });
    });

    it('each vendor sees its own template names and its own brand wording — never the other’s', async () => {
      const a = await accounts.getTemplates('A');
      const b = await accounts.getTemplates('B');
      const ra = a.items.find((i) => i.name === 'delivery_receipt')!;
      const rb = b.items.find((i) => i.name === 'delivery_receipt')!;
      expect(ra.finalName).toBe('delivery_receipt');
      expect(rb.finalName).toBe('delivery_receipt_lorem');
      expect(ra.body).toContain('BLUE CO');
      expect(rb.body).toContain('LOREM WATER');
      expect(ra.body).not.toContain('LOREM WATER');
      expect(rb.body).not.toContain('BLUE CO');
      expect(a.templateSuffix).toBeNull();
      expect(b.templateSuffix).toBe('lorem');
    });
  });

  describe('suffix collisions (per WABA)', () => {
    it('updateSettings: a second vendor cannot take the plain names or an existing suffix; a fresh one works', async () => {
      await expect(accounts.updateSettings('B', { templateSuffix: null }, actor)).rejects.toBeInstanceOf(ConflictException); // A already plain
      w.vendors['B'].whatsappTemplateSuffix = null;
      w.vendors['A'].whatsappTemplateSuffix = 'bluec';
      await expect(accounts.updateSettings('B', { templateSuffix: 'bluec' }, actor)).rejects.toBeInstanceOf(ConflictException);
      const view = await accounts.updateSettings('B', { templateSuffix: 'lorem' }, actor);
      expect(w.vendors['B'].whatsappTemplateSuffix).toBe('lorem');
      expect(view.account?.templateSuffix).toBe('lorem');
    });

    it('linkVendor / assignVendor reject a colliding link (409) and accept it with a free suffix', async () => {
      await expect(accounts.linkVendor('C', 'acc-1', actor)).rejects.toThrow(/plain template names/); // A is plain, C has none
      expect(w.vendors['C'].whatsappAccountId).toBeNull();
      await expect(accounts.linkVendor('C', 'acc-1', actor, 'lorem')).rejects.toBeInstanceOf(ConflictException); // B has it
      await accounts.linkVendor('C', 'acc-1', actor, 'cee');
      expect(w.vendors['C']).toMatchObject({ whatsappAccountId: 'acc-1', whatsappTemplateSuffix: 'cee' });

      w.vendors['C'].whatsappAccountId = null;
      w.vendors['C'].whatsappTemplateSuffix = null;
      await expect(accounts.assignVendor('acc-1', 'C', {}, actor)).rejects.toBeInstanceOf(ConflictException);
      await accounts.assignVendor('acc-1', 'C', { templateSuffix: 'cee' }, actor);
      expect(w.vendors['C']).toMatchObject({ whatsappAccountId: 'acc-1', whatsappTemplateSuffix: 'cee' });
    });

    it('a vendor on a DIFFERENT WABA is unaffected', async () => {
      w.accounts['acc-2'] = { ...w.accounts['acc-1'], id: 'acc-2', wabaId: '2000000000009', phoneNumberId: '77777' };
      await accounts.linkVendor('C', 'acc-2', actor); // plain names are free on that WABA
      expect(w.vendors['C'].whatsappAccountId).toBe('acc-2');
    });
  });

  describe('derived mode', () => {
    it('SHARED when more than one vendor uses the sender, DEDICATED otherwise — never persisted', async () => {
      expect((await accounts.getView('A')).account?.mode).toBe('SHARED');
      const list = await accounts.listAccountsDetailed({});
      expect(list.data[0]).toMatchObject({ mode: 'SHARED', connectionMethod: 'MANUAL', vendorsCount: 2 });
      w.vendors['B'].whatsappAccountId = null;
      expect((await accounts.getView('A')).account?.mode).toBe('DEDICATED');
      expect((await accounts.listAccountsDetailed({})).data[0]['mode']).toBe('DEDICATED');
      expect(JSON.stringify(w.prisma.whatsAppAccount.update.mock.calls)).not.toMatch(/mode/);
    });
  });

  describe('Blue Ice (legacy env path) is unchanged', () => {
    it('no account + allow-listed => platform route, plain template name, no account, env phone-number id reported', async () => {
      process.env['WHATSAPP_GUARD_MODE'] = 'enforce';
      process.env['WHATSAPP_ALLOWED_VENDOR_IDS'] = 'C';
      process.env['META_WA_PHONE_NUMBER_ID'] = '9990001112223';
      const r = await sender.sendTemplateDetailed('C', '923001234567', 'delivery_receipt', ['x']);
      expect(provider['sendTemplateDetailed']).toHaveBeenCalledWith('923001234567', 'delivery_receipt', ['x'], undefined, undefined, undefined);
      expect(r).toMatchObject({ ok: true, accountId: null, phoneNumberId: '9990001112223' });
      // a vendor that is neither allow-listed nor connected is still blocked
      w.vendors['D'] = { ...w.vendors['C'], id: 'D' };
      expect(await sender.sendTemplateDetailed('D', '923001234567', 'delivery_receipt', ['x'])).toMatchObject({ ok: false });
    });
  });

  describe('Embedded Signup', () => {
    const allText = (res: unknown) => JSON.stringify([res, audit.log.mock.calls, w.prisma.whatsAppAccount.create.mock.calls.map((c: any) => ({ ...c[0].data, tokenCipher: 'x', tokenIv: 'x', tokenTag: 'x' })), logged]);

    it('success: exchanges the code, verifies, seals the token, saves EMBEDDED_SIGNUP, subscribes the app — no secret leaks', async () => {
      const res = await accounts.connectViaEmbeddedSignup('C', ES, actor);
      expect(provider['exchangeCode']).toHaveBeenCalledWith(CODE);
      expect(provider['fetchPhoneNumberInfo']).toHaveBeenCalledWith({ accessToken: TOKEN, phoneNumberId: ES.phoneNumberId });
      const data = w.prisma.whatsAppAccount.create.mock.calls[0][0].data;
      expect(data).toMatchObject({ connectionMethod: 'EMBEDDED_SIGNUP', wabaId: ES.wabaId, phoneNumberId: ES.phoneNumberId, status: 'READY' });
      expect(JSON.stringify(data)).not.toContain(TOKEN);
      expect(openSecret({ cipher: data.tokenCipher, iv: data.tokenIv, tag: data.tokenTag, keyVersion: data.keyVersion })).toBe(TOKEN);
      expect(provider['subscribeApp']).toHaveBeenCalledWith(ES.wabaId, TOKEN);
      expect(res).toMatchObject({ webhooksSubscribed: true, account: { connectionMethod: 'EMBEDDED_SIGNUP', hasToken: true } });
      expect(w.vendors['C'].whatsappAccountId).toBe('acc-new');
      const everything = allText(res);
      expect(everything).not.toContain(TOKEN);
      expect(everything).not.toContain(CODE);
      expect(provider['listTemplates']).not.toHaveBeenCalled();
    });

    it('a bad / expired code is a 400, stores nothing and never subscribes (and the error does not echo the code)', async () => {
      provider['exchangeCode'].mockResolvedValue({ ok: false, status: 400, code: 100, message: 'This authorization code has expired' });
      await expect(accounts.connectViaEmbeddedSignup('C', ES, actor)).rejects.toBeInstanceOf(BadRequestException);
      await expect(accounts.connectViaEmbeddedSignup('C', ES, actor)).rejects.toThrow(/start the sign-in again/);
      expect(w.prisma.whatsAppAccount.create).not.toHaveBeenCalled();
      expect(provider['subscribeApp']).not.toHaveBeenCalled();
      expect(allText(null)).not.toContain(CODE);
    });

    it('a Phone Number ID already connected elsewhere is a 409 — nothing stored, app not subscribed', async () => {
      w.prisma.whatsAppAccount.findFirst.mockResolvedValue({ id: 'other' });
      await expect(accounts.connectViaEmbeddedSignup('C', ES, actor)).rejects.toBeInstanceOf(ConflictException);
      expect(w.prisma.whatsAppAccount.create).not.toHaveBeenCalled();
      expect(provider['subscribeApp']).not.toHaveBeenCalled();
    });

    it('a failed webhook subscription is a warning, not a rollback', async () => {
      provider['subscribeApp'].mockResolvedValue({ ok: false, status: 400, code: 100, message: 'nope' });
      const res = await accounts.connectViaEmbeddedSignup('C', ES, actor);
      expect(w.prisma.whatsAppAccount.create).toHaveBeenCalledTimes(1);
      expect(res.webhooksSubscribed).toBe(false);
      expect(res.warning).toMatch(/webhooks/i);
      expect(res.account?.status).toBe('READY');
      expect(allText(res)).not.toContain(TOKEN);
    });

    it('refuses when the server cannot seal tokens or Embedded Signup is not configured', async () => {
      provider['embeddedSignupConfigured'].mockReturnValue(false);
      await expect(accounts.connectViaEmbeddedSignup('C', ES, actor)).rejects.toBeInstanceOf(ServiceUnavailableException);
      provider['embeddedSignupConfigured'].mockReturnValue(true);
      delete process.env['WHATSAPP_TOKEN_KEY'];
      await expect(accounts.connectViaEmbeddedSignup('C', ES, actor)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(provider['exchangeCode']).not.toHaveBeenCalled();
    });
  });

  describe('MetaCloudApiProvider — Embedded Signup calls', () => {
    let fetchMock: jest.Mock;
    beforeEach(() => {
      process.env['META_APP_ID'] = '123456789';
      process.env['META_WA_APP_SECRET'] = 'app-secret-xyz';
      fetchMock = jest.fn();
      (global as any).fetch = fetchMock;
    });
    const res = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as Response;

    it('exchangeCode GETs /oauth/access_token with the app id, secret and code, and returns the token', async () => {
      fetchMock.mockResolvedValue(res(200, { access_token: TOKEN }));
      const p = new MetaCloudApiProvider();
      expect(p.embeddedSignupConfigured()).toBe(true);
      expect(await p.exchangeCode(CODE)).toEqual({ ok: true, accessToken: TOKEN });
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toContain('/oauth/access_token?');
      expect(String(url)).toContain('client_id=123456789');
      expect(String(url)).toContain(`code=${CODE}`);
      expect(init?.method).toBeUndefined(); // GET
      expect(logged.join('\n')).not.toMatch(new RegExp(`${TOKEN}|${CODE}|app-secret-xyz`));
    });

    it('exchangeCode failure scrubs the code from the message and logs no secret', async () => {
      fetchMock.mockResolvedValue(res(400, { error: { code: 100, message: `Invalid code ${CODE}` } }));
      const r = await new MetaCloudApiProvider().exchangeCode(CODE);
      expect(r).toMatchObject({ ok: false, status: 400, code: 100 });
      expect(JSON.stringify(r)).not.toContain(CODE);
      expect(logged.join('\n')).not.toMatch(new RegExp(`${CODE}|app-secret-xyz`));
    });

    it('is not configured without META_APP_ID / secret', async () => {
      delete process.env['META_APP_ID'];
      const p = new MetaCloudApiProvider();
      expect(p.embeddedSignupConfigured()).toBe(false);
      expect(await p.exchangeCode(CODE)).toMatchObject({ ok: false });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('subscribeApp POSTs /{waba_id}/subscribed_apps with the bearer token', async () => {
      fetchMock.mockResolvedValue(res(200, { success: true }));
      expect(await new MetaCloudApiProvider().subscribeApp('555', TOKEN)).toEqual({ ok: true });
      const [url, init] = fetchMock.mock.calls[0];
      expect(String(url)).toMatch(/\/555\/subscribed_apps$/);
      expect(init.method).toBe('POST');
      expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      fetchMock.mockResolvedValue(res(400, { error: { code: 100, message: 'bad' } }));
      expect(await new MetaCloudApiProvider().subscribeApp('555', TOKEN)).toMatchObject({ ok: false, code: 100 });
    });
  });

  describe('no phone-number registration anywhere', () => {
    it('the provider (and every non-test source in the whatsapp + notifications modules) never calls the register endpoint', () => {
      const needle = '/' + 'register'; // built so this spec is not itself a hit
      const modules = path.join(__dirname, '..');
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else if (/\.ts$/.test(e.name) && !/\.spec\.ts$/.test(e.name)) files.push(p);
        }
      };
      walk(path.join(modules, 'whatsapp'));
      walk(path.join(modules, 'notifications'));
      expect(files.some((f) => f.endsWith('meta-cloud-api.provider.ts'))).toBe(true);
      const hits = files.filter((f) => fs.readFileSync(f, 'utf8').includes(needle));
      expect(hits).toEqual([]);
    });
  });
});
