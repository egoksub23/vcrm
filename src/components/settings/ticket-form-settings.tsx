"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { useCapability } from "@/hooks/use-can";
import { setCachedTicketKeyPrefix, useTicketKeyPrefix } from "@/hooks/use-ticket-key-prefix";
import { isValidPrefix, normalizePrefix, ticketKey } from "@/lib/tickets/key";
import { SettingsPanelHead } from "./settings-panel-head";
import { TicketFormDesigner } from "./ticket-form-designer";

/** Settings, Ticket form: the ticket key prefix and the designer for the New ticket form. */
export function TicketFormSettings() {
  const t = useTranslations("Settings.ticketForm");
  const canEdit = useCapability("tickets.configure-form");
  const { accountId } = useAuth();
  const { prefix: savedPrefix } = useTicketKeyPrefix();
  const [prefixDraft, setPrefixDraft] = useState<string | null>(null);
  const [savingPrefix, setSavingPrefix] = useState(false);

  const prefixValue = prefixDraft ?? savedPrefix;
  const prefixValid = isValidPrefix(prefixValue);
  const savePrefix = async () => {
    if (!accountId || !prefixValid || prefixValue === savedPrefix) return;
    setSavingPrefix(true);
    const res = await fetch("/api/account/ticket-key-prefix", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefix: prefixValue }),
    });
    setSavingPrefix(false);
    if (!res.ok) {
      toast.error(t("prefixSaveFailed"));
      return;
    }
    setCachedTicketKeyPrefix(accountId, prefixValue);
    setPrefixDraft(null);
    toast.success(t("prefixSaved", { key: ticketKey(prefixValue, 12) }));
  };

  return (
    <section className="max-w-3xl animate-in fade-in-50 space-y-4 duration-200">
      <SettingsPanelHead title={t("title")} description={t("description")} />

      {!canEdit && (
        <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t("adminOnly")}
        </p>
      )}

      <Card>
        <CardContent className="space-y-3 p-4">
          <div>
            <p className="text-sm font-medium text-foreground">{t("prefixTitle")}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("prefixHint")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={prefixValue}
              onChange={(e) => setPrefixDraft(normalizePrefix(e.target.value).slice(0, 6))}
              disabled={!canEdit || savingPrefix}
              maxLength={6}
              aria-label={t("prefixTitle")}
              aria-invalid={!prefixValid}
              className="w-28 font-mono uppercase"
            />
            <span className="text-sm text-muted-foreground">
              {t("prefixPreview", { key: ticketKey(prefixValid ? prefixValue : savedPrefix, 12) })}
            </span>
            {canEdit && (
              <Button
                size="sm"
                onClick={() => void savePrefix()}
                disabled={savingPrefix || !prefixValid || prefixValue === savedPrefix}
              >
                {savingPrefix ? <Loader2 className="size-4 animate-spin" /> : null}
                {t("save")}
              </Button>
            )}
          </div>
          {!prefixValid && <p className="text-xs text-destructive">{t("prefixInvalid")}</p>}
        </CardContent>
      </Card>

      <TicketFormDesigner canEdit={canEdit} />
    </section>
  );
}
