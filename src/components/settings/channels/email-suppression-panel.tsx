'use client';

import { useCallback, useEffect, useState } from 'react';
import { Ban, Loader2, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface SuppressionRule {
  id: string;
  pattern: string;
  pattern_type: 'email' | 'domain' | 'wildcard';
  mode: 'hard' | 'soft';
  reason: string | null;
  added_from: 'settings' | 'inbox' | null;
  added_from_description: string | null;
  created_at: string;
}

const API = '/api/account/email-suppression';

export function EmailSuppressionPanel({ disabled = false }: { disabled?: boolean }) {
  const [rules, setRules] = useState<SuppressionRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  const [pattern, setPattern] = useState('');
  const [patternType, setPatternType] = useState<'email' | 'domain' | 'wildcard'>('email');
  const [mode, setMode] = useState<'hard' | 'soft'>('soft');
  const [reason, setReason] = useState('');

  const fetchRules = useCallback(async () => {
    try {
      const res = await fetch(API);
      if (res.ok) {
        const data = await res.json();
        setRules(data.rules ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchRules(); }, [fetchRules]);

  async function handleAdd() {
    if (!pattern.trim()) return;
    setSaving(true);
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pattern: pattern.trim(), pattern_type: patternType, mode, reason: reason.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to add rule');
        return;
      }
      setRules((prev) => [data.rule, ...prev]);
      toast.success('Suppression rule added');
      setOpen(false);
      setPattern('');
      setReason('');
      setMode('soft');
      setPatternType('email');
    } catch {
      toast.error('Failed to add rule');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    setDeleting(id);
    try {
      const res = await fetch(`${API}/${id}`, { method: 'DELETE' });
      if (!res.ok) { toast.error('Failed to remove rule'); return; }
      setRules((prev) => prev.filter((r) => r.id !== id));
      toast.success('Rule removed');
    } catch {
      toast.error('Failed to remove rule');
    } finally {
      setDeleting(null);
    }
  }

  const patternPlaceholder =
    patternType === 'email' ? 'noreply@example.com'
    : patternType === 'domain' ? 'example.com'
    : '*.example.com';

  return (
    <Card className="mt-6">
      <CardHeader className="flex flex-row items-center justify-between pb-3">
        <div className="flex items-center gap-2">
          <Ban className="size-4 text-muted-foreground" />
          <CardTitle className="text-sm font-medium">Suppressed Senders</CardTitle>
        </div>
        {!disabled && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button size="sm" variant="outline">
                <Plus className="size-4" />
                Add rule
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Suppress a sender</DialogTitle>
                <DialogDescription>
                  Emails from this sender will be suppressed. Hard rules never create
                  a conversation; soft rules create one but keep it closed.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-2">
                <div className="grid gap-1.5">
                  <Label>Match by</Label>
                  <Select value={patternType} onValueChange={(v) => setPatternType(v as typeof patternType)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="email">Exact email address</SelectItem>
                      <SelectItem value="domain">Domain (e.g. example.com)</SelectItem>
                      <SelectItem value="wildcard">Wildcard domain (e.g. *.example.com)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label>Pattern</Label>
                  <Input
                    value={pattern}
                    onChange={(e) => setPattern(e.target.value)}
                    placeholder={patternPlaceholder}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Mode</Label>
                  <Select value={mode} onValueChange={(v) => setMode(v as typeof mode)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="soft">Soft — close conversation immediately</SelectItem>
                      <SelectItem value="hard">Hard — never create a conversation</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label>Reason (optional)</Label>
                  <Input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. Automated system notifications"
                  />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
                <Button onClick={handleAdd} disabled={!pattern.trim() || saving}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  Add rule
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : rules.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground py-4">
            No suppression rules yet. Add one to hide emails from specific senders.
          </p>
        ) : (
          <div className="divide-y">
            {rules.map((rule) => (
              <div key={rule.id} className="flex items-center justify-between gap-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-mono truncate">{rule.pattern}</span>
                    <Badge variant="outline" className="shrink-0 text-xs">
                      {rule.pattern_type}
                    </Badge>
                    <Badge
                      variant={rule.mode === 'hard' ? 'destructive' : 'secondary'}
                      className="shrink-0 text-xs"
                    >
                      {rule.mode}
                    </Badge>
                  </div>
                  {rule.added_from === 'inbox' && (
                    <Badge variant="outline" className="shrink-0 text-xs text-sky-600 border-sky-400">
                      from inbox
                    </Badge>
                  )}
                  {(rule.reason || rule.added_from_description) && (
                    <p className="mt-0.5 text-xs text-muted-foreground truncate">
                      {rule.reason || rule.added_from_description}
                    </p>
                  )}
                </div>
                {!disabled && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => handleDelete(rule.id)}
                    disabled={deleting === rule.id}
                  >
                    {deleting === rule.id
                      ? <Loader2 className="size-4 animate-spin" />
                      : <Trash2 className="size-4" />
                    }
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
