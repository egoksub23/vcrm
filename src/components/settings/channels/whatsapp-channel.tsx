'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useCapability } from '@/hooks/use-auth';
import type { WhatsAppConfig as WhatsAppConfigRow } from '@/types';
import { SettingsPanelHead } from '../settings-panel-head';
import { WhatsAppEmbeddedSignup } from '../whatsapp-embedded-signup';
import { WhatsAppManualForm, WhatsAppSetupSteps } from './whatsapp-manual-form';
import { WhatsAppNumberPage } from './whatsapp-number-page';
import { WhatsAppNumbersList, type WhatsAppNumber } from './whatsapp-numbers-list';

/**
 * Connect a number: Meta's sign-up first, with manual setup behind a link; or
 * manual setup straight away where this deployment has no sign-up. With
 * `number`, the same for one whose access stopped working.
 */
function AddNumber({ number, onSaved }: { number: WhatsAppConfigRow | null; onSaved: (id: string | null) => void }) {
  const t = useTranslations('Settings.whatsapp');
  const [signup, setSignup] = useState<boolean | null>(null);
  const [byHand, setByHand] = useState(false);
  return (
    <div className="max-w-2xl space-y-4">
      <h3 className="text-base font-semibold text-foreground">{number ? t('numbers.reconnect') : t('numbers.add')}</h3>
      {signup === null && <Loader2 className="size-5 animate-spin text-primary" />}
      <WhatsAppEmbeddedSignup onAvailable={setSignup} onSuccess={onSaved} />
      {signup && !byHand && (
        <Button variant="link" className="px-0" onClick={() => setByHand(true)}>{t('numbers.manual')}</Button>
      )}
      {(signup === false || byHand) && (
        <>
          <p className="text-sm text-muted-foreground">{t('apiCredentialsDesc')}</p>
          <WhatsAppManualForm number={number} onSaved={onSaved} />
          <WhatsAppSetupSteps />
        </>
      )}
    </div>
  );
}

type View = { kind: 'list' } | { kind: 'add'; number: WhatsAppConfigRow | null } | { kind: 'number'; id: string };

/** Settings → Channels → WhatsApp → Connection: the numbers, and a page for each. */
export function WhatsAppConfig() {
  const t = useTranslations('Settings.whatsapp');
  const canManage = useCapability('channels.manage');
  const [numbers, setNumbers] = useState<WhatsAppNumber[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<View>({ kind: 'list' });

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/whatsapp/numbers', { cache: 'no-store' });
      if (!res.ok) throw new Error(String(res.status));
      setNumbers((await res.json()).numbers ?? []);
      setFailed(false);
    } catch (err) {
      console.error('Failed to load WhatsApp numbers:', err);
      setFailed(true);
      toast.error(t('loadFailed'));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function showSaved(id: string | null) {
    await load();
    setView(id ? { kind: 'number', id } : { kind: 'list' });
  }

  const open = view.kind === 'number' ? numbers?.find((n) => n.id === view.id) : undefined;

  return (
    <section className="animate-in fade-in-50 duration-200">
      <SettingsPanelHead title={t('title')} description={t('description')} />
      {view.kind !== 'list' && (
        <Button
          variant="ghost"
          size="sm"
          className="mb-4 -ml-2 text-muted-foreground"
          onClick={() => {
            setView({ kind: 'list' });
            void load();
          }}
        >
          <ArrowLeft className="size-4" />
          {t('numbers.back')}
        </Button>
      )}

      {numbers === null ? (
        failed ? (
          <Button variant="outline" onClick={() => void load()}>{t('numbers.retry')}</Button>
        ) : (
          <div className="flex justify-center py-12">
            <Loader2 className="size-6 animate-spin text-primary" />
          </div>
        )
      ) : view.kind === 'add' ? (
        <AddNumber number={view.number} onSaved={(id) => void showSaved(id)} />
      ) : open ? (
        <WhatsAppNumberPage
          key={open.id}
          number={open}
          alone={numbers.length === 1}
          canManage={canManage}
          onChanged={() => void load()}
          onReconnect={(number) => setView({ kind: 'add', number })}
          onRemoved={() => void showSaved(null)}
        />
      ) : (
        <WhatsAppNumbersList
          numbers={numbers}
          canManage={canManage}
          onOpen={(id) => setView({ kind: 'number', id })}
          onAdd={() => setView({ kind: 'add', number: null })}
        />
      )}
    </section>
  );
}
