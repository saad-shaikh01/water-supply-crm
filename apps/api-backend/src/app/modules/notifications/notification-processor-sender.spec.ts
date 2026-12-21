import { JOB_NAMES } from '@water-supply-crm/queue';
import { NotificationProcessor } from './notification.processor';
import { LEGACY_DOC_BRANDING } from '../../common/pdf/legacy-dasani-branding';

describe('NotificationProcessor — which sender carried the message (NotificationLog.accountId / phoneNumberId)', () => {
  let whatsapp: { sendTemplateDetailed: jest.Mock; sendTemplate: jest.Mock; sendMessage: jest.Mock; canSendFor: jest.Mock; senderFor: jest.Mock };
  let prisma: any;
  let processor: NotificationProcessor;
  const job = (name: string, data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ name, data, timestamp: Date.now(), attemptsMade: 0, ...extra }) as any;
  const lastLog = () => prisma.notificationLog.create.mock.calls.at(-1)[0].data;

  beforeEach(() => {
    whatsapp = {
      sendTemplateDetailed: jest.fn(),
      sendTemplate: jest.fn().mockResolvedValue(true),
      sendMessage: jest.fn().mockResolvedValue(true),
      canSendFor: jest.fn().mockResolvedValue(true),
      senderFor: jest.fn().mockResolvedValue({ accountId: 'acc-9', phoneNumberId: 'PN-9' }),
    };
    prisma = { notificationLog: { create: jest.fn().mockResolvedValue({}) }, dailySheetItem: { update: jest.fn().mockResolvedValue({}) } };
    const settings = { isEnabled: jest.fn().mockResolvedValue(true) };
    const pdf = { generate: jest.fn().mockResolvedValue(Buffer.from('%PDF-')) };
    const branding = { resolveForDocs: jest.fn().mockResolvedValue(LEGACY_DOC_BRANDING) };
    processor = new NotificationProcessor(whatsapp as never, pdf as never, {} as never, prisma, {} as never, branding as never, settings as never);
  });

  const tpl = { phoneNumber: '923001234567', templateName: 'payment_received', bodyParams: ['Ali', '100', '0'], vendorId: 'v1' };

  it('template send: account + phone-number id from the send result are persisted', async () => {
    whatsapp.sendTemplateDetailed.mockResolvedValue({ ok: true, messageId: 'wamid.1', accountId: 'acc-1', phoneNumberId: 'PN-1' });
    await processor.process(job(JOB_NAMES.SEND_WHATSAPP_TEMPLATE, tpl));
    expect(lastLog()).toMatchObject({ status: 'SENT', waMessageId: 'wamid.1', accountId: 'acc-1', phoneNumberId: 'PN-1' });
  });

  it('platform (env) route: phone-number id recorded, accountId null', async () => {
    whatsapp.sendTemplateDetailed.mockResolvedValue({ ok: true, accountId: null, phoneNumberId: 'ENV-PN' });
    await processor.process(job(JOB_NAMES.SEND_WHATSAPP_TEMPLATE, tpl));
    expect(lastLog()).toMatchObject({ accountId: null, phoneNumberId: 'ENV-PN' });
  });

  it('a failed send still records the sender it went out from', async () => {
    whatsapp.sendTemplateDetailed.mockResolvedValue({ ok: false, retryable: false, stage: 'message', code: 131026, reason: 'undeliverable', accountId: 'acc-1', phoneNumberId: 'PN-1' });
    await processor.process(job(JOB_NAMES.SEND_WHATSAPP_TEMPLATE, tpl));
    expect(lastLog()).toMatchObject({ status: 'FAILED', accountId: 'acc-1', phoneNumberId: 'PN-1' });
  });

  it('PDF receipt send persists the sender too', async () => {
    whatsapp.sendTemplateDetailed.mockResolvedValue({ ok: true, accountId: 'acc-2', phoneNumberId: 'PN-2' });
    await processor.process(
      job(JOB_NAMES.SEND_WHATSAPP_PDF, { phoneNumber: '923001234567', vendorId: 'v1', receiptData: { customerName: 'A', customerCode: 'L1', deliveryDate: '2026-08-01', vendorName: 'V' } }),
    );
    expect(lastLog()).toMatchObject({ status: 'SENT', accountId: 'acc-2', phoneNumberId: 'PN-2' });
  });

  it('boolean send paths (text, delivery-failure notice) look the sender up', async () => {
    await processor.process(job(JOB_NAMES.SEND_WHATSAPP, { phoneNumber: '923001234567', message: 'hi', vendorId: 'v1' }));
    expect(whatsapp.senderFor).toHaveBeenCalledWith('v1');
    expect(lastLog()).toMatchObject({ status: 'SENT', accountId: 'acc-9', phoneNumberId: 'PN-9' });
    await processor.process(
      job(JOB_NAMES.SEND_WHATSAPP_DELIVERY_FAILURE, { phoneNumber: '923001234567', vendorId: 'v1', data: { customerName: 'A', customerCode: 'L1', reasonText: 'x' } }),
    );
    expect(lastLog()).toMatchObject({ status: 'SENT', accountId: 'acc-9', phoneNumberId: 'PN-9' });
  });

  it('a sender lookup that throws never affects the send or its log row', async () => {
    whatsapp.senderFor.mockRejectedValue(new Error('db'));
    await processor.process(job(JOB_NAMES.SEND_WHATSAPP, { phoneNumber: '923001234567', message: 'hi', vendorId: 'v1' }));
    expect(lastLog()).toMatchObject({ status: 'SENT', accountId: null, phoneNumberId: null });
  });

  it('a blocked vendor logs no sender', async () => {
    whatsapp.canSendFor.mockResolvedValue(false);
    await processor.process(job(JOB_NAMES.SEND_WHATSAPP_TEMPLATE, tpl));
    expect(lastLog()).toMatchObject({ status: 'FAILED', accountId: null, phoneNumberId: null });
  });
});
