import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { whatsAppAccountApi, type TemplateItem, type TemplatesView } from '../api/whatsapp-account.api';
import { WhatsAppTemplatesCard } from './whatsapp-templates-card';

jest.mock('sonner', () => ({ toast: { success: jest.fn(), warning: jest.fn(), error: jest.fn(), info: jest.fn() } }));
jest.mock('../api/whatsapp-account.api', () => ({
  whatsAppAccountApi: { templates: jest.fn(), submitTemplates: jest.fn(), syncTemplates: jest.fn(), saveSettings: jest.fn(), templateText: jest.fn(), editTemplate: jest.fn() },
}));

const api = whatsAppAccountApi as unknown as Record<'templates' | 'submitTemplates' | 'templateText' | 'editTemplate', jest.Mock>;

const item = (name: string, over: Partial<TemplateItem> = {}): TemplateItem => ({
  name, finalName: `${name}_lorem`, title: name, usedFor: 'x', required: true, internal: false, header: { type: 'NONE' },
  body: 'Thanks LOREM WATER.', rawBody: 'Thank you for choosing {{brand}}.', neutralBody: 'Thank you for choosing us.', variables: [], sample: [], status: 'NOT_FOUND', rejectedReason: null, canSubmit: true, submitBlockedReason: null, ...over,
});

const view = (over: Partial<TemplatesView> = {}): TemplatesView => ({
  brand: 'LOREM WATER', templateSuffix: 'lorem', wabaId: '1000', hasAccount: true, syncedAt: new Date().toISOString(), canSync: true,
  sharedWithCount: 0, sharedSender: false, submitBlockedReason: null, sampleUploadAvailable: true, approvedRequired: 1, totalRequired: 3,
  canEdit: true,
  items: [
    item('balance_reminder', { status: 'APPROVED', canSubmit: false, submitBlockedReason: 'Already on WhatsApp (approved)' }),
    item('balance_clear'),
    item('order_approved'),
    item('salary_slip', { required: false, internal: true }),
  ],
  ...over,
});

function setup(data: TemplatesView, canManage = true) {
  api.templates.mockResolvedValue({ data });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WhatsAppTemplatesCard canManage={canManage} />
    </QueryClientProvider>,
  );
}

