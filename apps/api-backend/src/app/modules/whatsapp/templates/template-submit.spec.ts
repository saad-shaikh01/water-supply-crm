import { TEMPLATE_CATALOG, renderNeutralBody } from './template-catalog';
import { buildSubmitPayload, headerMediaKind, TemplateSubmitError } from './template-submit';

const byName = (n: string) => TEMPLATE_CATALOG.find((t) => t.name === n)!;

describe('wording without a business name', () => {
  it('every template has neutral wording: no placeholder, no company name, still valid for Meta', () => {
    for (const t of TEMPLATE_CATALOG) {
      const neutral = renderNeutralBody(t);
      expect(neutral).not.toContain('{{brand}}');
      expect(neutral).not.toMatch(/Blue Ice|Dasani|Lorem/i);
      expect(neutral).not.toMatch(/\n\s*\n\s*\n/);
      expect(neutral.trim()).toBe(neutral);
      const used = [...new Set([...neutral.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);
      expect(used).toEqual(Array.from({ length: t.variables.length }, (_, i) => i + 1)); // positional variables untouched
    }
  });

  it('reads naturally: the exact replacements', () => {
    const body = (n: string) => renderNeutralBody(byName(n));
    expect(body('balance_reminder')).toContain('Thank you for choosing us.');
    expect(body('payment_recorded')).toContain('Thank you for your prompt payment and for choosing us.');
    expect(body('monthly_statement')).toContain('Thank you for your continued trust.');
    expect(body('payment_overdue_warning')).toContain('Thank you for your prompt attention and continued trust.');
    expect(body('salary_slip')).toContain('Thank you for your hard work.');
    expect(body('delivery_receipt').endsWith('We appreciate your continued trust and business.')).toBe(true); // signature line dropped
    expect(body('delivery_receipt')).not.toMatch(/\n\nBlue Ice$/);
  });

  it('templates that never carried a name are unchanged', () => {
    for (const t of TEMPLATE_CATALOG.filter((x) => !x.body.includes('{{brand}}'))) expect(renderNeutralBody(t)).toBe(t.body);
  });

  it('a placeholder with no neutral wording throws instead of reaching Meta', () => {
    expect(() => renderNeutralBody({ ...byName('balance_reminder'), body: 'Hello {{1}}, welcome to {{brand}} family' })).toThrow(/no neutral wording/);
  });

  it('buildSubmitPayload(null) submits the neutral text; a typed name goes in as typed', () => {
    const none = buildSubmitPayload(byName('balance_reminder'), null, 'balance_reminder_x');
    expect((none.components[0] as any).text).toContain('choosing us.');
    const named = buildSubmitPayload(byName('balance_reminder'), 'Arsalan Traders', 'balance_reminder_x');
    expect((named.components[0] as any).text).toContain('choosing Arsalan Traders.');
  });

  it('rejects names WhatsApp would read as formatting, or that are too long', () => {
    const t = byName('balance_reminder');
    expect(() => buildSubmitPayload(t, 'Ars*lan', 'balance_reminder_x')).toThrow(/formatting/);
    expect(() => buildSubmitPayload(t, 'A'.repeat(61), 'balance_reminder_x')).toThrow(/too long/);
  });
});

describe('buildSubmitPayload', () => {
  it('text-only template: BODY with brand + positional example, no header', () => {
    const p = buildSubmitPayload(byName('balance_reminder'), 'LOREM WATER', 'balance_reminder_lorem');
    expect(p.name).toBe('balance_reminder_lorem');
    expect(p.language).toBe('en');
    expect(p.category).toBe('UTILITY');
    expect(p.components).toHaveLength(1);
    const body = p.components[0] as any;
    expect(body.type).toBe('BODY');
    expect(body.text).toContain('Thank you for choosing LOREM WATER.');
    expect(body.text).not.toContain('{{brand}}');
    expect(body.example).toEqual({ body_text: [['Ahmed', '1500.00']] }); // array of arrays, same order as {{n}}
  });

  it('DOCUMENT header needs the sample handle and puts it in header_handle', () => {
    const t = byName('monthly_statement');
    expect(() => buildSubmitPayload(t, 'Lorem', 'monthly_statement_lorem')).toThrow(TemplateSubmitError);
    const p = buildSubmitPayload(t, 'Lorem', 'monthly_statement_lorem', '4::aW1hZ2U');
    expect(p.components[0]).toEqual({ type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['4::aW1hZ2U'] } });
    expect(p.components[1].type).toBe('BODY');
  });

  it('IMAGE header behaves like DOCUMENT', () => {
    const p = buildSubmitPayload(byName('delivery_unsuccessful_photo'), 'Lorem', 'delivery_unsuccessful_photo_lorem', 'h');
    expect(p.components[0]).toEqual({ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['h'] } });
  });

  it('TEXT header is sent as-is (payment_received)', () => {
    const p = buildSubmitPayload(byName('payment_received'), 'Lorem', 'payment_received_lorem');
    expect(p.components[0]).toEqual({ type: 'HEADER', format: 'TEXT', text: 'Payment Received' });
  });

  it('rejects invalid names, empty / brace-containing brands and over-long bodies', () => {
    const t = byName('balance_reminder');
    expect(() => buildSubmitPayload(t, 'Lorem', 'Balance-Reminder')).toThrow(/Invalid template name/);
    expect(() => buildSubmitPayload(t, '   ', 'balance_reminder_x')).toThrow(/Business name is empty/);
    expect(() => buildSubmitPayload(t, 'A{{1}}', 'balance_reminder_x')).toThrow(/formatting/);
  });

  it('collapses whitespace in the brand so it can never create blank lines Meta rejects', () => {
    const p = buildSubmitPayload(byName('balance_reminder'), 'Lorem \n\n  Water', 'balance_reminder_x');
    expect((p.components[0] as any).text).toContain('choosing Lorem Water.');
  });

  it('every catalogue entry builds a valid payload (what Meta would accept structurally) for a typical brand', () => {
    for (const t of TEMPLATE_CATALOG) {
      const handle = headerMediaKind(t) ? 'handle' : undefined;
      const p = buildSubmitPayload(t, 'Lorem Water Supply', `${t.name}_lorem`, handle);
      const body = p.components.find((c) => c.type === 'BODY') as any;
      const used = [...body.text.matchAll(/\{\{(\d+)\}\}/g)].length;
      expect(body.example ? body.example.body_text[0].length : 0).toBe(t.variables.length);
      expect(used).toBeGreaterThanOrEqual(t.variables.length);
      expect(body.text).not.toMatch(/Blue Ice|Dasani/i);
    }
  });
});

/**
 * Header kind in the catalogue must match how the sender attaches media, or Meta rejects every send
 * (#132012 "header: expected DOCUMENT, received UNKNOWN"). Source of truth = the call sites:
 *  - document buffer: notification.processor (delivery_receipt), reminder builders (statements, withDocument),
 *    BalanceReminderService.sendWarning, payroll-slip.service
 *  - image link: notification.processor (delivery_unsuccessful_photo)
 *  - TEXT header: payment.service (payment_received)
 */
describe('catalogue header kinds match the senders', () => {
  const documents = ['delivery_receipt', 'monthly_statement', 'monthly_statement_advance', 'monthly_statement_clear', 'monthly_statement_neutral', 'payment_overdue_warning', 'salary_slip', 'salary_receipt'];
  const images = ['delivery_unsuccessful_photo'];
  const texts = ['payment_received'];

  it.each(TEMPLATE_CATALOG.map((t) => [t.name, t] as const))('%s', (name, t) => {
    const expected = documents.includes(name) ? 'DOCUMENT' : images.includes(name) ? 'IMAGE' : texts.includes(name) ? 'TEXT' : 'NONE';
    expect(t.header.type).toBe(expected);
  });
});
