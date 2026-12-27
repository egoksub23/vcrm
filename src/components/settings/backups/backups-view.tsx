'use client';

import { useState, type ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { DatabaseBackup, Loader2, TriangleAlert } from 'lucide-react';

import { SettingsPanelHead } from '@/components/settings/settings-panel-head';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  isAgentQuiet,
  isOverdue,
  KEEP_DAYS_OPTIONS,
  KEEP_NEWEST_OPTIONS,
  lastRequest,
  type BackupAsk,
  type BackupOverview,
  type BackupRequest,
  type BackupSettings,
  type BackupSnapshot,
} from '@/lib/platform/backups';

const SELECT = 'h-9 rounded-md border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary';

function Tile({ label, value, tone }: { label: string; value: ReactNode; tone?: 'bad' }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-lg font-semibold ${tone === 'bad' ? 'text-destructive' : 'text-foreground'}`}>{value}</p>
    </div>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-foreground">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
      <p className="min-w-0 break-words">{children}</p>
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <Card className="border-border bg-card">
      <CardContent className="space-y-4 px-5 py-1">
        <div>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
          {description ? <p className="mt-1 text-xs text-muted-foreground">{description}</p> : null}
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

function SettingsForm({
  settings,
  emailReady,
  sending,
  onSave,
}: {
  settings: BackupSettings;
  emailReady: boolean;
  sending: boolean;
  onSave: (s: Pick<BackupSettings, 'run_at' | 'keep_days' | 'alerts_enabled'>) => void;
}) {
  const t = useTranslations('Backups');
  const [runAt, setRunAt] = useState(settings.run_at);
  const [keep, setKeep] = useState(settings.keep_days);
  const [alerts, setAlerts] = useState(settings.alerts_enabled);
  const changed = runAt !== settings.run_at || keep !== settings.keep_days || alerts !== settings.alerts_enabled;
  const options = [...new Set<number>([...KEEP_DAYS_OPTIONS, settings.keep_days])].sort((a, b) => a - b);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ run_at: runAt, keep_days: keep, alerts_enabled: alerts });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="backup-time">{t('timeLabel')}</Label>
          <Input id="backup-time" type="time" required value={runAt} onChange={(e) => setRunAt(e.target.value)} className="w-36" />
          <p className="text-xs text-muted-foreground">
            {settings.timezone === 'Asia/Kuala_Lumpur' ? t('malaysiaTime') : settings.timezone}
          </p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="backup-keep">{t('keepLabel')}</Label>
          <select id="backup-keep" className={SELECT} value={keep} onChange={(e) => setKeep(Number(e.target.value))}>
            {options.map((d) => (
              <option key={d} value={d}>
                {t('days', { count: d })}
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">{t('keepHint')}</p>
        </div>
      </div>
      <div className="flex items-start gap-3">
        <Switch id="backup-alerts" checked={alerts} onCheckedChange={setAlerts} />
        <div>
          <Label htmlFor="backup-alerts">{t('alertsLabel')}</Label>
          <p className="mt-1 text-xs text-muted-foreground">{emailReady ? t('alertsHint') : t('alertsNoEmail')}</p>
        </div>
      </div>
      <Button type="submit" size="sm" disabled={!changed || sending}>
        {t('save')}
      </Button>
    </form>
  );
}

export function BackupsView({
  data,
  sending,
  stale,
  onAsk,
  onSave,
  now,
}: {
  data: BackupOverview;
  /** A request is on its way to the server. */
  sending: boolean;
  /** The last refresh failed, so what is shown may be old. */
  stale: boolean;
  onAsk: (ask: BackupAsk) => void;
  onSave: (s: Pick<BackupSettings, 'run_at' | 'keep_days' | 'alerts_enabled'>) => void;
  /** For tests. */
  now?: number;
}) {
  const t = useTranslations('Backups');
  const f = useFormatter();
  const [keepNewest, setKeepNewest] = useState<number>(KEEP_NEWEST_OPTIONS[1]);

  const { settings, snapshots, requests, workspaces } = data;
  const when = (iso: string) => f.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short', timeZone: settings.timezone });
  const open = (kind: BackupRequest['kind'], snapshot?: string) =>
    requests.some((r) => (r.status === 'queued' || r.status === 'running') && r.kind === kind && (!snapshot || r.snapshot_id === snapshot));

  const newest = snapshots[0];
  const lastRun = lastRequest(requests, ['scheduled', 'manual']);
  const lastCheck = lastRequest(requests, ['check']);
  const quiet = isAgentQuiet(data, now);
  const overdue = isOverdue(snapshots, now);

  const about = (s: BackupSnapshot) =>
    s.facts
      ? t('holds', { workspaces: s.facts.workspaces ?? 0, contacts: s.facts.contacts ?? 0, messages: s.facts.messages ?? 0 })
      : t('holdsUnknown');

  return (
    <div className="space-y-5">
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          <Button size="sm" disabled={sending || open('manual')} onClick={() => onAsk({ kind: 'manual' })}>
            {open('manual') ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : <DatabaseBackup className="mr-2 size-4" aria-hidden />}
            {open('manual') ? t('backingUp') : t('backUpNow')}
          </Button>
        }
      />

      {stale ? <Notice>{t('stale')}</Notice> : null}
      {quiet ? <Notice>{settings.agent_seen_at ? t('agentQuiet', { when: when(settings.agent_seen_at) }) : t('agentNever')}</Notice> : null}
      {overdue ? <Notice>{t('overdue', { when: when(newest.taken_at) })}</Notice> : null}
      {lastRun?.status === 'failed' ? <Notice>{t('lastFailed', { reason: lastRun.message ?? '' })}</Notice> : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Tile label={t('lastBackup')} value={newest ? when(newest.taken_at) : t('none')} tone={!newest || overdue ? 'bad' : undefined} />
        <Tile
          label={t('restoreCheck')}
          value={lastCheck ? (lastCheck.status === 'ok' ? t('passedOn', { when: when(lastCheck.finished_at ?? lastCheck.requested_at) }) : t('checkFailed')) : t('notChecked')}
          tone={lastCheck?.status === 'failed' ? 'bad' : undefined}
        />
        <Tile label={t('kept')} value={f.number(snapshots.length)} />
        <Tile label={t('space')} value={settings.store_mb === null ? '-' : t('mb', { mb: f.number(settings.store_mb) })} />
      </div>

      <Section title={t('settingsTitle')}>
        <SettingsForm
          key={`${settings.run_at}-${settings.keep_days}-${settings.alerts_enabled}`}
          settings={settings}
          emailReady={data.email_ready}
          sending={sending}
          onSave={onSave}
        />
      </Section>

      <Section title={t('storedTitle')} description={t('storedDesc')}>
        {snapshots.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noBackups')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {snapshots.map((s, i) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                    {when(s.taken_at)}
                    {s.kind ? <Badge variant="outline">{t(`kind_${s.kind}`)}</Badge> : null}
                    {s.check_ok === true ? <Badge variant="secondary">{t('checked')}</Badge> : null}
                    {s.check_ok === false ? <Badge variant="destructive">{t('checkFailed')}</Badge> : null}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{about(s)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={sending || open('check', s.id)}
                    aria-label={t('checkThis', { when: when(s.taken_at) })}
                    onClick={() => onAsk({ kind: 'check', snapshot_id: s.id })}
                  >
                    {open('check', s.id) ? t('checking') : t('check')}
                  </Button>
                  {i === 0 ? (
                    <span className="text-xs text-muted-foreground">{t('alwaysKept')}</span>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={sending || open('remove', s.id)}
                      aria-label={t('removeThis', { when: when(s.taken_at) })}
                      onClick={() => onAsk({ kind: 'remove', snapshot_id: s.id })}
                    >
                      {open('remove', s.id) ? t('removing') : t('remove')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {snapshots.length > KEEP_NEWEST_OPTIONS[0] ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
            <Label htmlFor="backup-newest">{t('keepNewest')}</Label>
            <select id="backup-newest" className={SELECT} value={keepNewest} onChange={(e) => setKeepNewest(Number(e.target.value))}>
              {KEEP_NEWEST_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="outline"
              disabled={sending || open('keep_newest') || snapshots.length <= keepNewest}
              onClick={() => onAsk({ kind: 'keep_newest', keep_count: keepNewest })}
            >
              {open('keep_newest') ? t('removing') : t('removeOlder')}
            </Button>
          </div>
        ) : null}
      </Section>

      <Section title={t('workspacesTitle')} description={t('workspacesDesc')}>
        <ul className="divide-y divide-border">
          {workspaces.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
              <span className="font-medium text-foreground">{w.name}</span>
              <span className="text-xs text-muted-foreground">
                {w.newest ? t('inBackups', { count: w.backups, newest: when(w.newest) }) : t('inNone')}
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section title={t('activityTitle')}>
        {requests.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('noActivity')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {requests.map((r) => (
              <li key={r.id} className="py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-foreground">{t(`did_${r.kind}`, { count: r.keep_count ?? 0 })}</span>
                  <Badge variant={r.status === 'failed' ? 'destructive' : r.status === 'ok' ? 'secondary' : 'outline'}>{t(`status_${r.status}`)}</Badge>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {when(r.finished_at ?? r.requested_at)}
                  {r.requested_by ? ` · ${r.requested_by}` : ''}
                </p>
                {r.status === 'failed' && r.message ? <p className="mt-1 text-xs break-words text-destructive">{r.message}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
