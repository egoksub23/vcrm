'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';

import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { BackupAsk, BackupOverview, BackupSettings } from '@/lib/platform/backups';
import { isBusy } from '@/lib/platform/backups';
import { BackupsView } from './backups-view';

const IDLE_MS = 60_000;
const BUSY_MS = 4_000;

/** Settings > Platform > Backups: loads, saves and asks. What it looks like is in backups-view.tsx. */
export function BackupsPanel() {
  const t = useTranslations('Backups');
  const [data, setData] = useState<BackupOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirm, setConfirm] = useState<{ ask: BackupAsk; title: string; body: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/platform/backups', { cache: 'no-store' });
      if (!res.ok) throw new Error();
      setData((await res.json()) as BackupOverview);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  const busy = data ? isBusy(data.requests) : false;
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount
    void load();
    const timer = setInterval(() => void load(), busy ? BUSY_MS : IDLE_MS);
    return () => clearInterval(timer);
  }, [load, busy]);

  const send = async (method: 'POST' | 'PATCH', body: unknown, done: string): Promise<boolean> => {
    setSending(true);
    try {
      const res = await fetch('/api/platform/backups', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        toast.error(res.status === 409 ? t('alreadyAsked') : t('requestFailed'));
        return false;
      }
      toast.success(done);
      return true;
    } catch {
      toast.error(t('requestFailed'));
      return false;
    } finally {
      setSending(false);
      await load();
    }
  };

  const ask = (what: BackupAsk) => {
    // Removing cannot be undone, so it is asked twice. A backup or a check changes nothing.
    if (what.kind === 'remove') {
      setConfirm({ ask: what, title: t('removeTitle'), body: t('removeBody') });
    } else if (what.kind === 'keep_newest') {
      const gone = Math.max(0, (data?.snapshots.length ?? 0) - what.keep_count);
      setConfirm({ ask: what, title: t('removeOlderTitle', { count: gone }), body: t('removeOlderBody', { keep: what.keep_count }) });
    } else {
      void send('POST', what, t('asked'));
    }
  };

  const save = (s: Pick<BackupSettings, 'run_at' | 'keep_days' | 'alerts_enabled'>) => send('PATCH', s, t('saved'));

  if (!data) {
    return (
      <div>
        <SettingsPanelHead title={t('title')} description={t('description')} />
        {failed ? (
          <div role="alert" className="space-y-3 rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            <p>{t('loadFailed')}</p>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              {t('tryAgain')}
            </Button>
          </div>
        ) : (
          <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label={t('loading')} />
        )}
      </div>
    );
  }

  return (
    <>
      <BackupsView data={data} sending={sending} stale={failed} onAsk={ask} onSave={save} />
      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm?.title}</DialogTitle>
            <DialogDescription>{confirm?.body}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>
              {t('cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const what = confirm?.ask;
                setConfirm(null);
                if (what) void send('POST', what, t('asked'));
              }}
            >
              {t('remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
