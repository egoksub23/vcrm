'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/hooks/use-auth';
import { useAccountSse, type SsePayload } from '@/hooks/use-account-sse';

/** Returns the count of open knowledge gaps for the sidebar badge. */
export function useKnowledgeGapsCount(): number {
  const { user } = useAuth();
  const userId = user?.id;
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    fetch('/api/knowledge/gaps/count')
      .then((r) => r.json())
      .then(({ count: c }: { count?: number }) => {
        if (!cancelled) setCount(c ?? 0);
      })
      .catch(() => {/* ignore */});
    return () => { cancelled = true; };
  }, [userId]);

  // Increment on new gaps, decrement when resolved/dismissed via SSE
  useAccountSse(
    'knowledge_gaps',
    userId
      ? (payload: SsePayload) => {
          if (payload.eventType === 'INSERT') {
            const row = payload.new as { status?: string };
            if (row.status === 'open') setCount((n) => n + 1);
          } else if (payload.eventType === 'UPDATE') {
            const prev = payload.old as { status?: string };
            const next = payload.new as { status?: string };
            if (prev.status === 'open' && next.status !== 'open') {
              setCount((n) => Math.max(0, n - 1));
            } else if (prev.status !== 'open' && next.status === 'open') {
              setCount((n) => n + 1);
            }
          } else if (payload.eventType === 'DELETE') {
            const old = payload.old as { status?: string };
            if (old.status === 'open') setCount((n) => Math.max(0, n - 1));
          }
        }
      : undefined,
    !!userId,
  );

  return count;
}
