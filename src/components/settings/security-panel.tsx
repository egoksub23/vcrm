'use client';

import { useState, useEffect, useCallback } from 'react';
import { Shield, Smartphone, Loader2, CheckCircle, XCircle, QrCode } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { SettingsPanelHead } from './settings-panel-head';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useSession } from 'next-auth/react';
import Image from 'next/image';

// ── Types ──────────────────────────────────────────────────────────────────

interface MfaStatus { hasTotp: boolean }
interface WorkspaceMfaConfig {
  mfa_required: boolean;
  allow_totp: boolean;
  otp_ttl_seconds: number;
  remember_device_days: number;
}

// ── Main panel ────────────────────────────────────────────────────────────

export function SecurityPanel() {
  return (
    <div className="space-y-6">
      <SettingsPanelHead
        title="Security"
        description="Manage two-step verification and workspace sign-in policy."
      />

      <Tabs defaultValue="2fa">
        <TabsList>
          <TabsTrigger value="2fa">
            <Shield className="mr-1.5 h-3.5 w-3.5" />
            Two-step verification
          </TabsTrigger>
          <TabsTrigger value="policy">
            <Smartphone className="mr-1.5 h-3.5 w-3.5" />
            Sign-in policy
          </TabsTrigger>
        </TabsList>

        <TabsContent value="2fa" className="mt-6">
          <TwoFactorTab />
        </TabsContent>

        <TabsContent value="policy" className="mt-6">
          <PolicyTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── Two-factor tab ────────────────────────────────────────────────────────

type TotpStep = 'idle' | 'scanning' | 'confirming';

function TwoFactorTab() {
  const { data: session } = useSession();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [step, setStep] = useState<TotpStep>('idle');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  const loadStatus = useCallback(async () => {
    const res = await fetch('/api/auth/mfa/status');
    if (res.ok) setStatus(await res.json() as MfaStatus);
  }, []);

  useEffect(() => { loadStatus(); }, [loadStatus]);

  async function startSetup() {
    setError(null);
    setSaving(true);
    try {
      const res = await fetch('/api/auth/mfa/totp/setup');
      if (!res.ok) { setError('Failed to start setup.'); return; }
      const data = await res.json() as { qrDataUrl: string; secret: string };
      setQrDataUrl(data.qrDataUrl);
      setSecret(data.secret);
      setStep('scanning');
    } finally {
      setSaving(false);
    }
  }

  async function confirmSetup() {
    if (!confirmCode || confirmCode.length !== 6) return;
    setError(null);
    setSaving(true);
    try {
      const res = await fetch('/api/auth/mfa/totp/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: confirmCode }),
      });
      const data = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || !data.success) { setError(data.error ?? 'Code did not match.'); return; }
      setStep('idle');
      setConfirmCode('');
      await loadStatus();
    } finally {
      setSaving(false);
    }
  }

  async function removeTotp() {
    setError(null);
    setRemoving(true);
    try {
      const res = await fetch('/api/auth/mfa/totp', { method: 'DELETE' });
      if (!res.ok) { setError('Failed to remove authenticator.'); return; }
      await loadStatus();
    } finally {
      setRemoving(false);
    }
  }

  if (!status) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>;

  return (
    <div className="space-y-6 max-w-lg">
      {/* Email code — always available */}
      <div className="rounded-lg border border-border p-4 space-y-1">
        <div className="flex items-center justify-between">
          <div>
            <p className="font-medium text-sm">Email code</p>
            <p className="text-xs text-muted-foreground mt-0.5">A 6-digit code sent to {session?.user?.email ?? 'your email'} after every sign-in.</p>
          </div>
          <CheckCircle className="h-5 w-5 text-green-500 shrink-0" />
        </div>
      </div>

      {/* Authenticator app */}
      <div className="rounded-lg border border-border p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="font-medium text-sm">Authenticator app</p>
            <p className="text-xs text-muted-foreground mt-0.5">Use Google Authenticator or Microsoft Authenticator instead of waiting for an email.</p>
          </div>
          {status.hasTotp
            ? <CheckCircle className="h-5 w-5 text-green-500 shrink-0" />
            : <XCircle className="h-5 w-5 text-muted-foreground shrink-0" />}
        </div>

        {error && (
          <p className="text-sm text-red-400">{error}</p>
        )}

        {step === 'idle' && !status.hasTotp && (
          <Button size="sm" onClick={startSetup} disabled={saving}>
            {saving ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <QrCode className="mr-2 h-3.5 w-3.5" />}
            Set up authenticator app
          </Button>
        )}

        {step === 'scanning' && (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              1. Install Google Authenticator or Microsoft Authenticator on your phone.<br />
              2. Tap <strong>+</strong> → <strong>Scan a QR code</strong> and point your camera at the code below.
            </p>
            {qrDataUrl && (
              <div className="flex flex-col items-start gap-3">
                <Image src={qrDataUrl} alt="TOTP QR code" width={180} height={180} className="rounded-lg border border-border" />
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer hover:text-foreground">Can&apos;t scan? Enter manually</summary>
                  <code className="mt-2 block break-all rounded bg-muted px-2 py-1 font-mono text-xs">{secret}</code>
                </details>
              </div>
            )}
            <Button size="sm" onClick={() => setStep('confirming')}>
              I have the app — continue
            </Button>
          </div>
        )}

        {step === 'confirming' && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Open the authenticator app and type the 6-digit code for Halo.</p>
            <div className="flex gap-2">
              <Input
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder="000000"
                value={confirmCode}
                onChange={(e) => setConfirmCode(e.target.value.replace(/\D/g, ''))}
                className="max-w-[140px] font-mono text-center tracking-widest"
              />
              <Button size="sm" onClick={confirmSetup} disabled={saving || confirmCode.length !== 6}>
                {saving && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                Confirm and turn on
              </Button>
            </div>
          </div>
        )}

        {status.hasTotp && step === 'idle' && (
          <Button size="sm" variant="outline" onClick={removeTotp} disabled={removing}>
            {removing && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
            Remove authenticator app
          </Button>
        )}
      </div>
    </div>
  );
}

// ── Policy tab (workspace admin) ──────────────────────────────────────────

function PolicyTab() {
  const [config, setConfig] = useState<WorkspaceMfaConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    fetch('/api/account/mfa')
      .then((r) => r.json())
      .then((d) => setConfig(d as WorkspaceMfaConfig))
      .catch(() => null);
  }, []);

  async function saveConfig(patch: Partial<WorkspaceMfaConfig>) {
    if (!config) return;
    const next = { ...config, ...patch };
    setConfig(next);
    setSaving(true);
    setSaved(false);
    try {
      await fetch('/api/account/mfa', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } finally {
      setSaving(false);
    }
  }

  if (!config) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>;

  return (
    <div className="space-y-6 max-w-lg">
      <div className="rounded-lg border border-border divide-y divide-border">
        {/* Require two-step verification */}
        <div className="flex items-center justify-between p-4">
          <div>
            <p className="font-medium text-sm">Require two-step verification</p>
            <p className="text-xs text-muted-foreground mt-0.5">All team members must pass a second check on every sign-in.</p>
          </div>
          <Switch
            checked={config.mfa_required}
            onCheckedChange={(v) => saveConfig({ mfa_required: v })}
            disabled={saving}
          />
        </div>

        {/* Allow authenticator app */}
        <div className="flex items-center justify-between p-4">
          <div>
            <p className="font-medium text-sm">Allow authenticator app</p>
            <p className="text-xs text-muted-foreground mt-0.5">Members can use Google/Microsoft Authenticator instead of email codes.</p>
          </div>
          <Switch
            checked={config.allow_totp}
            onCheckedChange={(v) => saveConfig({ allow_totp: v })}
            disabled={saving}
          />
        </div>

        {/* Remember device days */}
        <div className="flex items-center justify-between p-4">
          <div>
            <p className="font-medium text-sm">Remember trusted devices for</p>
            <p className="text-xs text-muted-foreground mt-0.5">Days before the second check is required again on a trusted computer.</p>
          </div>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              min={1}
              max={90}
              value={config.remember_device_days}
              onChange={(e) => setConfig({ ...config, remember_device_days: Number(e.target.value) })}
              onBlur={() => saveConfig({ remember_device_days: config.remember_device_days })}
              className="w-20 text-center"
              disabled={saving}
            />
            <Label className="text-sm text-muted-foreground">days</Label>
          </div>
        </div>
      </div>

      {saved && (
        <p className="text-sm text-green-500 flex items-center gap-1.5">
          <CheckCircle className="h-4 w-4" /> Saved
        </p>
      )}

      <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-amber-400">
        <strong>Before turning on required two-step:</strong> notify your team a few days ahead and confirm all email addresses are correct. No one is locked out — members without the app get a code by email.
      </div>
    </div>
  );
}
