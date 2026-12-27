'use client';

import { useCallback, useEffect, useState } from 'react';
import { GitBranch, Loader2, Plus, Trash2, ToggleLeft, ToggleRight } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface RoutingRule {
  id: string;
  name: string;
  condition_prompt: string;
  team_id: string | null;
  tag_ids: string[];
  priority: number;
  is_active: boolean;
  created_at: string;
}

interface Team {
  id: string;
  name: string;
}

interface Tag {
  id: string;
  name: string;
}

const API = '/api/account/email-routing-rules';

export function EmailRoutingPanel({ disabled = false }: { disabled?: boolean }) {
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [conditionPrompt, setConditionPrompt] = useState('');
  const [teamId, setTeamId] = useState<string>('none');
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);

  const fetchAll = useCallback(async () => {
    try {
      const [rulesRes, teamsRes, tagsRes] = await Promise.all([
        fetch(API),
        fetch('/api/account/teams'),
        fetch('/api/account/tags'),
      ]);
      if (rulesRes.ok) {
        const data = await rulesRes.json();
        setRules(data.rules ?? []);
      }
      if (teamsRes.ok) {
        const data = await teamsRes.json();
        setTeams(data.teams ?? []);
      }
      if (tagsRes.ok) {
        const data = await tagsRes.json();
        setTags((data.tags ?? []).filter((t: Tag & { is_active?: boolean }) => t.is_active !== false));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  async function handleAdd() {
    if (!name.trim() || !conditionPrompt.trim()) return;
    setSaving(true);
    try {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          condition_prompt: conditionPrompt.trim(),
          team_id: teamId === 'none' ? null : teamId,
          tag_ids: selectedTagIds,
          priority: rules.length,
        }),
      });
      const data = await res.json();
      if (!res.ok) { toast.error(data.error ?? 'Failed to add rule'); return; }
      setRules((prev) => [...prev, data.rule]);
      toast.success('Routing rule added');
      setOpen(false);
      setName('');
      setConditionPrompt('');
      setTeamId('none');
      setSelectedTagIds([]);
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

  async function handleToggle(rule: RoutingRule) {
    setToggling(rule.id);
    try {
      const res = await fetch(`${API}/${rule.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: !rule.is_active }),
      });
      if (!res.ok) { toast.error('Failed to update rule'); return; }
      setRules((prev) => prev.map((r) => r.id === rule.id ? { ...r, is_active: !r.is_active } : r));
    } catch {
      toast.error('Failed to update rule');
    } finally {
      setToggling(null);
    }
  }

  function toggleTag(tagId: string) {
    setSelectedTagIds((prev) =>
      prev.includes(tagId) ? prev.filter((id) => id !== tagId) : [...prev, tagId],
    );
  }

  const teamName = (id: string | null) => teams.find((t) => t.id === id)?.name ?? null;
  const tagName = (id: string) => tags.find((t) => t.id === id)?.name ?? id;

  return (
    <Card className="mt-6">
      <CardHeader className="flex flex-row items-center justify-between pb-3">
        <div className="flex items-center gap-2">
          <GitBranch className="size-4 text-muted-foreground" />
          <CardTitle className="text-sm font-medium">AI Routing Rules</CardTitle>
        </div>
        {!disabled && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button size="sm" variant="outline">
                <Plus className="size-4" />
                Add rule
              </Button>
            </DialogTrigger>
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>Add routing rule</DialogTitle>
                <DialogDescription>
                  Incoming emails are tested against this condition using AI. The first
                  matching rule assigns a team and labels automatically.
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-4 py-2">
                <div className="grid gap-1.5">
                  <Label>Rule name</Label>
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="KYC document submissions"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Condition</Label>
                  <Textarea
                    value={conditionPrompt}
                    onChange={(e) => setConditionPrompt(e.target.value)}
                    placeholder="Is this email a KYC or identity verification document submission?"
                    rows={3}
                  />
                  <p className="text-xs text-muted-foreground">
                    The AI answers yes or no. Write it as a yes/no question about the email content.
                  </p>
                </div>
                <div className="grid gap-1.5">
                  <Label>Assign to team</Label>
                  <Select value={teamId} onValueChange={setTeamId}>
                    <SelectTrigger>
                      <SelectValue placeholder="No team" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No team</SelectItem>
                      {teams.map((t) => (
                        <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {tags.length > 0 && (
                  <div className="grid gap-1.5">
                    <Label>Add labels</Label>
                    <div className="flex flex-wrap gap-1.5">
                      {tags.map((t) => (
                        <Badge
                          key={t.id}
                          variant={selectedTagIds.includes(t.id) ? 'default' : 'outline'}
                          className="cursor-pointer select-none"
                          onClick={() => toggleTag(t.id)}
                        >
                          {t.name}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
                <Button onClick={handleAdd} disabled={saving || !name.trim() || !conditionPrompt.trim()}>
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
          <div className="flex justify-center py-4">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : rules.length === 0 ? (
          <p className="text-sm text-muted-foreground py-2">
            No routing rules yet. Add one to automatically assign teams and labels to incoming emails.
          </p>
        ) : (
          <div className="divide-y">
            {rules.map((rule) => (
              <div key={rule.id} className="flex items-start justify-between gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-sm font-medium ${!rule.is_active ? 'text-muted-foreground line-through' : ''}`}>
                      {rule.name}
                    </span>
                    {!rule.is_active && <Badge variant="outline" className="text-xs">Paused</Badge>}
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{rule.condition_prompt}</p>
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {rule.team_id && teamName(rule.team_id) && (
                      <Badge variant="secondary" className="text-xs">→ {teamName(rule.team_id)}</Badge>
                    )}
                    {rule.tag_ids.map((id) => (
                      <Badge key={id} variant="outline" className="text-xs">{tagName(id)}</Badge>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-7"
                    disabled={disabled || toggling === rule.id}
                    onClick={() => handleToggle(rule)}
                    title={rule.is_active ? 'Pause rule' : 'Enable rule'}
                  >
                    {toggling === rule.id
                      ? <Loader2 className="size-3.5 animate-spin" />
                      : rule.is_active
                        ? <ToggleRight className="size-3.5 text-primary" />
                        : <ToggleLeft className="size-3.5 text-muted-foreground" />
                    }
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-7 text-destructive hover:text-destructive"
                    disabled={disabled || deleting === rule.id}
                    onClick={() => handleDelete(rule.id)}
                  >
                    {deleting === rule.id
                      ? <Loader2 className="size-3.5 animate-spin" />
                      : <Trash2 className="size-3.5" />
                    }
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
