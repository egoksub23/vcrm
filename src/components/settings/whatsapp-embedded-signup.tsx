'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Loader2, ChevronDown, ChevronUp, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

declare global {
  interface Window {
    FB?: {
      init: (opts: Record<string, unknown>) => void;
      login: (
        callback: (response: { authResponse?: { accessToken: string } | null }) => void,
        opts: Record<string, unknown>,
      ) => void;
      getAuthResponse: () => { accessToken: string } | null;
    };
    fbAsyncInit?: () => void;
  }
}

interface EmbeddedSignupProps {
  /** Called when the signup flow completes and credentials are saved. */
  onSuccess?: () => void;
}

/**
 * Meta WhatsApp Embedded Signup — opens the FB popup so the user can
 * select a WABA and phone number without leaving Halo.
 *
 * The Meta FB JS SDK is loaded lazily (only when this component mounts)
 * to avoid blocking the page load. The user_token returned in the FB
 * authResponse is passed to our embedded-signup API, which validates it
 * against Meta and stores the config.
 */
export function WhatsAppEmbeddedSignup({ onSuccess }: EmbeddedSignupProps) {
  const [sdkReady, setSdkReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [showManual, setShowManual] = useState(false);
  const sessionInfoRef = useRef<{ phone_number_id?: string; waba_id?: string } | null>(null);
  const fbAppId = process.env.NEXT_PUBLIC_META_APP_ID;

  // Load the FB JS SDK once on mount
  useEffect(() => {
    if (!fbAppId) return;
    if (window.FB) { setSdkReady(true); return; }

    window.fbAsyncInit = () => {
      window.FB!.init({
        appId: fbAppId,
        autoLogAppEvents: true,
        xfbml: false,
        version: 'v21.0',
      });
      setSdkReady(true);
    };

    if (!document.getElementById('facebook-jssdk')) {
      const script = document.createElement('script');
      script.id = 'facebook-jssdk';
      script.src = 'https://connect.facebook.net/en_US/sdk.js';
      script.async = true;
      script.defer = true;
      document.body.appendChild(script);
    }
  }, [fbAppId]);

  // The sessionInfoListener receives the WABA + phone IDs when the user
  // completes the embedded signup flow in the FB popup.
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (typeof event.data !== 'string') return;
      try {
        const data = JSON.parse(event.data) as {
          type?: string;
          data?: { phone_number_id?: string; waba_id?: string };
        };
        if (data.type === 'WA_EMBEDDED_SIGNUP') {
          sessionInfoRef.current = data.data ?? null;
        }
      } catch {
        // non-JSON postMessage — ignore
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  const handleSignup = useCallback(() => {
    if (!window.FB) return;
    setLoading(true);
    sessionInfoRef.current = null;

    window.FB.login(
      async (response) => {
        const accessToken = response.authResponse?.accessToken;
        if (!accessToken) {
          setLoading(false);
          toast.error('WhatsApp signup was cancelled or did not return a token.');
          return;
        }

        // Wait briefly for the sessionInfo postMessage to arrive
        await new Promise((r) => setTimeout(r, 300));
        const sessionInfo = sessionInfoRef.current;

        if (!sessionInfo?.phone_number_id || !sessionInfo?.waba_id) {
          setLoading(false);
          toast.error(
            'Could not read phone number or WABA ID from the signup flow. Please try again or use manual entry below.',
          );
          setShowManual(true);
          return;
        }

        try {
          const res = await fetch('/api/account/channels/whatsapp/embedded-signup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              user_token: accessToken,
              waba_id: sessionInfo.waba_id,
              phone_number_id: sessionInfo.phone_number_id,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            toast.error(data.error ?? 'Failed to save WhatsApp configuration.');
            return;
          }
          setDone(true);
          toast.success('WhatsApp Business account connected successfully!');
          onSuccess?.();
        } catch {
          toast.error('Network error — please try again.');
        } finally {
          setLoading(false);
        }
      },
      {
        scope: 'whatsapp_business_management,whatsapp_business_messaging',
        extras: {
          feature: 'whatsapp_embedded_signup',
          setup: {},
          sessionInfoVersion: 2,
        },
      },
    );
  }, [onSuccess]);

  if (!fbAppId) return null;

  return (
    <div className="space-y-3">
      {done ? (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-600">
          <CheckCircle2 className="size-4 shrink-0" />
          WhatsApp Business account connected via embedded signup.
        </div>
      ) : (
        <Button
          onClick={handleSignup}
          disabled={!sdkReady || loading}
          className="gap-2 bg-[#25D366] text-white hover:bg-[#1ebe5d]"
        >
          {loading ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Zap className="size-4" />
          )}
          {loading ? 'Connecting…' : 'Connect WhatsApp Business'}
        </Button>
      )}

      <p className="text-xs text-muted-foreground">
        Opens a Meta popup to select your WhatsApp Business Account. No copy-pasting of tokens or IDs required.
      </p>

      {/* Collapsible manual fallback */}
      <div>
        <button
          type="button"
          onClick={() => setShowManual((v) => !v)}
          className="flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {showManual ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
          {showManual ? 'Hide manual entry' : 'Enter credentials manually instead'}
        </button>
      </div>
    </div>
  );
}
