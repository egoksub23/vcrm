'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Bot, CheckCircle2, Copy, Loader2, PlugZap, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useAuth } from '@/hooks/use-auth';
import { useCapability } from '@/hooks/use-can';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SettingsPanelHead } from '../settings-panel-head';
import { ChannelEnabledSwitch } from './channel-enabled-switch';

const BASE = '/api/account/channels/telegram'

interface ConnectionState {
  connected: boolean
  enabled: boolean
  botUsername: string | null
  webhookUrl: string
}

async function readJson<T>(res: Response): Promise<T & { error?: string }> {
  return (await res.json().catch(() => ({}))) as T & { error?: string }
}

export function TelegramChannel() {
  const t = useTranslations('Settings.channels.telegram');
  const { user, accountId, loading: authLoading, profileLoading } = useAuth();
  const canManage = useCapability('channels.manage');

  const [state, setState] = useState<ConnectionState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [botToken, setBotToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const loadedAccountIdRef = useRef<string | null>(null);

  const fetchState = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await fetch(BASE);
      if (!res.ok) { setLoadFailed(true); return; }
      const data = await readJson<ConnectionState>(res);
      setState(data);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading || profileLoading) return;
    if (!user || !accountId || !canManage) { setLoading(false); return; }
    if (loadedAccountIdRef.current === accountId) return;
    loadedAccountIdRef.current = accountId;
    void fetchState();
  }, [authLoading, profileLoading, user, accountId, canManage, fetchState]);

  async function handleConnect() {
    if (!botToken.trim()) { toast.error(t('tokenRequired')); return; }
    setSaving(true);
    try {
      const res = await fetch(BASE, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ botToken }),
      });
      const data = await readJson<ConnectionState>(res);
      if (!res.ok) { toast.error(data.error || t('connectFailed')); return; }
      setState(data);
      setBotToken('');
      toast.success(t('connected'));
    } catch {
      toast.error(t('connectFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    try {
      const res = await fetch(BASE, { method: 'DELETE' });
      if (!res.ok) { const d = await readJson<{error?: string}>(res); toast.error(d.error || t('disconnectFailed')); return; }
      setState(null);
      toast.success(t('disconnected'));
    } catch {
      toast.error(t('disconnectFailed'));
    } finally {
      setDisconnecting(false);
    }
  }

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  if (!canManage) {
    return (
      <p className="text-sm text-muted-foreground">{t('needsPermission')}</p>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        <span className="text-sm">{t('loading')}</span>
      </div>
    );
  }

  if (loadFailed) {
    return (
      <div className="flex items-center gap-2 py-4 text-sm text-destructive">
        <XCircle className="size-4 shrink-0" />
        {t('loadFailed')}
        <Button variant="ghost" size="sm" onClick={() => void fetchState()}>{t('retry')}</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SettingsPanelHead
        title={t('title')}
        description={t('description')}
        action={
          state?.connected ? (
            <ChannelEnabledSwitch
              enabled={state.enabled}
              onChange={(v) => setState((s) => s ? { ...s, enabled: v } : s)}
              patchUrl={BASE}
              disabled={!canManage}
              idPrefix="telegram"
            />
          ) : null
        }
      />

      {/* Connection status */}
      {state?.connected ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="size-4 text-green-600" />
              {t('connectedTitle')}
            </CardTitle>
            {state.botUsername ? (
              <CardDescription>@{state.botUsername}</CardDescription>
            ) : null}
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-muted-foreground">{t('webhookUrlLabel')}</Label>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded bg-muted px-3 py-2 text-xs break-all">{state.webhookUrl}</code>
                <Button variant="outline" size="icon" onClick={() => void copyToClipboard(state.webhookUrl)}>
                  <Copy className="size-3.5" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t('webhookAutoSet')}</p>
            </div>

            <Button
              variant="outline"
              size="sm"
              className="text-destructive hover:bg-destructive/10"
              onClick={() => void handleDisconnect()}
              disabled={disconnecting}
            >
              {disconnecting ? <Loader2 className="size-4 animate-spin" /> : null}
              {t('disconnect')}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Bot className="size-4" />
              {t('connectTitle')}
            </CardTitle>
            <CardDescription>{t('connectDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="telegram-bot-token">{t('tokenLabel')}</Label>
              <Input
                id="telegram-bot-token"
                value={botToken}
                onChange={(e) => setBotToken(e.target.value)}
                placeholder="123456789:ABC-DEF1234ghIkl-zyx57W2v1u123ew11"
                autoComplete="off"
                type="password"
              />
              <p className="text-xs text-muted-foreground">{t('tokenHint')}</p>
            </div>

            <Button onClick={() => void handleConnect()} disabled={saving || !botToken.trim()}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
              {t('connectButton')}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Setup instructions */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('howToTitle')}</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal pl-4 space-y-2 text-sm text-muted-foreground">
            <li>{t('step1')}</li>
            <li>{t('step2')}</li>
            <li>{t('step3')}</li>
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
