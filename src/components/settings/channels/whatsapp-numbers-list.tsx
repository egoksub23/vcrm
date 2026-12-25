'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Loader2,
  Trash2,
  Star,
  Phone,
  Plus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useCapability } from '@/hooks/use-auth';

type WhatsAppNumber = {
  id: string;
  phone_number_id: string;
  waba_id: string | null;
  display_name: string | null;
  phone_number: string | null;
  is_primary: boolean;
  status: 'connected' | 'disconnected';
  enabled: boolean;
  registered_at: string | null;
  connected_at: string | null;
  last_registration_error: string | null;
};

type Props = {
  /** Called when the user wants to edit a specific number */
  onEdit: (id: string) => void;
  /** Called when the user wants to add a new number */
  onAdd: () => void;
  /** Called after a number was removed */
  onRemoved: (id: string) => void;
  /** Ref bump to trigger a list refresh from the parent */
  refreshKey?: number;
};

export function WhatsAppNumbersList({ onEdit, onAdd, onRemoved, refreshKey }: Props) {
  const canManage = useCapability('channels.manage');
  const [numbers, setNumbers] = useState<WhatsAppNumber[]>([]);
  const [loading, setLoading] = useState(true);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [promotingId, setPromotingId] = useState<string | null>(null);

  const fetchNumbers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/whatsapp/numbers');
      const json = await res.json();
      if (res.ok) setNumbers(json.numbers ?? []);
    } catch (err) {
      console.error('Failed to load WhatsApp numbers:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchNumbers(); }, [fetchNumbers, refreshKey]);

  async function handleRemove(num: WhatsAppNumber) {
    if (!confirm(`Remove ${num.display_name || num.phone_number || num.phone_number_id} from this workspace?`)) return;
    setRemovingId(num.id);
    try {
      const res = await fetch(`/api/whatsapp/numbers?id=${num.id}`, { method: 'DELETE' });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        toast.error(j.error || 'Failed to remove number');
        return;
      }
      toast.success('Number removed');
      onRemoved(num.id);
      await fetchNumbers();
    } finally {
      setRemovingId(null);
    }
  }

  async function handleSetPrimary(num: WhatsAppNumber) {
    if (num.is_primary) return;
    setPromotingId(num.id);
    try {
      const res = await fetch('/api/whatsapp/numbers', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: num.id }),
      });
      if (!res.ok) {
        toast.error('Failed to set primary');
        return;
      }
      await fetchNumbers();
    } finally {
      setPromotingId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground py-3">
        <Loader2 className="size-4 animate-spin" />
        Loading connected numbers…
      </div>
    );
  }

  if (numbers.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6 text-center space-y-3">
        <div className="flex justify-center">
          <div className="rounded-full bg-muted p-3">
            <Phone className="size-6 text-muted-foreground" />
          </div>
        </div>
        <div>
          <p className="text-sm font-medium text-foreground">No numbers connected yet</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            Connect a WhatsApp Business number to start receiving messages.
          </p>
        </div>
        {canManage && (
          <Button size="sm" onClick={onAdd} className="mt-1">
            <Plus className="size-4" />
            Connect a Number
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        {numbers.map((num) => {
          const isConnected = num.status === 'connected';
          const isRegistered = Boolean(num.registered_at);
          const displayLabel = num.display_name || num.phone_number || num.phone_number_id;

          return (
            <div
              key={num.id}
              className="flex items-center gap-3 rounded-lg border border-border bg-card/60 px-4 py-3"
            >
              {/* Status dot */}
              <div className="shrink-0">
                {isConnected && isRegistered ? (
                  <CheckCircle2 className="size-4 text-emerald-400" />
                ) : isConnected ? (
                  <AlertTriangle className="size-4 text-amber-400" />
                ) : (
                  <XCircle className="size-4 text-red-400" />
                )}
              </div>

              {/* Number info */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-foreground truncate">
                    {displayLabel}
                  </span>
                  {num.is_primary && (
                    <Badge
                      variant="secondary"
                      className="text-[10px] px-1.5 py-0 bg-primary/10 text-primary border-primary/20"
                    >
                      Primary
                    </Badge>
                  )}
                  {!num.enabled && (
                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                      Disabled
                    </Badge>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                  {num.phone_number && num.display_name && (
                    <span className="text-xs text-muted-foreground">{num.phone_number}</span>
                  )}
                  {num.phone_number_id !== displayLabel && (
                    <span className="text-xs text-muted-foreground font-mono">
                      ID: {num.phone_number_id}
                    </span>
                  )}
                  <span className="text-xs text-muted-foreground">
                    {isConnected && isRegistered
                      ? 'Live — receiving messages'
                      : isConnected
                        ? 'Connected but not registered'
                        : num.last_registration_error || 'Disconnected'}
                  </span>
                </div>
              </div>

              {/* Actions */}
              {canManage && (
                <div className="flex items-center gap-1 shrink-0">
                  {!num.is_primary && numbers.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7 text-muted-foreground hover:text-foreground"
                      title="Set as primary"
                      disabled={!!promotingId}
                      onClick={() => handleSetPrimary(num)}
                    >
                      {promotingId === num.id ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Star className="size-3.5" />
                      )}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => onEdit(num.id)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7 text-muted-foreground hover:text-red-400"
                    title="Remove number"
                    disabled={removingId === num.id}
                    onClick={() => handleRemove(num)}
                  >
                    {removingId === num.id ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="size-3.5" />
                    )}
                  </Button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Add another number */}
      {canManage && (
        <Button
          variant="outline"
          size="sm"
          onClick={onAdd}
          className="border-dashed border-border text-muted-foreground hover:text-foreground w-full"
        >
          <Plus className="size-4" />
          Add Another Number
        </Button>
      )}
    </div>
  );
}
