'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { numberProblem, type NumberHealth } from '@/lib/whatsapp/number-status';
import type { WhatsAppConfig } from '@/types';
import { ChannelEnabledSwitch } from './channel-enabled-switch';
import { WhatsAppAppSecretCard } from './whatsapp-app-secret-card';
import { Disclosure, WhatsAppManualForm } from './whatsapp-manual-form';
import { WhatsAppMetaError } from './whatsapp-meta-error';
import { NumberStatusLabel, type WhatsAppNumber } from './whatsapp-numbers-list';

/** Register the number at Meta with its two-step PIN. */
function PinForm({ busy, onRegister }: { busy: boolean; onRegister: (pin: string) => void }) {
  const t = useTranslations('Settings.whatsapp');
  const [pin, setPin] = useState('');
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        onRegister(pin);
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="wa-fix-pin" className="text-muted-foreground">{t('twoStepPin')}</Label>
        <Input id="wa-fix-pin" inputMode="numeric" autoComplete="off" maxLength={6} className="w-44" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
      </div>
      <Button type="submit" disabled={busy || pin.length !== 6}>
        {busy && <Loader2 className="size-4 animate-spin" />}
        {t('numbers.register')}
      </Button>
    </form>
  );
}

/** One number: is it working, what to fix, and the few settings it has. */
export function WhatsAppNumberPage({
  number,
  alone,
  canManage,
  onChanged,
  onReconnect,
  onRemoved,
}: {
  number: WhatsAppNumber;
  /** The workspace has no other number, so "primary" means nothing. */
  alone: boolean;
  canManage: boolean;
  /** Something the list shows may have changed. */
  onChanged: () => void;
  onReconnect: (config: WhatsAppConfig) => void;
  onRemoved: () => void;
}) {
  const t = useTranslations('Settings.whatsapp');
  const [config, setConfig] = useState<WhatsAppConfig | null>(null);
  const [health, setHealth] = useState<NumberHealth | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const id = number.id;

  const check = useCallback(async () => {
    setChecking(true);
    const read = async (url: string) => {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      return res.json();
    };
    try {
      const [row, state] = await Promise.all([
        read(`/api/whatsapp/config/settings?id=${id}`),
        read(`/api/whatsapp/config?id=${id}`).catch(() => ({ connected: false, reason: 'unknown' })),
      ]);
      setConfig(row.config);
      setHealth(state);
      return row.config as WhatsAppConfig | null;
    } catch (err) {
      console.error('Failed to load the WhatsApp number:', err);
      toast.error(t('loadFailed'));
      return null;
    } finally {
      setChecking(false);
    }
  }, [id, t]);

  useEffect(() => {
    void check();
  }, [check]);

  /** Save the stored details again: this registers (with a PIN) and subscribes the account. */
  async function saveAgain(pin: string | null) {
    if (!config) return;
    setBusy(true);
    try {
      const res = await fetch('/api/whatsapp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config_id: id, phone_number_id: config.phone_number_id, waba_id: config.waba_id || null, pin }),
      });
      const data = await res.json().catch(() => ({}));
      const error = !res.ok ? data.error || t('saveFailed') : data.registration_error;
      if (error) toast.error(error, { duration: 12000 });
      else toast.success(t('saved'));
      await check();
      onChanged();
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function toggleAttachments(next: boolean) {
    if (!config) return;
    setConfig({ ...config, mirror_inbound_media: next });
    setBusy(true);
    try {
      const res = await fetch(`/api/whatsapp/config/settings?id=${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mirror_inbound_media: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setConfig((c) => c && { ...c, mirror_inbound_media: !next });
      toast.error(t('mirrorInboundSaveFailed'));
    } finally {
      setBusy(false);
    }
  }

  const name = number.display_name || number.phone_number || number.phone_number_id;

  async function change(method: 'PATCH' | 'DELETE', failed: string) {
    setBusy(true);
    try {
      const res = await fetch(`/api/whatsapp/numbers${method === 'DELETE' ? `?id=${id}` : ''}`, {
        method,
        ...(method === 'PATCH' ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) } : {}),
      });
      if (res.ok) return true;
      toast.error(failed);
    } catch {
      toast.error(failed);
    } finally {
      setBusy(false);
    }
    return false;
  }

  async function makePrimary() {
    if (await change('PATCH', t('numbers.primaryFailed'))) onChanged();
  }

  async function remove() {
    if (!confirm(t('numbers.removeConfirm', { name }))) return;
    if (!(await change('DELETE', t('numbers.removeFailed')))) return;
    toast.success(t('numbers.removed'));
    onRemoved();
  }

  if (!config) {
    return checking ? (
      <div className="flex justify-center py-12">
        <Loader2 className="size-6 animate-spin text-primary" />
      </div>
    ) : (
      <Button variant="outline" onClick={() => void check()}>{t('numbers.check')}</Button>
    );
  }

  const problem = numberProblem(config, health);
  const card = 'rounded-xl border border-border bg-card p-4';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold text-foreground">
            {name}
            {number.is_primary && !alone && <Badge variant="secondary">{t('numbers.primary')}</Badge>}
          </h3>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
            {number.phone_number && number.phone_number !== name && <span>{number.phone_number}</span>}
            <NumberStatusLabel number={config} health={health} />
          </p>
        </div>
        <ChannelEnabledSwitch
          enabled={config.enabled !== false}
          onChange={(enabled) => {
            setConfig((c) => c && { ...c, enabled });
            onChanged();
          }}
          patchUrl={`/api/whatsapp/config?id=${id}`}
          disabled={!canManage}
          idPrefix="whatsapp"
        />
      </div>

      <div className={card} data-problem={problem ?? 'none'}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 basis-64 items-start gap-2">
            {checking ? (
              <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" />
            ) : problem ? (
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-500" />
            ) : (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-500" />
            )}
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {checking ? t('numbers.checking') : t(`numbers.problem.${problem ?? 'none'}`)}
              </p>
              {!checking && (
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {problem === 'access'
                    ? health?.message
                    : problem === 'registration'
                      ? config.last_registration_error || t('numbers.fix.registration')
                      : t(`numbers.fix.${problem ?? (config.registered_at ? 'none' : 'elsewhere')}`)}
                </p>
              )}
              {!checking && problem === 'access' && health?.meta && <WhatsAppMetaError meta={health.meta} />}
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => void check()} disabled={checking || busy}>
            <RefreshCw className="size-3.5" />
            {t('numbers.check')}
          </Button>
        </div>
        {!checking && canManage && (
          <div className="pl-6">
            {problem === 'access' && <Button className="mt-3" onClick={() => onReconnect(config)}>{t('numbers.reconnect')}</Button>}
            {problem === 'subscription' && (
              <Button className="mt-3" disabled={busy} onClick={() => void saveAgain(null)}>{t('numbers.subscribe')}</Button>
            )}
            {(problem === 'registration' || (!problem && !config.registered_at)) && (
              <PinForm busy={busy} onRegister={(pin) => void saveAgain(pin)} />
            )}
          </div>
        )}
      </div>

      <div className={`${card} flex items-center justify-between gap-4`}>
        <div>
          <Label htmlFor="wa-mirror" className="text-sm font-medium text-foreground">{t('mirrorInbound')}</Label>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {config.mirror_inbound_media === false ? t('mirrorInboundOffWarning') : t('mirrorInboundDesc')}
          </p>
        </div>
        <Switch id="wa-mirror" checked={config.mirror_inbound_media !== false} onCheckedChange={(v) => void toggleAttachments(v)} disabled={!canManage || busy} />
      </div>

      {canManage && !alone && !number.is_primary && (
        <div className={`${card} flex items-center justify-between gap-4`}>
          <p className="text-sm text-muted-foreground">{t('numbers.primaryHint')}</p>
          <Button variant="outline" disabled={busy} onClick={() => void makePrimary()}>{t('numbers.makePrimary')}</Button>
        </div>
      )}

      {canManage && (
        <>
          <Disclosure title={t('numbers.advanced')}>
            <p className="text-sm text-muted-foreground">{t('numbers.advancedHint')}</p>
            <WhatsAppManualForm
              // Start again from the stored values after each save.
              key={`${config.phone_number_id}:${config.waba_id}:${config.registered_at}`}
              number={config}
              onSaved={() => {
                void check();
                onChanged();
              }}
            />
            <WhatsAppAppSecretCard numberId={id} />
          </Disclosure>
          <Button variant="outline" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => void remove()}>
            {t('numbers.remove')}
          </Button>
        </>
      )}
    </div>
  );
}
