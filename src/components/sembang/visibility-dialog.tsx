"use client";

// Says whether a channel is private or public, and lets a moderator or admin change it.
// Changing asks again, because going public opens the whole history to the workspace.

import { useEffect, useState } from "react";
import { Hash, Loader2, Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { SembangChannel } from "@/types";

interface VisibilityDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channelId: string;
  isPrivate: boolean;
  canManage: boolean;
  onChanged: (channel: SembangChannel) => void;
}

export function VisibilityDialog({ open, onOpenChange, channelId, isPrivate, canManage, onChanged }: VisibilityDialogProps) {
  const t = useTranslations("Sembang.visibility");
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) setConfirming(false);
  }, [open]);

  async function change() {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/sembang/channels/${channelId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPrivate: !isPrivate }),
      });
      const data = (await res.json().catch(() => ({}))) as { channel?: SembangChannel };
      if (!res.ok || !data.channel) {
        toast.error(t("failed"));
        return;
      }
      onChanged(data.channel);
      onOpenChange(false);
    } catch {
      toast.error(t("failed"));
    } finally {
      setSaving(false);
    }
  }

  const Icon = isPrivate ? Lock : Hash;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {confirming ? (isPrivate ? t("confirmPublic") : t("confirmPrivate")) : isPrivate ? t("privateExplain") : t("publicExplain")}
          </DialogDescription>
        </DialogHeader>
        {!confirming && (
          <p className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
            {isPrivate ? t("private") : t("public")}
          </p>
        )}
        {!canManage && <p className="text-xs text-muted-foreground">{t("whoCanChange")}</p>}
        {canManage && (
          <DialogFooter>
            {confirming ? (
              <>
                <Button variant="outline" onClick={() => setConfirming(false)} disabled={saving}>
                  {t("cancel")}
                </Button>
                <Button onClick={change} disabled={saving}>
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {isPrivate ? t("makePublic") : t("makePrivate")}
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={() => setConfirming(true)}>
                {isPrivate ? t("makePublic") : t("makePrivate")}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
