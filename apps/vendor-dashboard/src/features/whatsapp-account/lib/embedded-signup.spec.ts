import { SignupCollector, isFacebookOrigin, parseSignupMessage } from './embedded-signup';

const msg = (origin: string, data: unknown) => parseSignupMessage({ origin, data });
const finish = { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { waba_id: '1234567890', phone_number_id: '9876543210' } };

describe('embedded signup message parsing', () => {
  it('only believes Facebook origins', () => {
    expect(isFacebookOrigin('https://www.facebook.com')).toBe(true);
    expect(isFacebookOrigin('https://web.facebook.com')).toBe(true);
    for (const bad of ['https://evil.com', 'http://www.facebook.com', 'https://www.facebook.com.evil.com', 'https://facebook.com', '']) {
      expect(isFacebookOrigin(bad)).toBe(false);
      expect(msg(bad, finish)).toBeNull();
    }
  });

  it('captures waba_id / phone_number_id on FINISH (object or JSON string payloads)', () => {
    expect(msg('https://www.facebook.com', finish)).toEqual({ kind: 'finish', wabaId: '1234567890', phoneNumberId: '9876543210' });
    expect(msg('https://web.facebook.com', JSON.stringify(finish))).toEqual({ kind: 'finish', wabaId: '1234567890', phoneNumberId: '9876543210' });
    expect(msg('https://www.facebook.com', { ...finish, event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', data: { waba_id: '1234567890' } })).toEqual({ kind: 'finish', wabaId: '1234567890', phoneNumberId: undefined });
  });

  it('treats CANCEL as cancelled; ignores other types, junk and non-numeric ids', () => {
    expect(msg('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'x' } })).toEqual({ kind: 'cancel' });
    expect(msg('https://www.facebook.com', { type: 'SOMETHING_ELSE', event: 'FINISH', data: finish.data })).toBeNull();
    expect(msg('https://www.facebook.com', 'not json')).toBeNull();
    expect(msg('https://www.facebook.com', null)).toBeNull();
    expect(msg('https://www.facebook.com', { ...finish, data: { waba_id: 'abc', phone_number_id: '<script>' } })).toEqual({ kind: 'finish', wabaId: undefined, phoneNumberId: undefined });
  });
});

describe('SignupCollector', () => {
  it('is ready only with code AND both ids, in any arrival order', () => {
    const a = new SignupCollector();
    a.setCode('CODE1');
    expect(a.ready).toBe(false);
    a.apply({ kind: 'finish', wabaId: '12345', phoneNumberId: '67890' });
    expect(a.ready).toBe(true);

    const b = new SignupCollector();
    b.apply({ kind: 'finish', wabaId: '12345', phoneNumberId: '67890' });
    expect(b.ready).toBe(false);
    b.setCode('CODE2');
    expect(b).toMatchObject({ ready: true, code: 'CODE2' });
  });

  it('records a cancel and ignores null', () => {
    const c = new SignupCollector();
    c.apply(null);
    c.apply({ kind: 'cancel' });
    expect(c.cancelled).toBe(true);
    expect(c.ready).toBe(false);
  });
});
