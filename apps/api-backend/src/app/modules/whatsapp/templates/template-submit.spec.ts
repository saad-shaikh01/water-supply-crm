import { TEMPLATE_CATALOG } from './template-catalog';
import { buildSubmitPayload, headerMediaKind, TemplateSubmitError } from './template-submit';

const byName = (n: string) => TEMPLATE_CATALOG.find((t) => t.name === n)!;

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
    expect(() => buildSubmitPayload(t, 'A{{1}}', 'balance_reminder_x')).toThrow(/curly braces/);
    expect(() => buildSubmitPayload(byName('delivery_corrected'), 'X'.repeat(600), 'delivery_corrected_x')).toThrow(/too long/);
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