describe('WhatsAppTemplatesCard — submit to Meta', () => {
  beforeEach(() => jest.clearAllMocks());

  it('counts only missing REQUIRED templates, asks for confirmation listing the exact names, then sends exactly that list', async () => {
    setup(view());
    const btn = await screen.findByRole('button', { name: /Submit 2 missing to Meta/ });
    fireEvent.click(btn);
    const list = await screen.findByTestId('confirm-list');
    expect(within(list).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['balance_clear_lorem', 'order_approved_lorem']);
    expect(api.submitTemplates).not.toHaveBeenCalled(); // nothing goes to Meta before the confirmation

    api.submitTemplates.mockResolvedValue({
      data: { submitted: [{ name: 'balance_clear', finalName: 'balance_clear_lorem', status: 'PENDING' }], skipped: [], failed: [{ name: 'order_approved', finalName: 'order_approved_lorem', message: 'Invalid parameter' }], aborted: null, templates: view() },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(api.submitTemplates).toHaveBeenCalledWith({ names: ['balance_clear', 'order_approved'], includeBrand: false }, undefined));
    const result = await screen.findByTestId('submit-result');
    expect(result.textContent).toContain('balance_clear_lorem — pending');
    expect(result.textContent).toContain('order_approved_lorem — Invalid parameter');
  });

  it('"Include optional & staff" widens the list to the optional templates too', async () => {
    setup(view());
    fireEvent.click(await screen.findByLabelText(/Include optional/));
    expect(await screen.findByRole('button', { name: /Submit 3 missing to Meta/ })).toBeTruthy();
  });

  it('shows the run-stopped message when the token cannot manage templates', async () => {
    setup(view());
    fireEvent.click(await screen.findByRole('button', { name: /Submit 2 missing/ }));
    api.submitTemplates.mockResolvedValue({
      data: { submitted: [], skipped: [], failed: [{ name: 'balance_clear', finalName: 'balance_clear_lorem', message: '(#200)' }], aborted: 'Your WhatsApp access token is not allowed to create templates.', templates: view() },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect((await screen.findByTestId('submit-result')).textContent).toContain('not allowed to create templates');
  });

  it('Cancel never calls the API', async () => {
    setup(view());
    fireEvent.click(await screen.findByRole('button', { name: /Submit 2 missing/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(api.submitTemplates).not.toHaveBeenCalled();
  });

  it('a user without manage permission sees no submit controls', async () => {
    setup(view(), false);
    await screen.findByText('balance_clear'); // card rendered
    expect(screen.queryByRole('button', { name: /Submit/ })).toBeNull();
    expect(screen.queryByTestId('submit-blocked')).toBeNull();
  });

  it('an account-level block hides the submit button and says why', async () => {
    setup(view({ submitBlockedReason: 'Another brand on this WhatsApp Business Account already uses the plain template names — give this brand its own template suffix (e.g. its short name).', items: [item('balance_clear', { canSubmit: false })] }));
    expect((await screen.findByTestId('submit-blocked')).textContent).toContain('already uses the plain template names');
    expect(screen.queryByRole('button', { name: /Submit \d+ missing/ })).toBeNull();
  });

  it('all templates already on Meta: the button is disabled (0 missing)', async () => {
    setup(view({ items: [item('balance_reminder', { status: 'APPROVED', canSubmit: false })] }));
    const btn = (await screen.findByRole('button', { name: /Submit 0 missing to Meta/ })) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('explains sharing with a count and the vendor’s own naming', async () => {
    setup(view({ sharedSender: true, sharedWithCount: 2 }));
    const note = await screen.findByTestId('shared-sender-note');
    expect(note.textContent).toContain('2 other brands');
    expect(note.textContent).toContain('_lorem');
  });

  it('by default the text has NO business name: preview shows the neutral wording and the dialog says "none"', async () => {
    setup(view());
    fireEvent.click(await screen.findByText('order_approved'));
    expect(screen.getByText('Thank you for choosing us.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Submit 2 missing/ }));
    expect((await screen.findByTestId('confirm-wording')).textContent).toContain('none');
  });

  it('switching the name on pre-fills the profile name, lets the owner edit it, previews it and sends it', async () => {
    setup(view());
    fireEvent.click(await screen.findByLabelText(/Write my business name/));
    const input = (await screen.findByLabelText('Business name in the message text')) as HTMLInputElement;
    expect(input.value).toBe('LOREM WATER');
    fireEvent.change(input, { target: { value: 'Arsalan Traders' } });
    fireEvent.click(screen.getByText('order_approved'));
    expect(screen.getByText('Thank you for choosing Arsalan Traders.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Submit 2 missing/ }));
    expect((await screen.findByTestId('confirm-wording')).textContent).toContain('Arsalan Traders');
    api.submitTemplates.mockResolvedValue({ data: { submitted: [], skipped: [], failed: [], aborted: null, templates: view() } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(api.submitTemplates).toHaveBeenCalledWith({ names: ['balance_clear', 'order_approved'], includeBrand: true, brandName: 'Arsalan Traders' }, undefined));
  });

  it('an empty or formatting-character name blocks submitting and says why', async () => {
    setup(view());
    fireEvent.click(await screen.findByLabelText(/Write my business name/));
    const input = (await screen.findByLabelText('Business name in the message text')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Ars*lan' } });
    expect((await screen.findByRole('alert')).textContent).toContain('must not contain');
    expect((screen.getByRole('button', { name: /Submit 2 missing/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '   ' } });
    expect((await screen.findByRole('alert')).textContent).toContain('Type the business name');
    expect(api.submitTemplates).not.toHaveBeenCalled();
  });

  it('the wording control is hidden from users who cannot manage', async () => {
    setup(view(), false);
    await screen.findByText('balance_clear');
    expect(screen.queryByTestId('wording-control')).toBeNull();
  });

  it('a single template can be submitted from its own row (after confirmation)', async () => {
    setup(view());
    fireEvent.click(await screen.findByText('order_approved'));
    api.submitTemplates.mockResolvedValue({ data: { submitted: [{ name: 'order_approved', finalName: 'order_approved_lorem', status: 'PENDING' }], skipped: [], failed: [], aborted: null, templates: view() } });
    const rowSubmit = screen.getAllByRole('button', { name: /Submit to Meta/ }).find((b) => !b.textContent?.includes('missing'))!;
    fireEvent.click(rowSubmit);
    expect(within(await screen.findByTestId('confirm-list')).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await waitFor(() => expect(api.submitTemplates).toHaveBeenCalledWith({ names: ['order_approved'], includeBrand: false }, undefined));
  });
});

describe('WhatsAppTemplatesCard — edit message text', () => {
  beforeEach(() => jest.clearAllMocks());

  const withVars = { variables: ['Customer name'], sample: ['Ahmed'], rawBody: 'Hi {{1}}, thank you.', neutralBody: 'Hi {{1}}, thank you.' };
  const result = (templates: TemplatesView) => ({ submitted: [{ name: 'balance_clear', finalName: 'balance_clear_lorem', status: 'PENDING' }], skipped: [], failed: [], aborted: null, templates });

  it('submits a not-yet-created template with the typed text, and blocks a removed variable', async () => {
    setup(view({ items: [item('balance_clear', withVars)] }));
    fireEvent.click(await screen.findByRole('button', { name: /balance_clear/ }));
    fireEvent.click(screen.getByRole('button', { name: /Edit text/ }));
    const box = screen.getByLabelText('Message text');
    const send = () => within(screen.getByRole('dialog')).getByRole('button', { name: /Submit to Meta/ }) as HTMLButtonElement;

    fireEvent.change(box, { target: { value: 'Salam, shukriya.' } });
    expect(send().disabled).toBe(true);

    api.submitTemplates.mockResolvedValue({ data: result(view()) });
    fireEvent.change(box, { target: { value: 'Salam {{1}}, shukriya.' } });
    fireEvent.click(send());
    await waitFor(() => expect(api.submitTemplates).toHaveBeenCalledWith({ names: ['balance_clear'], customBody: 'Salam {{1}}, shukriya.' }, undefined));
  });

  it('edits an approved template starting from the text that is on WhatsApp', async () => {
    api.templateText.mockResolvedValue({ data: { name: 'balance_clear', finalName: 'balance_clear_lorem', status: 'APPROVED', body: 'Live {{1}} text.', editable: true } });
    api.editTemplate.mockResolvedValue({ data: view() });
    setup(view({ items: [item('balance_clear', { ...withVars, status: 'APPROVED', canSubmit: false })] }));
    fireEvent.click(await screen.findByRole('button', { name: /balance_clear/ }));
    expect(await screen.findByText('Live {{1}} text.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Edit text/ }));
    fireEvent.change(screen.getByLabelText('Message text'), { target: { value: 'New {{1}} text.' } });
    fireEvent.click(screen.getByRole('button', { name: /Save & send for review/ }));
    await waitFor(() => expect(api.editTemplate).toHaveBeenCalledWith('balance_clear', 'New {{1}} text.', undefined));
  });
});
