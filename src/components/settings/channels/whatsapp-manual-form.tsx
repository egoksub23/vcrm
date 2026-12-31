'use client';

import { useState, type ReactNode } from 'react';
import { Copy, ExternalLink, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { publicOrigin } from '@/lib/site-url';
import type { MetaErrorDetails } from '@/lib/whatsapp/number-status';
import type { WhatsAppConfig } from '@/types';
import { WhatsAppMetaError } from './whatsapp-meta-error';

// Meta ids are digit strings: the same check as POST /api/whatsapp/config,
// so a pasted phone number is named before a round trip.
const META_ID_RE = /^\d+$/;

/** A closed section with a heading, opened by a click. */
export function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group rounded-xl border border-border bg-card">
      <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-foreground">{title}</summary>
      <div className="space-y-4 border-t border-border p-4">{children}</div>
    </details>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-muted-foreground">{label}</Label>
      {children}
      {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * Connecting a number by hand, with the ids and token copied from Meta: a new
 * one, or (with `number`) the details of one already connected.
 */
export function WhatsAppManualForm({
  number,
  onSaved,
}: {
  number: WhatsAppConfig | null;
  onSaved: (configId: string | null) => void;
}) {
  const t = useTranslations('Settings.whatsapp');
  const [phoneNumberId, setPhoneNumberId] = useState(number?.phone_number_id ?? '');
  const [wabaId, setWabaId] = useState(number?.waba_id ?? '');
  const [accessToken, setAccessToken] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const [pin, setPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ message: string; meta: MetaErrorDetails | null } | null>(null);
  const webhookUrl = `${publicOrigin()}/api/whatsapp/webhook`;

  function problem(): string | null {
    if (!phoneNumberId.trim()) return t('phoneNumberIdRequired');
    if (!META_ID_RE.test(phoneNumberId.trim())) return t('phoneNumberIdNotNumeric');
    if (wabaId.trim() && !META_ID_RE.test(wabaId.trim())) return t('wabaIdNotNumeric');
    if (!number && !accessToken.trim()) return t('accessTokenRequired');
    return null;
  }

  async function save() {
    const wrong = problem();
    if (wrong) {
      toast.error(wrong);
      return;
    }
    setSaving(true);
    setFailure(null);
    try {
      const res = await fetch('/api/whatsapp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          phone_number_id: phoneNumberId.trim(),
          waba_id: wabaId.trim() || null,
          pin: pin.trim() || null,
          ...(number ? { config_id: number.id } : {}),
          // Left out when empty: the server then keeps what is stored.
          ...(accessToken.trim() ? { access_token: accessToken.trim() } : {}),
          ...(verifyToken.trim() ? { verify_token: verifyToken.trim() } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFailure({ message: data.error || t('saveFailed'), meta: data.meta ?? null });
        return;
      }
      if (data.registration_error) {
        toast.error(t('savedButRegistrationFailed', { error: data.registration_error }), { duration: 12000 });
      } else {
        toast.success(t('saved'));
      }
      onSaved(data.config_id ?? number?.id ?? null);
    } catch (err) {
      console.error('Save error:', err);
      setFailure({ message: t('saveFailed'), meta: null });
    } finally {
      setSaving(false);
    }
  }

  const input = 'bg-muted border-border text-foreground placeholder:text-muted-foreground';
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field id="wa-phone-id" label={t('phoneNumberId')}>
        <Input id="wa-phone-id" className={input} placeholder={t('phoneNumberIdPlaceholder')} value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)} />
      </Field>
      <Field id="wa-waba-id" label={t('wabaId')}>
        <Input id="wa-waba-id" className={input} placeholder={t('wabaIdPlaceholder')} value={wabaId} onChange={(e) => setWabaId(e.target.value)} />
      </Field>
      <Field id="wa-token" label={t('accessToken')}>
        <Input
          id="wa-token"
          type="password"
          autoComplete="off"
          className={input}
          placeholder={number ? t('accessTokenKeep') : t('accessTokenPlaceholder')}
          value={accessToken}
          onChange={(e) => setAccessToken(e.target.value)}
        />
      </Field>
      <Field id="wa-pin" label={`${t('twoStepPin')} ${t('optional')}`} hint={t('pinHint')}>
        <Input id="wa-pin" inputMode="numeric" autoComplete="off" maxLength={6} className={`${input} max-w-40`} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
      </Field>

      <Disclosure title={t('webhookTitle')}>
        <p className="text-sm text-muted-foreground">{t('webhookDesc')}</p>
        <Field id="wa-webhook-url" label={t('webhookUrl')}>
          <div className="flex gap-2">
            <Input id="wa-webhook-url" readOnly value={webhookUrl} className={`${input} font-mono text-sm`} />
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t('webhookCopy')}
              onClick={() => {
                void navigator.clipboard.writeText(webhookUrl);
                toast.success(t('webhookCopied'));
              }}
            >
              <Copy className="size-4" />
            </Button>
          </div>
        </Field>
        <Field id="wa-verify-token" label={t('webhookVerifyToken')} hint={t('webhookVerifyTokenHint')}>
          <Input id="wa-verify-token" autoComplete="off" className={input} placeholder={number?.has_verify_token ? t('accessTokenKeep') : t('webhookVerifyTokenPlaceholder')} value={verifyToken} onChange={(e) => setVerifyToken(e.target.value)} />
        </Field>
      </Disclosure>

      {failure && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">
          {failure.message}
          {failure.meta && <WhatsAppMetaError meta={failure.meta} />}
        </div>
      )}
      <Button type="submit" disabled={saving}>
        {saving && <Loader2 className="size-4 animate-spin" />}
        {saving ? t('saving') : number ? t('saveDetails') : t('connectNumber')}
      </Button>
    </form>
  );
}

const STEPS = [
  { title: 'step1', lines: ['step1_1', 'step1_2', 'step1_3', 'step1_4'] },
  { title: 'step2', lines: ['step2_1', 'step2_2', 'step2_3'] },
  { title: 'step3', lines: ['step3_1', 'step3_2', 'step3_3', 'step3_4'] },
  { title: 'step4', lines: ['step4_1', 'step4_2', 'step4_3', 'step4_4', 'step4_5'] },
] as const;

/** Where to find the ids and token in Meta; only useful when connecting by hand. */
export function WhatsAppSetupSteps() {
  const t = useTranslations('Settings.whatsapp');
  return (
    <Disclosure title={t('setupInstructions')}>
      <ol className="list-inside list-decimal space-y-4 text-sm text-foreground">
        {STEPS.map((step) => (
          <li key={step.title} className="font-medium">
            {t(step.title)}
            <ul className="mt-1 list-inside list-disc space-y-1 pl-4 font-normal text-muted-foreground">
              {/* Our own strings, some with <strong> markup. */}
              {step.lines.map((line) => (
                <li key={line} dangerouslySetInnerHTML={{ __html: t.raw(line) }} />
              ))}
            </ul>
          </li>
        ))}
      </ol>
      <a
        href="https://developers.facebook.com/docs/whatsapp/cloud-api/get-started"
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1.5 text-sm text-primary hover:text-primary/80"
      >
        <ExternalLink className="size-3.5" />
        {t('metaDocs')}
      </a>
    </Disclosure>
  );
}
