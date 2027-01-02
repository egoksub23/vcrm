"use client";

import { useCallback, useEffect, useState } from "react";
import type { StoredLayout } from "@/lib/tickets/form-layout";

/** The saved layouts of the New ticket form (migration 270). If they cannot be read, the original form is used. */
export function useTicketForm(enabled = true): {
  layouts: StoredLayout[];
  loading: boolean;
  failed: boolean;
  reload: () => Promise<void>;
} {
  const [layouts, setLayouts] = useState<StoredLayout[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/account/ticket-form");
      if (!res.ok) throw new Error(`status ${res.status}`);
      const { layouts: data } = (await res.json()) as { layouts?: StoredLayout[] };
      setLayouts(data ?? []);
      setFailed(false);
    } catch (err) {
      console.error("[useTicketForm] fetch error:", err);
      setFailed(true);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload();
  }, [enabled, reload]);

  return { layouts, loading, failed, reload };
}
