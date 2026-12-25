"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import { useAuth } from "@/hooks/use-auth";
import type { ConversationViewer } from "@/types";

const HEARTBEAT_MS = 30_000;

export function useConversationViewers(conversationId: string | null): ConversationViewer[] {
  const { user } = useAuth();
  const [viewers, setViewers] = useState<ConversationViewer[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const heartbeat = useCallback(async (id: string) => {
    try {
      await fetch(`/api/conversations/${id}/viewers`, { method: "POST" });
    } catch { /* ignore */ }
  }, []);

  const fetchViewers = useCallback(
    async (id: string) => {
      try {
        const res = await fetch(`/api/conversations/${id}/viewers`);
        if (!res.ok) return;
        const data: ConversationViewer[] = await res.json();
        setViewers(data.filter((v) => v.user_id !== user?.id));
      } catch { /* ignore */ }
    },
    [user?.id],
  );

  useEffect(() => {
    if (!conversationId) {
      setViewers([]);
      return;
    }

    heartbeat(conversationId);
    fetchViewers(conversationId);

    timerRef.current = setInterval(() => {
      heartbeat(conversationId);
      fetchViewers(conversationId);
    }, HEARTBEAT_MS);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      fetch(`/api/conversations/${conversationId}/viewers`, { method: "DELETE" }).catch(() => {});
    };
  }, [conversationId, heartbeat, fetchViewers]);

  return viewers;
}
