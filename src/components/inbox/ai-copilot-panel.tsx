"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useTranslations } from "next-intl";
import { Sparkles, RefreshCw, X, ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCapability } from "@/hooks/use-can";
import { cn } from "@/lib/utils";

interface AiCopilotPanelProps {
  conversationId: string;
  /** Whether the conversation has at least one customer message (gating). */
  hasCustomerMessages: boolean;
  /** Called when the agent clicks "Use this" — passes the draft text. */
  onUseDraft: (text: string) => void;
}

type PanelState = "idle" | "loading" | "ready" | "error" | "dismissed";

// Module-level cache: account-id → AI availability boolean.
// Avoids a request on every conversation switch when AI is not configured.
const aiAvailableCache = new Map<string, boolean>();

async function fetchDraft(conversationId: string): Promise<string | null> {
  const res = await fetch("/api/ai/draft", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversation_id: conversationId }),
  });
  if (!res.ok) {
    if (res.status === 400) {
      // Could be ai_not_configured — check the code
      const body = await res.json().catch(() => ({}));
      if (body?.code === "ai_not_configured") {
        return null; // signal "not configured" silently
      }
    }
    throw new Error(`Draft API error ${res.status}`);
  }
  const body = await res.json();
  return typeof body.draft === "string" && body.draft.trim() ? body.draft.trim() : null;
}

export function AiCopilotPanel({
  conversationId,
  hasCustomerMessages,
  onUseDraft,
}: AiCopilotPanelProps) {
  const t = useTranslations("Inbox.copilot");
  // The draft route needs ai.use. Without it the panel never asks and never shows.
  const canUseAi = useCapability("ai.use");
  const [state, setState] = useState<PanelState>("idle");
  const [draft, setDraft] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  // Track which conversation was last dismissed so opening a new one resets.
  const dismissedForRef = useRef<string | null>(null);

  const loadDraft = useCallback(async () => {
    if (!hasCustomerMessages) return;
    setState("loading");
    try {
      const text = await fetchDraft(conversationId);
      if (text === null) {
        // AI not configured — hide panel
        setState("dismissed");
        aiAvailableCache.set("global", false);
        return;
      }
      aiAvailableCache.set("global", true);
      setDraft(text);
      setState("ready");
    } catch {
      setState("error");
    }
  }, [conversationId, hasCustomerMessages]);

  useEffect(() => {
    if (!canUseAi) return;

    // Check module-level cache — if we already know AI isn't configured, skip.
    if (aiAvailableCache.get("global") === false) return;

    // If this conversation was already dismissed, don't re-trigger.
    if (dismissedForRef.current === conversationId) return;

    setState("idle");
    setDraft(null);
    setCollapsed(false);

    if (!hasCustomerMessages) return;

    // Debounce — wait 600 ms before firing so rapid switching doesn't spam.
    const timer = setTimeout(() => {
      void loadDraft();
    }, 600);

    return () => clearTimeout(timer);
  }, [canUseAi, conversationId, hasCustomerMessages, loadDraft]);

  const handleUse = () => {
    if (draft) {
      onUseDraft(draft);
      setState("dismissed");
    }
  };

  const handleDismiss = () => {
    dismissedForRef.current = conversationId;
    setState("dismissed");
  };

  const handleRegenerate = () => {
    void loadDraft();
  };

  if (!canUseAi || state === "idle" || state === "dismissed") return null;

  if (state === "loading") {
    return (
      <div className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
        <Sparkles className="h-3.5 w-3.5 shrink-0 animate-pulse text-primary" />
        <span>{t("thinking")}</span>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
        <span>{t("failed")}</span>
        <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={handleRegenerate}>
          {t("retry")}
        </Button>
      </div>
    );
  }

  // state === "ready"
  return (
    <div className="mx-3 mb-2 rounded-lg border border-primary/20 bg-primary/5">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-primary">
          <Sparkles className="h-3.5 w-3.5" />
          <span>{t("title")}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6 text-muted-foreground hover:text-foreground"
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? t("expand") : t("collapse")}
          >
            {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="h-6 w-6 text-muted-foreground hover:text-foreground"
            onClick={handleDismiss}
            title={t("dismiss")}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Draft preview */}
      {!collapsed && (
        <>
          <div className="px-3 pb-2">
            <p className={cn("text-sm text-foreground/80 leading-relaxed", "line-clamp-4")}>
              {draft}
            </p>
          </div>
          {/* Actions */}
          <div className="flex items-center gap-2 border-t border-primary/10 px-3 py-2">
            <Button
              size="sm"
              className="h-7 px-3 text-xs"
              onClick={handleUse}
            >
              {t("use")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={handleRegenerate}
            >
              <RefreshCw className="mr-1 h-3 w-3" />
              {t("regenerate")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
