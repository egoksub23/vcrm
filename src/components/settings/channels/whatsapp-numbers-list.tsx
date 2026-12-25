'use client';

import { useEffect, useState } from 'react';
import { ChevronRight, Phone, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { numberStatus, type NumberHealth, type NumberState, type NumberStatus } from '@/lib/whatsapp/number-status';

export type WhatsAppNumber = NumberState & {
  id: string;
  phone_number_id: string;
  display_name: string | null;
  phone_number: string | null;
  is_primary: boolean;
};

const DOT: Record<NumberStatus, string> = {
  live: 'bg-emerald-500',
  connected: 'bg-emerald-500',
  attention: 'bg-amber-500',
  paused: 'bg-muted-foreground',
};

/** A number's state as a coloured dot and a word. */
export function NumberStatusLabel({ number, health = null }: { number: NumberState; health?: NumberHealth | null }) {
  const t = useTranslations('Settings.whatsapp.numbers');
  const status = numberStatus(number, health);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" data-status={status}>
      <span className={cn('size-2 rounded-full', DOT[status])} aria-hidden />
      {t(`status.${status}`)}
    </span>
  );
}

/** Ask Meta about each number, so one whose access has since stopped does not read as live. */
function useNumbersHealth(numbers: WhatsAppNumber[]) {
  const [health, setHealth] = useState<Record<string, NumberHealth>>({});
  const ids = numbers.map((n) => n.id).join(',');
  useEffect(() => {
    let active = true;
    for (const id of ids ? ids.split(',') : []) {
      fetch(`/api/whatsapp/config?id=${id}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((state: NumberHealth | null) => {
          if (active && state) setHealth((all) => ({ ...all, [id]: state }));
        })
        .catch(() => {}); // the saved state stays on screen
    }
    return () => {
      active = false;
    };
  }, [ids]);
  return health;
}

/** The connected numbers, one row each; a row opens that number's page. */
export function WhatsAppNumbersList({
  numbers,
  canManage,
  onOpen,
  onAdd,
}: {
  numbers: WhatsAppNumber[];
  canManage: boolean;
  onOpen: (id: string) => void;
  onAdd: () => void;
}) {
  const t = useTranslations('Settings.whatsapp.numbers');

  const health = useNumbersHealth(numbers);

  const add = canManage && (
    <Button onClick={onAdd}>
      <Plus className="size-4" />
      {t('add')}
    </Button>
  );

  if (numbers.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border p-10 text-center">
        <Phone className="size-6 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium text-foreground">{t('emptyTitle')}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t('emptyDescription')}</p>
        </div>
        {add}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {numbers.map((n) => {
          const name = n.display_name || n.phone_number || n.phone_number_id;
          return (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => onOpen(n.id)}
                className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">{name}</span>
                    {n.is_primary && numbers.length > 1 && <Badge variant="secondary">{t('primary')}</Badge>}
                  </span>
                  {n.phone_number && n.phone_number !== name && (
                    <span className="block text-xs text-muted-foreground">{n.phone_number}</span>
                  )}
                </span>
                <NumberStatusLabel number={n} health={health[n.id]} />
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {add}
    </div>
  );
}
