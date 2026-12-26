'use client';

import { useCallback, useEffect, useState } from 'react';
import { BarChart3, Languages, Loader2, PlugZap, Settings2, Sparkles, Star } from 'lucide-react';
import { toast } from 'sonner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { SettingsPanelHead } from './settings-panel-head';
import { AiConfig } from './ai-config';
import { AiConnections } from '@/components/agents/ai-connections';
import { AiPlayground } from '@/components/agents/ai-playground';
import { AiUsageCard } from '@/components/agents/ai-usage';
import { useCapability } from '@/hooks/use-auth';

type Tab = 'setup' | 'connections' | 'playground' | 'triage' | 'language' | 'csat' | 'usage';

interface AiFlags {
  triage_enabled: boolean
  reply_in_customer_language: boolean
}

interface CsatConfig {
  csat_enabled: boolean
  csat_message: string
  csat_scale: number
}

export function AiSettingsPanel() {
  const canEdit = useCapability('ai.configure');

  const [activeTab, setActiveTab] = useState<Tab>('setup');

  const [flags, setFlags] = useState<AiFlags>({
    triage_enabled: false,
    reply_in_customer_language: true,
  });
  const [csat, setCsat] = useState<CsatConfig>({
    csat_enabled: false,
    csat_message: 'How would you rate your support experience?',
    csat_scale: 5,
  });
  const [loading, setLoading] = useState(true);
  const [savingFlags, setSavingFlags] = useState(false);
  const [savingCsat, setSavingCsat] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [aiRes, wsRes] = await Promise.all([
        fetch('/api/ai/behavior'),
        fetch('/api/workspace/csat'),
      ]);
      if (aiRes.ok) {
        const data = await aiRes.json();
        setFlags({
          triage_enabled: data.triage_enabled ?? false,
          reply_in_customer_language: data.reply_in_customer_language ?? true,
        });
      }
      if (wsRes.ok) {
        const data = await wsRes.json();
        setCsat({
          csat_enabled: data.csat_enabled ?? false,
          csat_message: data.csat_message ?? 'How would you rate your support experience?',
          csat_scale: data.csat_scale ?? 5,
        });
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const saveFlags = async () => {
    setSavingFlags(true);
    try {
      const res = await fetch('/api/ai/behavior', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(flags),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? 'Failed to save');
        return;
      }
      toast.success('AI settings saved');
    } finally {
      setSavingFlags(false);
    }
  };

  const saveCsat = async () => {
    setSavingCsat(true);
    try {
      const res = await fetch('/api/workspace/csat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(csat),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? 'Failed to save');
        return;
      }
      toast.success('CSAT settings saved');
    } finally {
      setSavingCsat(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground py-8">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading…</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <SettingsPanelHead
        title="Halo AI"
        description="Configure and manage Halo AI across your workspace."
      />

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as Tab)}>
        <TabsList>
          <TabsTrigger value="setup">
            <Settings2 className="mr-1.5 h-3.5 w-3.5" />
            Setup
          </TabsTrigger>
          {canEdit && (
            <TabsTrigger value="connections">
              <PlugZap className="mr-1.5 h-3.5 w-3.5" />
              Connections
            </TabsTrigger>
          )}
          <TabsTrigger value="playground">
            <Sparkles className="mr-1.5 h-3.5 w-3.5" />
            Playground
          </TabsTrigger>
          <TabsTrigger value="triage">
            <Sparkles className="mr-1.5 h-3.5 w-3.5" />
            Triage
          </TabsTrigger>
          <TabsTrigger value="language">
            <Languages className="mr-1.5 h-3.5 w-3.5" />
            Language
          </TabsTrigger>
          <TabsTrigger value="csat">
            <Star className="mr-1.5 h-3.5 w-3.5" />
            CSAT
          </TabsTrigger>
          {canEdit && (
            <TabsTrigger value="usage">
              <BarChart3 className="mr-1.5 h-3.5 w-3.5" />
              Usage
            </TabsTrigger>
          )}
        </TabsList>

        {/* ── Setup ── */}
        <TabsContent value="setup" className="mt-4">
          <AiConfig />
        </TabsContent>

        {/* ── Connections ── */}
        {canEdit && (
          <TabsContent value="connections" className="mt-4">
            <AiConnections onGoToSetup={() => setActiveTab('setup')} />
          </TabsContent>
        )}

        {/* ── Playground ── */}
        <TabsContent value="playground" className="mt-4">
          <AiPlayground onGoToSetup={() => setActiveTab('setup')} />
        </TabsContent>

        {/* ── Triage ── */}
        <TabsContent value="triage" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>AI triage</CardTitle>
              <CardDescription>
                When a new conversation arrives, the AI automatically suggests the best team
                to handle it and applies relevant labels — based on the customer&apos;s first message.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <Label htmlFor="triage-switch" className="text-sm font-medium">
                    Enable AI triage
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Auto-assigns team and labels on each new inbound conversation.
                  </p>
                </div>
                <Switch
                  id="triage-switch"
                  checked={flags.triage_enabled}
                  onCheckedChange={(v) => setFlags((f) => ({ ...f, triage_enabled: v }))}
                  disabled={!canEdit}
                />
              </div>

              {canEdit && (
                <Button onClick={saveFlags} disabled={savingFlags} size="sm">
                  {savingFlags && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  Save
                </Button>
              )}
            </CardContent>
          </Card>

          <Card className="border-dashed bg-muted/30">
            <CardContent className="pt-6">
              <p className="text-sm text-muted-foreground">
                Triage uses the AI connection you have configured for the{' '}
                <strong>auto_label</strong> task. Set that up in the{' '}
                <button
                  type="button"
                  className="underline underline-offset-2 font-medium"
                  onClick={() => setActiveTab('connections')}
                >
                  Connections
                </button>{' '}
                tab.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Language ── */}
        <TabsContent value="language" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Reply language</CardTitle>
              <CardDescription>
                Control whether AI replies follow the customer&apos;s language or stick to your
                workspace language.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <Label htmlFor="lang-switch" className="text-sm font-medium">
                    Match customer&apos;s language
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    When on, the AI replies in the same language the customer writes in.
                    When off, it always replies in your workspace language.
                  </p>
                </div>
                <Switch
                  id="lang-switch"
                  checked={flags.reply_in_customer_language}
                  onCheckedChange={(v) =>
                    setFlags((f) => ({ ...f, reply_in_customer_language: v }))
                  }
                  disabled={!canEdit}
                />
              </div>

              {canEdit && (
                <Button onClick={saveFlags} disabled={savingFlags} size="sm">
                  {savingFlags && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  Save
                </Button>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── CSAT ── */}
        <TabsContent value="csat" className="mt-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Customer satisfaction (CSAT)</CardTitle>
              <CardDescription>
                Send a short satisfaction survey to customers when a conversation is closed.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <Label htmlFor="csat-switch" className="text-sm font-medium">
                    Enable CSAT surveys
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    A rating request is sent when an agent closes a conversation.
                  </p>
                </div>
                <Switch
                  id="csat-switch"
                  checked={csat.csat_enabled}
                  onCheckedChange={(v) => setCsat((c) => ({ ...c, csat_enabled: v }))}
                  disabled={!canEdit}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="csat-message" className="text-sm">Survey message</Label>
                <Textarea
                  id="csat-message"
                  value={csat.csat_message}
                  onChange={(e) => setCsat((c) => ({ ...c, csat_message: e.target.value }))}
                  placeholder="How would you rate your support experience?"
                  rows={2}
                  disabled={!canEdit}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="csat-scale" className="text-sm">
                  Rating scale (max score)
                </Label>
                <Input
                  id="csat-scale"
                  type="number"
                  min={3}
                  max={10}
                  value={csat.csat_scale}
                  onChange={(e) =>
                    setCsat((c) => ({
                      ...c,
                      csat_scale: Math.min(10, Math.max(3, Number(e.target.value) || 5)),
                    }))
                  }
                  className="w-24"
                  disabled={!canEdit}
                />
                <p className="text-xs text-muted-foreground">
                  Customers rate from 1 to {csat.csat_scale}.
                </p>
              </div>

              {canEdit && (
                <Button onClick={saveCsat} disabled={savingCsat} size="sm">
                  {savingCsat && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  Save
                </Button>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ── Usage ── */}
        {canEdit && (
          <TabsContent value="usage" className="mt-4">
            <AiUsageCard />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
}
