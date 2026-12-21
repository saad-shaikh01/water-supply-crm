'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { whatsAppAccountApi } from '../api/whatsapp-account.api';
import { SignupCollector, parseSignupMessage } from '../lib/embedded-signup';
import { waErrorOf } from './use-whatsapp-account';

const SDK_URL = 'https://connect.facebook.net/en_US/sdk.js';
const GRAPH_VERSION = 'v21.0';
/** How long to wait for the popup's FINISH message after the OAuth code arrived. */
const IDS_WAIT_MS = 15_000;

export type EmbeddedSignupPhase = 'idle' | 'loading' | 'cancelled' | 'connected' | 'webhooks-retry' | 'error';

interface FacebookSdk {
  init(opts: Record<string, unknown>): void;
  login(cb: (res: { authResponse?: { code?: string } | null }) => void, opts: Record<string, unknown>): void;
}
type FbWindow = Window & { FB?: FacebookSdk; fbAsyncInit?: () => void };

let sdkPromise: Promise<FacebookSdk> | null = null;

/** Loads the Facebook JS SDK — only ever called from a click, never on page load. */
function loadFacebookSdk(appId: string): Promise<FacebookSdk> {
  const w = window as FbWindow;
  if (w.FB) return Promise.resolve(w.FB);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<FacebookSdk>((resolve, reject) => {
    w.fbAsyncInit = () => {
      if (!w.FB) return reject(new Error('Facebook SDK did not initialise'));
      w.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: GRAPH_VERSION });
      resolve(w.FB);
    };
    const s = document.createElement('script');
    s.src = SDK_URL;
    s.async = true;
    s.defer = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () => {
      sdkPromise = null;
      reject(new Error('Could not load the Facebook SDK (blocked by an ad-blocker or offline?)'));
    };
    document.body.appendChild(s);
  });
  return sdkPromise;
}

export const embeddedSignupEnv = () => ({
  appId: process.env['NEXT_PUBLIC_META_APP_ID'] ?? '',
  configId: process.env['NEXT_PUBLIC_META_ES_CONFIG_ID'] ?? '',
});

export function useEmbeddedSignup(vendorId?: string) {
  const qc = useQueryClient();
  const [phase, setPhase] = useState<EmbeddedSignupPhase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const cleanup = useRef<(() => void) | null>(null);
  const { appId, configId } = embeddedSignupEnv();
  const configured = !!appId && !!configId;

  useEffect(() => () => cleanup.current?.(), []);

  const start = useCallback(async () => {
    if (!configured) return;
    cleanup.current?.();
    setPhase('loading');
    setMessage(null);
    const collector = new SignupCollector();
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const stop = () => {
      window.removeEventListener('message', onMessage);
      if (timer) clearTimeout(timer);
      cleanup.current = null;
    };
    const fail = (text: string) => {
      if (finished) return;
      finished = true;
      stop();
      setMessage(text);
      setPhase('error');
    };
    const tryFinish = async () => {
      if (finished) return;
      if (collector.cancelled && !collector.code) {
        finished = true;
        stop();
        setPhase('cancelled');
        return;
      }
      if (!collector.ready) return;
      finished = true;
      stop();
      try {
        const res = await whatsAppAccountApi.embeddedSignup(
          { code: collector.code as string, wabaId: collector.wabaId as string, phoneNumberId: collector.phoneNumberId as string },
          vendorId,
        );
        qc.invalidateQueries({ queryKey: ['whatsapp-account'] });
        qc.invalidateQueries({ queryKey: ['whatsapp-status'] });
        if (res.data.webhooksSubscribed === false) {
          setMessage(res.data.warning ?? 'Connected, but webhooks are not subscribed yet.');
          setPhase('webhooks-retry');
        } else {
          setPhase('connected');
        }
      } catch (e) {
        setMessage(waErrorOf(e, 'Could not complete the WhatsApp sign-in'));
        setPhase('error');
      }
    };
    function onMessage(event: MessageEvent) {
      const msg = parseSignupMessage({ origin: event.origin, data: event.data });
      if (!msg) return;
      if (msg.kind === 'error') return fail(msg.message);
      collector.apply(msg);
      void tryFinish();
    }

    window.addEventListener('message', onMessage);
    cleanup.current = stop;
    try {
      const fb = await loadFacebookSdk(appId);
      fb.login(
        (res) => {
          const code = res?.authResponse?.code;
          if (!code) {
            collector.cancelled = true;
            return void tryFinish();
          }
          collector.setCode(code);
          // The popup's FINISH message normally lands just before/after this callback; give it a moment.
          timer = setTimeout(() => fail('WhatsApp did not report which number was connected. Please try again.'), IDS_WAIT_MS);
          void tryFinish();
        },
        {
          config_id: configId,
          response_type: 'code',
          override_default_response_type: true,
          extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' },
        },
      );
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not start the WhatsApp sign-in');
    }
  }, [appId, configId, configured, qc, vendorId]);

  return { phase, message, start, configured };
}
