'use client';

import { useCallback, useEffect, useState, type ComponentType, type SVGProps } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, XCircle, Clock } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CHANNEL_ICONS } from '@/components/inbox/channel-icons';
import { PROVIDER_ICONS } from '@/components/comments/provider-icons';

// TikTok only brings comments, so its icon lives with the comment providers.
const ICONS: Record<string, ComponentType<SVGProps<SVGSVGElement>> | undefined> = {
  ...CHANNEL_ICONS,
  tiktok: PROVIDER_ICONS.tiktok,
};

interface ChannelHealth {
  channel: string;
  total_24h: number;
  errors_24h: number;
  last_event_at: string | null;
}

function errorRate(row: ChannelHealth): number {
  if (row.total_24h === 0) return 0;
  return row.errors_24h / row.total_24h;
}

function HealthBadge({ row }: { row: ChannelHealth }) {
  const t = useTranslations('Settings.channels.health');
  const rate = errorRate(row);
  // Rounded up: a few failures among thousands must not read "0% errors".
  const percent = Math.ceil(rate * 100);
  if (row.total_24h === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
        <Clock className="size-3" />
        {t('noActivity')}
      </span>
    );
  }
  if (rate === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-500">
        <CheckCircle2 className="size-3" />
        {t('healthy')}
      </span>
    );
  }
  if (rate < 0.1) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-500">
        <AlertTriangle className="size-3" />
        {t('errorRate', { percent })}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[11px] text-destructive">
      <XCircle className="size-3" />
      {t('errorRate', { percent })}
    </span>
  );
}

export function ChannelHealthPanel() {
  const t = useTranslations('Settings.channels');
  const format = useFormatter();
  const [channels, setChannels] = useState<ChannelHealth[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/account/channels/health');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data.channels)) throw new Error('unexpected answer');
      setChannels(data.channels);
      setFailed(false);
    } catch {
      // Not the same as "no activity": say so, and keep the last figures.
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const interval = setInterval(() => void load(), 60_000);
    return () => clearInterval(interval);
  }, [load]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-foreground">{t('health.title')}</h3>
          <p className="text-xs text-muted-foreground">
            {t('health.description')}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
          className="gap-1.5 text-xs text-muted-foreground"
        >
          <RefreshCw className={cn('size-3', loading && 'animate-spin')} />
          {t('health.refresh')}
        </Button>
      </div>

      {failed && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div>
            <p className="text-sm font-medium text-foreground">{t('health.loadFailedTitle')}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {channels.length > 0 ? t('health.loadFailedStale') : t('health.loadFailedDescription')}
            </p>
          </div>
        </div>
      )}

      {failed && channels.length === 0 ? null : !loading && channels.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <p className="text-sm font-medium text-foreground">{t('health.emptyTitle')}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('health.emptyDescription')}
          </p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {loading && channels.length === 0
            ? Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-24 animate-pulse rounded-xl border border-border bg-muted" />
              ))
            : channels.map((row) => {
                const Icon = ICONS[row.channel];
                return (
                  <div
                    key={row.channel}
                    className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        {Icon ? (
                          <Icon className="size-4 shrink-0 text-muted-foreground" />
                        ) : null}
                        <span className="text-sm font-medium text-foreground">
                          {t.has(`names.${row.channel}` as never) ? t(`names.${row.channel}` as never) : row.channel}
                        </span>
                      </div>
                      <HealthBadge row={row} />
                    </div>
                    <div className="flex gap-4 text-xs text-muted-foreground">
                      <span>
                        {t('health.events', { count: row.total_24h })}
                      </span>
                      {row.errors_24h > 0 && (
                        <span className="text-destructive">
                          {t('health.errors', { count: row.errors_24h })}
                        </span>
                      )}
                    </div>
                    {row.last_event_at && (
                      <p className="text-[11px] text-muted-foreground">
                        {t('health.last', { time: format.relativeTime(new Date(row.last_event_at), new Date()) })}
                      </p>
                    )}
                  </div>
                );
              })}
        </div>
      )}
    </div>
  );
}
