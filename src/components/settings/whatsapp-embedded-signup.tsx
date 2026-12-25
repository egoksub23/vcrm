'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { readSignupMessage, type SignupOutcome } from '@/lib/whatsapp/embedded-signup';

const ENDPOINT = '/api/account/channels/whatsapp/embedded-signup';
const SDK_VERSION = 'v27.0';
/** Meta's popup sends the chosen number and the code separately; how long to wait for the second. */
const OUTCOME_WAIT_MS = 3000;

declare global {
  interface Window {
    FB?: {
      init: (opts: Record<string, unknown>) => void;
      login: (
        callback: (response: { authResponse?: { code?: string } | null }) => void,
        opts: Record<string, unknown>,
      ) => void;
    };
  }
}

/** Loads Meta's JavaScript SDK once and prepares it for our app. */
function loadFacebookSdk(appId: string): Promise<void> {
  const init = () => window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version: SDK_VERSION });
  if (window.FB) {
    init();
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (!window.FB) return reject(new Error('Facebook SDK did not start'));
      init();
      resolve();
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('Facebook SDK did not load'));
    };
    document.body.appendChild(script);
  });
}

interface EmbeddedSignupProps {
  /** Called once the number is saved, with the id of its row. */
  onSuccess?: (configId: string | null) => void;
  /** Tells the parent whether this deployment offers sign-up at all. */
  onAvailable?: (available: boolean) => void;
}

/**
 * Quick Connect: the client signs in to Meta in a popup and picks a WhatsApp
 * account and number. Shown only when the deployment has a Meta app and a
 * sign-up configuration (META_APP_ID, META_WHATSAPP_SIGNUP_CONFIG_ID).
 */
export function WhatsAppEmbeddedSignup({ onSuccess, onAvailable }: EmbeddedSignupProps) {
  const t = useTranslations('Settings.whatsapp.signup');
  const [configId, setConfigId] = useState<string | null>(null);
  const [sdk, setSdk] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [connecting, setConnecting] = useState(false);
  const [pin, setPin] = useState('');
  const outcomeRef = useRef<SignupOutcome | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(ENDPOINT).catch(() => null);
        const data = res?.ok ? await res.json().catch(() => ({})) : {};
        if (!active) return;
        const available = data.configured === true;
        onAvailable?.(available);
        if (!available) return;
        setConfigId(data.config_id);
        await loadFacebookSdk(data.app_id);
        if (active) setSdk('ready');
      } catch (err) {
        console.error('[embedded-signup]', err);
        if (active) setSdk('failed');
      }
    })();
    return () => {
      active = false;
    };
  }, [onAvailable]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const outcome = readSignupMessage(event.origin, event.data);
      if (outcome) outcomeRef.current = outcome;
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  async function finish(code: string | undefined) {
    try {
      for (let waited = 0; code && !outcomeRef.current && waited < OUTCOME_WAIT_MS; waited += 100) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const outcome = outcomeRef.current;
      if (outcome?.kind === 'error') {
        toast.error(t('metaError', { error: outcome.message }), { duration: 12000 });
        return;
      }
      if (!code) {
        toast.error(t('cancelled'));
        return;
      }
      if (outcome?.kind !== 'finished' || !outcome.wabaId || !outcome.phoneNumberId) {
        toast.error(t('noNumber'), { duration: 12000 });
        return;
      }

      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          waba_id: outcome.wabaId,
          phone_number_id: outcome.phoneNumberId,
          pin,
          on_business_app: outcome.onBusinessApp,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? t('failed'), { duration: 12000 });
        return;
      }

      if (data.registration_error) {
        toast.error(t('notRegistered', { error: data.registration_error }), { duration: 15000 });
      } else {
        const name = data.phone_info?.verified_name;
        toast.success(name ? t('connectedWithName', { name }) : t('connected'));
        setPin('');
      }
      if (typeof data.token_expires_in_days === 'number') {
        toast.warning(t('tokenExpires', { days: data.token_expires_in_days }), { duration: 15000 });
      }
      onSuccess?.(data.config_id ?? null);
    } catch (err) {
      console.error('[embedded-signup]', err);
      toast.error(t('failed'));
    } finally {
      setConnecting(false);
    }
  }

  function connect() {
    if (!window.FB || !configId) return;
    setConnecting(true);
    outcomeRef.current = null;
    // The SDK refuses an async function as its callback.
    window.FB.login((response) => void finish(response.authResponse?.code), {
      config_id: configId,
      response_type: 'code',
      override_default_response_type: true,
      extras: { setup: {} },
    });
  }

  if (!configId) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-foreground text-base">{t('title')}</CardTitle>
        <CardDescription className="text-muted-foreground">{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="signup-pin" className="text-muted-foreground">{t('pinLabel')}</Label>
          <Input
            id="signup-pin"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            disabled={connecting}
            className="max-w-40 bg-muted border-border text-foreground"
          />
          <p className="text-xs text-muted-foreground">{t('pinHint')}</p>
        </div>
        <Button
          onClick={connect}
          disabled={sdk !== 'ready' || connecting || pin.length !== 6}
          className="gap-2 bg-[#25D366] text-white hover:bg-[#1ebe5d]"
        >
          {connecting ? <Loader2 className="size-4 animate-spin" /> : <Zap className="size-4" />}
          {connecting ? t('connecting') : t('button')}
        </Button>
        {sdk === 'failed' && <p className="text-xs text-destructive">{t('loadFailed')}</p>}
      </CardContent>
    </Card>
  );
}
