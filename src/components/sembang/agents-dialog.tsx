"use client";

// Outside AI agents in a private channel (migration 269): add one for a member, create its key (owner only), turn it off.

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Copy, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SembangMember } from "@/types";

interface Agent {
  id: string;
  name: string;
  ownerUserId: string;
  ownerName: string;
  isMine: boolean;
  hasKey: boolean;
  keyExpiresAt: string | null;
  lastSeenAt: string | null;
  ownerInChannel: boolean;
}

interface AgentsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channelId: string;
  members: SembangMember[] | null;
}

const ERRORS = ["name_taken", "bad_name", "bad_owner", "not_private", "not_owner", "forbidden", "bad_limit"] as const;

export function AgentsDialog({ open, onOpenChange, channelId, members }: AgentsDialogProps) {
  const t = useTranslations("Sembang.agents");
  const base = `/api/sembang/channels/${channelId}/agents`;

  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [canManage, setCanManage] = useState(false);
  // Agent messages in a row before a person has to write, as saved and as typed.
  const [runLimit, setRunLimit] = useState(20);
  const [limitText, setLimitText] = useState("20");
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<{ agent: string; key: string } | null>(null);
  const [confirmOff, setConfirmOff] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(base, { cache: "no-store" });
    if (!res.ok) {
      toast.error(t("failed"));
      return;
    }
    const data = (await res.json()) as { agents: Agent[]; canManage: boolean; runLimit: number };
    setAgents(data.agents);
    setCanManage(data.canManage);
    setRunLimit(data.runLimit);
    setLimitText(String(data.runLimit));
  }, [base, t]);

  useEffect(() => {
    // The key is shown once: closing the dialog forgets it.
    setNewKey(null);
    setConfirmOff(null);
    setName("");
    setOwner("");
    if (open) void load();
    else setAgents(null);
  }, [open, load]);

  async function call(id: string, url: string, init: RequestInit): Promise<Record<string, unknown> | null> {
    setBusy(id);
    try {
      const res = await fetch(url, init);
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        const code = ERRORS.find((c) => c === data.code);
        toast.error(code ? t(`errors.${code}`) : t("failed"));
        return null;
      }
      return data;
    } catch {
      toast.error(t("failed"));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const done = await call("add", base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, ownerUserId: owner }),
    });
    if (!done) return;
    setName("");
    setOwner("");
    await load();
  }

  const typedLimit = Number(limitText);
  const limitReady = Number.isInteger(typedLimit) && typedLimit >= 1 && typedLimit <= 50 && typedLimit !== runLimit;

  async function saveLimit(e: React.FormEvent) {
    e.preventDefault();
    if (!limitReady) return;
    const done = await call("limit", base, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runLimit: typedLimit }),
    });
    if (!done) return;
    setRunLimit(typedLimit);
    toast.success(t("runLimitSaved"));
  }

  async function createKey(agent: Agent) {
    const done = await call(agent.id, `${base}/${agent.id}/key`, { method: "POST" });
    if (!done) return;
    setNewKey({ agent: agent.name, key: done.key as string });
    await load();
  }

  async function turnOff(agent: Agent) {
    const done = await call(agent.id, `${base}/${agent.id}`, { method: "DELETE" });
    setConfirmOff(null);
    if (!done) return;
    if (newKey?.agent === agent.name) setNewKey(null);
    await load();
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("copied"));
    } catch {
      toast.error(t("copyFailed"));
    }
  }

  const endpoint = typeof window === "undefined" ? "" : `${window.location.origin}/api/sembang/agent/mcp`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {t("description")} {t("mentionHint")}
          </DialogDescription>
        </DialogHeader>

        {agents === null ? (
          <Loader2 className="mx-auto h-5 w-5 animate-spin text-muted-foreground" />
        ) : (
          <div className="space-y-4">
            {agents.length === 0 && <p className="text-sm text-muted-foreground">{t("empty")}</p>}
            <ul className="space-y-2">
              {agents.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">{a.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {t("ownedBy", { name: a.ownerName })}
                      {" · "}
                      {!a.ownerInChannel
                        ? t("ownerLeft")
                        : !a.hasKey
                          ? t("noKey")
                          : a.keyExpiresAt && new Date(a.keyExpiresAt) < new Date()
                            ? t("expired")
                            : a.lastSeenAt
                              ? t("lastSeen", { time: format(new Date(a.lastSeenAt), "d MMM HH:mm") })
                              : t("notSeen")}
                    </p>
                  </div>
                  {a.isMine && (
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => createKey(a)}>
                      {busy === a.id && <Loader2 className="h-3 w-3 animate-spin" />}
                      {a.hasKey ? t("newKey") : t("createKey")}
                    </Button>
                  )}
                  {(canManage || a.isMine) && (
                    <Button
                      size="sm"
                      variant={confirmOff === a.id ? "destructive" : "ghost"}
                      disabled={busy !== null}
                      onClick={() => (confirmOff === a.id ? turnOff(a) : setConfirmOff(a.id))}
                    >
                      {confirmOff === a.id ? t("confirmTurnOff") : t("turnOff")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>

            {newKey && (
              <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3">
                <p className="text-sm font-semibold text-foreground">{t("keyTitle", { name: newKey.agent })}</p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 rounded bg-muted px-2 py-1 text-xs break-all text-foreground">{newKey.key}</code>
                  <Button size="sm" variant="outline" onClick={() => copy(newKey.key)}>
                    <Copy className="h-3.5 w-3.5" />
                    {t("copy")}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t("keyWarning")}</p>
              </div>
            )}

            {agents.some((a) => a.isMine) && (
              <div className="space-y-2 rounded-lg border border-border p-3 text-xs text-muted-foreground">
                <p className="text-sm font-semibold text-foreground">{t("connectTitle")}</p>
                <a
                  href="/api/sembang/agent/extension"
                  download
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t("download")}
                </a>
                <p>{t("connectExtension")}</p>
                <p>{t("connectOther")}</p>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 rounded bg-muted px-2 py-1 break-all text-foreground">{endpoint}</code>
                  <Button size="sm" variant="outline" onClick={() => copy(endpoint)}>
                    <Copy className="h-3.5 w-3.5" />
                    {t("copy")}
                  </Button>
                </div>
                <p>{t("keepAsking")}</p>
              </div>
            )}

            {canManage ? (
              <form onSubmit={saveLimit} className="space-y-1.5 border-t border-border pt-3">
                <label htmlFor="agent-run-limit" className="text-sm font-semibold text-foreground">
                  {t("runLimitLabel")}
                </label>
                <div className="flex items-center gap-2">
                  <Input
                    id="agent-run-limit"
                    type="number"
                    min={1}
                    max={50}
                    step={1}
                    value={limitText}
                    onChange={(e) => setLimitText(e.target.value)}
                    className="w-24"
                  />
                  <Button type="submit" size="sm" variant="outline" disabled={busy !== null || !limitReady}>
                    {busy === "limit" && <Loader2 className="h-3 w-3 animate-spin" />}
                    {t("runLimitSave")}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t("runLimitHint")}</p>
              </form>
            ) : (
              <p className="text-xs text-muted-foreground">{t("runLimitInfo", { count: runLimit })}</p>
            )}

            {canManage && (
              <form onSubmit={add} className="space-y-2 border-t border-border pt-3">
                <p className="text-sm font-semibold text-foreground">{t("addTitle")}</p>
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={40}
                    placeholder={t("namePlaceholder")}
                    aria-label={t("namePlaceholder")}
                    className="min-w-0 flex-1"
                  />
                  <select
                    value={owner}
                    onChange={(e) => setOwner(e.target.value)}
                    aria-label={t("ownerLabel")}
                    className="h-9 rounded-lg border border-border bg-background px-2 text-sm text-foreground"
                  >
                    <option value="">{t("ownerLabel")}</option>
                    {(members ?? []).map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.fullName}
                      </option>
                    ))}
                  </select>
                  <Button type="submit" size="sm" disabled={busy !== null || !name.trim() || !owner}>
                    {busy === "add" && <Loader2 className="h-3 w-3 animate-spin" />}
                    {t("add")}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">{t("addHint")}</p>
              </form>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
