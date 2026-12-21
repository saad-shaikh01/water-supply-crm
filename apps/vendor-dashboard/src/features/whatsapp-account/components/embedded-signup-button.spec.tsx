import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { whatsAppAccountApi } from '../api/whatsapp-account.api';
import { EmbeddedSignupButton } from './embedded-signup-button';

jest.mock('sonner', () => ({ toast: { success: jest.fn(), warning: jest.fn(), error: jest.fn() } }));
jest.mock('../api/whatsapp-account.api', () => ({ whatsAppAccountApi: { embeddedSignup: jest.fn() } }));

const api = whatsAppAccountApi.embeddedSignup as jest.Mock;
const FINISH = { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { waba_id: '1234567890', phone_number_id: '9876543210' } };
const post = (origin: string, data: unknown) => act(async () => void window.dispatchEvent(new MessageEvent('message', { origin, data: JSON.stringify(data) })));

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EmbeddedSignupButton />
    </QueryClientProvider>,
  );
}

describe('EmbeddedSignupButton', () => {
  let login: jest.Mock;
  const OLD = process.env;

  beforeEach(() => {
    process.env = { ...OLD, NEXT_PUBLIC_META_APP_ID: '123456789', NEXT_PUBLIC_META_ES_CONFIG_ID: '29363482506656451' };
    login = jest.fn();
    (window as any).FB = { init: jest.fn(), login };
    api.mockReset();
  });
  afterEach(() => {
    process.env = OLD;
    delete (window as any).FB;
  });

  it('renders nothing when the app id / config id are not configured', () => {
    process.env = { ...OLD, NEXT_PUBLIC_META_APP_ID: '', NEXT_PUBLIC_META_ES_CONFIG_ID: '' };
    setup();
    expect(screen.queryByTestId('embedded-signup')).toBeNull();
  });

  it('does not load the Facebook SDK until the button is clicked', () => {
    delete (window as any).FB;
    setup();
    expect(document.querySelector('script[src*="connect.facebook.net"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /connect with whatsapp business/i }));
    expect(document.querySelector('script[src*="connect.facebook.net"]')).not.toBeNull();
    document.querySelector('script[src*="connect.facebook.net"]')?.remove();
  });

  it('calls FB.login with the Embedded Signup V4 (Coexistence) options', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /connect with whatsapp business/i }));
    await waitFor(() => expect(login).toHaveBeenCalled());
    expect(login.mock.calls[0][1]).toEqual({
      config_id: '29363482506656451',
      response_type: 'code',
      override_default_response_type: true,
      extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' },
    });
  });

  it('posts {code, wabaId, phoneNumberId} once the code and the FINISH ids have both arrived — and shows "connected"', async () => {
    api.mockResolvedValue({ data: { webhooksSubscribed: true } });
    setup();
    fireEvent.click(screen.getByRole('button', { name: /connect with whatsapp business/i }));
    await waitFor(() => expect(login).toHaveBeenCalled());
    await post('https://www.facebook.com', FINISH);
    expect(api).not.toHaveBeenCalled(); // still no code
    await act(async () => login.mock.calls[0][0]({ authResponse: { code: 'OAUTH-CODE-123' } }));
    await waitFor(() => expect(api).toHaveBeenCalledWith({ code: 'OAUTH-CODE-123', wabaId: '1234567890', phoneNumberId: '9876543210' }, undefined));
    expect(await screen.findByText(/connected and verified/i)).toBeTruthy();
  });

  it('ignores a FINISH message from any other origin', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /connect with whatsapp business/i }));
    await waitFor(() => expect(login).toHaveBeenCalled());
    await post('https://evil.example', FINISH);
    await act(async () => login.mock.calls[0][0]({ authResponse: { code: 'OAUTH-CODE-123' } }));
    expect(api).not.toHaveBeenCalled();
  });

  it('closing the popup (no code) or a CANCEL event shows "cancelled" and posts nothing', async () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /connect with whatsapp business/i }));
    await waitFor(() => expect(login).toHaveBeenCalled());
    await post('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: {} });
    await act(async () => login.mock.calls[0][0]({ authResponse: null }));
    expect(await screen.findByText(/sign-in cancelled/i)).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
  });

  it('shows "webhooks need a retry" when the server could not subscribe the app', async () => {
    api.mockResolvedValue({ data: { webhooksSubscribed: false, warning: 'Connected, but webhooks are not subscribed yet.' } });
    setup();
    fireEvent.click(screen.getByRole('button', { name: /connect with whatsapp business/i }));
    await waitFor(() => expect(login).toHaveBeenCalled());
    await post('https://web.facebook.com', FINISH);
    await act(async () => login.mock.calls[0][0]({ authResponse: { code: 'C-1' } }));
    expect(await screen.findByText(/webhooks need a retry/i)).toBeTruthy();
  });

  it('shows the server error when the exchange is rejected', async () => {
    api.mockRejectedValue({ response: { data: { message: 'WhatsApp did not accept the sign-in. Please start the sign-in again.' } } });
    setup();
    fireEvent.click(screen.getByRole('button', { name: /connect with whatsapp business/i }));
    await waitFor(() => expect(login).toHaveBeenCalled());
    await post('https://www.facebook.com', FINISH);
    await act(async () => login.mock.calls[0][0]({ authResponse: { code: 'C-1' } }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });
});
