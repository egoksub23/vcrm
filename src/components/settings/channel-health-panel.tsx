'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, CheckCircle2, AlertTriangle, XCircle, Clock } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CHANNEL_ICONS } from '@/components/inbox/channel-icons';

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
  const rate = errorRate(row);
  if (row.total_24h === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
        <Clock className="size-3" />
        No activity
      </span>
    );
  }
  if (rate === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-500">
        <CheckCircle2 className="size-3" />
        Healthy
      </span>
    );
  }
  if (rate < 0.1) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-500">
        <AlertTriangle className="size-3" />
        {Math.round(rate * 100)}% errors
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[11px] text-destructive">
      <XCircle className="size-3" />
      {Math.round(rate * 100)}% errors
    </span>
  );
}

const CHANNEL_DISPLAY: Record<string, string> = {
  whatsapp: 'WhatsApp',
  telegram: 'Telegram',
  line: 'LINE',
  messenger: 'Messenger',
  instagram: 'Instagram',
  email: 'Email',
  gmail: 'Gmail',
  tiktok: 'TikTok',
  vircle_chat: 'Vircle Chat',
};

export function ChannelHealthPanel() {
  const [channels, setChannels] = useState<ChannelHealth[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/account/channels/health');
      const data = await res.json().catch(() => ({}));
      setChannels(data.channels ?? []);
      setLastRefreshed(new Date());
    } catch {
      // ignore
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
          <h3 className="text-sm font-semibold text-foreground">Channel Health</h3>
          <p className="text-xs text-muted-foreground">
            Webhook events in the last 24 hours · auto-refreshes every minute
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
          {lastRefreshed
            ? `Refreshed ${formatDistanceToNow(lastRefreshed, { addSuffix: true })}`
            : 'Refresh'}
        </Button>
      </div>

      {!loading && channels.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center">
          <p className="text-sm font-medium text-foreground">No webhook activity yet</p>
          <p className="mt-1 text-xs text-muted-foreground">
            Once your channels receive messages, health data will appear here.
          </p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {loading && channels.length === 0
            ? Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-24 animate-pulse rounded-xl border border-border bg-muted" />
              ))
            : channels.map((row) => {
                const Icon =
                  row.channel in CHANNEL_ICONS
                    ? CHANNEL_ICONS[row.channel as keyof typeof CHANNEL_ICONS]
                    : null;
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
                          {CHANNEL_DISPLAY[row.channel] ?? row.channel}
                        </span>
                      </div>
                      <HealthBadge row={row} />
                    </div>
                    <div className="flex gap-4 text-xs text-muted-foreground">
                      <span>
                        <span className="font-semibold tabular-nums text-foreground">{row.total_24h}</span> events
                      </span>
                      {row.errors_24h > 0 && (
                        <span>
                          <span className="font-semibold tabular-nums text-destructive">{row.errors_24h}</span> errors
                        </span>
                      )}
                    </div>
                    {row.last_event_at && (
                      <p className="text-[11px] text-muted-foreground">
                        Last: {formatDistanceToNow(new Date(row.last_event_at), { addSuffix: true })}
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
