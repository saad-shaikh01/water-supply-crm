import { MetaCloudApiProvider } from './meta-cloud-api.provider';

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

describe('MetaCloudApiProvider', () => {
  const OLD_ENV = process.env;
  let provider: MetaCloudApiProvider;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    process.env = {
      ...OLD_ENV,
      WHATSAPP_ENABLED: 'true',
      META_WA_ACCESS_TOKEN: 'test-token',
      META_WA_PHONE_NUMBER_ID: '123456',
    };
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
    provider = new MetaCloudApiProvider();
  });

  afterEach(() => {
    process.env = OLD_ENV;
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('reports not ready when credentials are missing', () => {
    process.env['META_WA_ACCESS_TOKEN'] = '';
    const p = new MetaCloudApiProvider();
    expect(p.isReady()).toBe(false);
  });

  it('reports ready when enabled and configured', () => {
    expect(provider.isReady()).toBe(true);
  });

  it('sends a text message with the correct Graph API request shape', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'wamid.1' }] }));

    const result = await provider.sendMessage('03001234567', 'Hello');

    expect(result).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v21.0/123456/messages');
    expect(init.headers['Authorization']).toBe('Bearer test-token');
    const body = JSON.parse(init.body);
    expect(body).toEqual({
      messaging_product: 'whatsapp',
      to: '923001234567',
      type: 'text',
      text: { body: 'Hello' },
    });
  });

  describe('per-vendor credentials', () => {
    const VENDOR = { accessToken: 'vendor-token', phoneNumberId: '999000' };

    it('a call with vendor credentials uses THEIR token and phone-number id — never the platform ones', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'wamid.v' }] }));
      expect(await provider.sendTemplate('923001234567', 'balance_reminder', ['A', '1'], undefined, undefined, VENDOR)).toBe(true);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('https://graph.facebook.com/v21.0/999000/messages');
      expect(init.headers['Authorization']).toBe('Bearer vendor-token');
      expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('test-token');
    });

    it('uploads media with the vendor credentials too (document templates)', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: 'm1' })).mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'w' }] }));
      await provider.sendTemplate('923001234567', 'delivery_receipt', ['A'], { buffer: Buffer.from('x'), filename: 'r.pdf' }, undefined, VENDOR);
      for (const [url, init] of fetchMock.mock.calls) {
        expect(url).toContain('/999000/');
        expect(init.headers['Authorization']).toBe('Bearer vendor-token');
      }
    });

    it('readiness is judged per credentials, but the platform master switch still applies to everyone', () => {
      expect(provider.isReady(VENDOR)).toBe(true);
      expect(provider.isReady({ accessToken: '', phoneNumberId: '1' })).toBe(false);
      process.env['WHATSAPP_ENABLED'] = 'false';
      expect(new MetaCloudApiProvider().isReady(VENDOR)).toBe(false);
    });

    it('fetchPhoneNumberInfo returns the sender record, or the Graph error (code 190 = dead token)', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { display_phone_number: '+92 300 1111111', verified_name: 'Lorem', quality_rating: 'GREEN' }));
      expect(await provider.fetchPhoneNumberInfo(VENDOR)).toEqual({ ok: true, displayNumber: '+92 300 1111111', verifiedName: 'Lorem', qualityRating: 'GREEN' });
      expect(fetchMock.mock.calls[0][0]).toContain('/999000?fields=display_phone_number,verified_name,quality_rating');

      fetchMock.mockResolvedValueOnce(jsonResponse(401, { error: { code: 190, message: 'Error validating access token' } }));
      expect(await provider.fetchPhoneNumberInfo(VENDOR)).toEqual({ ok: false, status: 401, code: 190, message: 'Error validating access token' });

      fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));
      expect(await provider.fetchPhoneNumberInfo(VENDOR)).toMatchObject({ ok: false, status: 0, message: 'ECONNRESET' });
    });

    it('listTemplates pages through Meta and maps review status / rejection reason', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(200, {
          data: [{ name: 'balance_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED', rejected_reason: 'NONE' }],
          paging: { next: 'https://graph.facebook.com/v21.0/1000/message_templates?after=abc' },
        }))
        .mockResolvedValueOnce(jsonResponse(200, { data: [{ name: 'order_approved', language: 'en', category: 'UTILITY', status: 'REJECTED', rejected_reason: 'INVALID_FORMAT' }] }));
      const res = await provider.listTemplates(VENDOR, '1000');
      expect(res).toEqual({
        ok: true,
        templates: [
          { name: 'balance_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED', rejectedReason: null },
          { name: 'order_approved', language: 'en', category: 'UTILITY', status: 'REJECTED', rejectedReason: 'INVALID_FORMAT' },
        ],
      });
      expect(fetchMock.mock.calls[0][0]).toContain('/1000/message_templates?fields=name,language,category,status,rejected_reason');
      expect(fetchMock.mock.calls[0][1].headers['Authorization']).toBe('Bearer vendor-token');
    });

    it('listTemplates surfaces a Graph error instead of pretending there are no templates', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: { code: 100, message: 'Unsupported get request' } }));
      expect(await provider.listTemplates(VENDOR, '1000')).toEqual({ ok: false, status: 400, code: 100, message: 'Unsupported get request' });
    });

    describe('template submission', () => {
      const PAYLOAD = { name: 'balance_reminder_lorem', language: 'en', category: 'UTILITY', components: [] };

      it('createTemplate posts the payload to the WABA with the vendor token and returns Meta id + status', async () => {
        fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: '555', status: 'PENDING', category: 'UTILITY' }));
        const res = await provider.createTemplate(VENDOR, '1000', PAYLOAD);
        expect(res).toEqual({ ok: true, id: '555', status: 'PENDING', category: 'UTILITY' });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://graph.facebook.com/v21.0/1000/message_templates');
        expect(init.method).toBe('POST');
        expect(init.headers['Authorization']).toBe('Bearer vendor-token');
        expect(JSON.parse(init.body)).toEqual(PAYLOAD);
        expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('test-token'); // never the platform token
      });

      it('createTemplate flags "already exists" so the caller syncs instead of failing', async () => {
        fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: { code: 100, error_subcode: 2388024, message: 'Invalid parameter', error_user_msg: 'Content in this language already exists' } }));
        expect(await provider.createTemplate(VENDOR, '1000', PAYLOAD)).toMatchObject({ ok: false, alreadyExists: true, permissionDenied: false, subcode: 2388024 });
      });

      it('createTemplate flags a missing management permission (codes 10 / 200)', async () => {
        fetchMock.mockResolvedValueOnce(jsonResponse(403, { error: { code: 200, message: '(#200) Requires whatsapp_business_management permission' } }));
        const res = await provider.createTemplate(VENDOR, '1000', PAYLOAD);
        expect(res).toMatchObject({ ok: false, permissionDenied: true, alreadyExists: false, code: 200 });
      });

      it('createTemplate reports a network failure without throwing and never leaks the token', async () => {
        fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));
        const res = await provider.createTemplate(VENDOR, '1000', PAYLOAD);
        expect(res).toMatchObject({ ok: false, status: 0, message: 'ECONNRESET' });
        expect(JSON.stringify(res)).not.toContain('vendor-token');
      });

      it('createTemplate is never retried (a retry could create a duplicate)', async () => {
        fetchMock.mockResolvedValue(jsonResponse(500, { error: { code: 2, message: 'Service unavailable' } }));
        await provider.createTemplate(VENDOR, '1000', PAYLOAD);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      it('uploadTemplateSample is unavailable without META_APP_ID', async () => {
        delete process.env['META_APP_ID'];
        const p = new MetaCloudApiProvider();
        expect(p.templateSampleUploadConfigured()).toBe(false);
        expect(await p.uploadTemplateSample(VENDOR, { buffer: Buffer.from('x'), mimeType: 'application/pdf', filename: 's.pdf' })).toMatchObject({ ok: false, notConfigured: true });
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('uploadTemplateSample opens a session on the app then uploads the bytes and returns the handle', async () => {
        process.env['META_APP_ID'] = 'app-1';
        fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: 'upload:abc' })).mockResolvedValueOnce(jsonResponse(200, { h: '4::handle' }));
        const res = await provider.uploadTemplateSample(VENDOR, { buffer: Buffer.from('%PDF'), mimeType: 'application/pdf', filename: 'sample.pdf' });
        expect(res).toEqual({ ok: true, handle: '4::handle' });
        const [openUrl, openInit] = fetchMock.mock.calls[0];
        expect(openUrl).toContain('/app-1/uploads?');
        expect(openUrl).toContain('file_length=4');
        expect(openUrl).toContain('file_type=application%2Fpdf');
        expect(openInit.headers['Authorization']).toBe('Bearer vendor-token');
        const [sendUrl, sendInit] = fetchMock.mock.calls[1];
        expect(sendUrl).toBe('https://graph.facebook.com/v21.0/upload:abc');
        expect(sendInit.headers['Authorization']).toBe('OAuth vendor-token');
        expect(sendInit.headers['file_offset']).toBe('0');
      });

      it('uploadTemplateSample surfaces a Graph error from either step', async () => {
        process.env['META_APP_ID'] = 'app-1';
        fetchMock.mockResolvedValueOnce(jsonResponse(400, { error: { code: 100, message: 'Unsupported post request' } }));
        expect(await provider.uploadTemplateSample(VENDOR, { buffer: Buffer.from('x'), mimeType: 'application/pdf', filename: 's.pdf' })).toMatchObject({ ok: false, code: 100, notConfigured: false });
      });
    });
  });

  it('uploads media then sends a document message referencing the returned media id', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { id: 'media-123' }))
      .mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'wamid.2' }] }));

    const result = await provider.sendDocument('923001234567', Buffer.from('pdf'), 'statement.pdf', 'Caption');

    expect(result).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://graph.facebook.com/v21.0/123456/media');
    const secondBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(secondBody.document).toEqual({ id: 'media-123', filename: 'statement.pdf', caption: 'Caption' });
  });

  it('sends a template message with a document header and coerces empty params to "-"', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { id: 'media-456' }))
      .mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'wamid.3' }] }));

    const result = await provider.sendTemplate(
      '923001234567',
      'monthly_statement',
      ['Ahmed', ''],
      { buffer: Buffer.from('pdf'), filename: 'statement.pdf' },
    );

    expect(result).toBe(true);
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body.template.name).toBe('monthly_statement');
    expect(body.template.language).toEqual({ code: 'en' });
    expect(body.template.components).toEqual([
      { type: 'header', parameters: [{ type: 'document', document: { id: 'media-456', filename: 'statement.pdf' } }] },
      { type: 'body', parameters: [{ type: 'text', text: 'Ahmed' }, { type: 'text', text: '-' }] },
    ]);
  });

  it('sends a template message with an image header by link, without uploading media', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'wamid.5' }] }));

    const result = await provider.sendTemplate(
      '923001234567',
      'delivery_unsuccessful_photo',
      ['Ahmed', 'L0042', 'You were not available at the time of delivery'],
      undefined,
      'https://storage.example.com/signed/photo.jpg',
    );

    expect(result).toBe(true);
    // Only one call — no /media upload round-trip for a link-based header.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.template.name).toBe('delivery_unsuccessful_photo');
    expect(body.template.components).toEqual([
      { type: 'header', parameters: [{ type: 'image', image: { link: 'https://storage.example.com/signed/photo.jpg' } }] },
      {
        type: 'body',
        parameters: [
          { type: 'text', text: 'Ahmed' },
          { type: 'text', text: 'L0042' },
          { type: 'text', text: 'You were not available at the time of delivery' },
        ],
      },
    ]);
  });

  it('returns false without retrying on a non-retriable 4xx error', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, { error: { code: 190, message: 'Invalid OAuth token', fbtrace_id: 'abc' } }),
    );

    const result = await provider.sendMessage('923001234567', 'Hello');

    expect(result).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries on 5xx and succeeds on the second attempt', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(500, { error: { code: 1, message: 'Server error' } }))
      .mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'wamid.4' }] }));

    const promise = provider.sendMessage('923001234567', 'Hello');
    await jest.advanceTimersByTimeAsync(1000);
    const result = await promise;

    expect(result).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  describe('network failures (sendTemplateDetailed)', () => {
    const doc = { buffer: Buffer.from('%PDF-'), filename: 'r.pdf' };
    const netErr = (code: string) => Object.assign(new Error('fetch failed'), { cause: { code } });
    const run = async (p: Promise<any>) => {
      await jest.advanceTimersByTimeAsync(5_000);
      return p;
    };

    it('retries a dropped media upload and then sends — the reported production failure', async () => {
      fetchMock
        .mockRejectedValueOnce(netErr('ECONNRESET'))
        .mockResolvedValueOnce(jsonResponse(200, { id: 'media-1' }))
        .mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'w' }] }));

      const result = await run(provider.sendTemplateDetailed('923001234567', 'delivery_receipt', ['A', 'L1', 'd'], doc));

      expect(result).toEqual({ ok: true, messageId: 'w' });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[0][0]).toContain('/media');
      expect(fetchMock.mock.calls[1][0]).toContain('/media');
      expect(fetchMock.mock.calls[2][0]).toContain('/messages');
    });

    it('when the upload keeps failing: not ok, retryable (queue may try again), stage=upload, root cause reported', async () => {
      fetchMock.mockRejectedValue(netErr('ECONNRESET'));
      const result = await run(provider.sendTemplateDetailed('923001234567', 'delivery_receipt', ['A'], doc));

      expect(result).toMatchObject({ ok: false, retryable: true, stage: 'upload', code: 'ECONNRESET' });
      expect(fetchMock).toHaveBeenCalledTimes(3); // 1 + MAX_RETRIES, and the message was never attempted
    });

    it('a connection reset while SENDING the message is ambiguous: no retry, not retryable (no duplicate sends)', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: 'media-1' })).mockRejectedValueOnce(netErr('ECONNRESET'));
      const result = await run(provider.sendTemplateDetailed('923001234567', 'delivery_receipt', ['A'], doc));

      expect(result).toMatchObject({ ok: false, retryable: false, stage: 'message', code: 'ECONNRESET' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('connection refused / DNS failures happen before anything is sent, so the message POST retries', async () => {
      fetchMock.mockRejectedValueOnce(netErr('ENOTFOUND')).mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'w' }] }));
      const result = await run(provider.sendTemplateDetailed('923001234567', 't', ['A']));

      expect(result).toEqual({ ok: true, messageId: 'w' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('a Meta rejection is permanent: not retryable, carries Meta code and details', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse(404, { error: { code: 132001, message: '(#132001) Template name does not exist', error_data: { details: 'template name (x) does not exist in en' } } }),
      );
      const result = await provider.sendTemplateDetailed('923001234567', 'x', ['A']);

      expect(result).toEqual({ ok: false, retryable: false, stage: 'message', code: 132001, reason: 'template name (x) does not exist in en' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('Meta 5xx that outlasts the in-call retries is reported retryable', async () => {
      fetchMock.mockResolvedValue(jsonResponse(503, { error: { code: 2, message: 'Service unavailable' } }));
      const result = await run(provider.sendTemplateDetailed('923001234567', 't', ['A']));

      expect(result).toMatchObject({ ok: false, retryable: true, stage: 'message', code: 2 });
    });

    it('sendTemplate (boolean) keeps working on top of it', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse(200, { messages: [{ id: 'w' }] }));
      expect(await provider.sendTemplate('923001234567', 't', ['A'])).toBe(true);
    });
  });

  it('returns false on timeout and does not retry', async () => {
    fetchMock.mockImplementation((_url: string, init: any) => {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          (err as any).name = 'AbortError';
          reject(err);
        });
      });
    });

    const promise = provider.sendMessage('923001234567', 'Hello');
    await jest.advanceTimersByTimeAsync(15_000);
    const result = await promise;

    expect(result).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
