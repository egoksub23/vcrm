"use client";

// Dialog for creating a Data Room. Lets the user set a title,
// select existing share links to include, configure gate type,
// download permission and optional expiry date.

import { useEffect, useState } from "react";
import { CalendarDays, FolderOpen, Loader2, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

interface ShareRow {
  id: string;
  title: string;
  fileName: string;
  status: "active" | "revoked";
}

interface CreateRoomDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (roomUrl: string) => void;
  initialItems?: ShareRow[];
}

export function CreateRoomDialog({ open, onOpenChange, onCreated, initialItems }: CreateRoomDialogProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [gateType, setGateType] = useState<"none" | "email" | "otp">("none");
  const [downloadEnabled, setDownloadEnabled] = useState(true);
  const [expiresAt, setExpiresAt] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [availableShares, setAvailableShares] = useState<ShareRow[]>(initialItems ?? []);
  const [loadingShares, setLoadingShares] = useState(false);
  const [creating, setCreating] = useState(false);

  // Load active share links when dialog opens
  useEffect(() => {
    if (!open) return;
    if (availableShares.length > 0) return;
    setLoadingShares(true);
    fetch("/api/share")
      .then((r) => r.json())
      .then((d) => {
        const rows = ((d.shares ?? []) as ShareRow[]).filter((s) => s.status === "active");
        setAvailableShares(rows);
      })
      .catch(() => {})
      .finally(() => setLoadingShares(false));
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  function reset() {
    setTitle("");
    setDescription("");
    setGateType("none");
    setDownloadEnabled(true);
    setExpiresAt("");
    setSelectedIds([]);
  }

  function handleClose(o: boolean) {
    if (!o) reset();
    onOpenChange(o);
  }

  function toggleItem(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  async function handleCreate() {
    if (!title.trim()) { toast.error("Room title is required."); return; }
    setCreating(true);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim() || undefined,
          gateType,
          downloadEnabled,
          expiresAt: expiresAt || undefined,
          itemIds: selectedIds,
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error((d as { error?: string }).error ?? "Could not create the data room.");
        return;
      }
      const d = await res.json();
      toast.success("Data room created!");
      reset();
      onCreated(d.roomUrl as string);
    } catch {
      toast.error("Could not create the data room.");
    } finally {
      setCreating(false);
    }
  }

  const minDate = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderOpen className="size-4 text-primary" />
            Create data room
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {/* Title */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Room title <span className="text-red-400">*</span></Label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Due Diligence — Series A"
              className="h-8 text-sm"
              autoFocus
            />
          </div>

          {/* Description */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Description <span className="opacity-60">(optional)</span></Label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief description for recipients"
              className="h-8 text-sm"
            />
          </div>

          {/* Gate + Download */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Access gate</Label>
              <Select value={gateType} onValueChange={(v) => setGateType(v as "none" | "email" | "otp")}>
                <SelectTrigger className="h-8 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none" className="text-xs">Open (no gate)</SelectItem>
                  <SelectItem value="email" className="text-xs">Email capture</SelectItem>
                  <SelectItem value="otp" className="text-xs">Email OTP verify</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Download</Label>
              <div className="flex items-center gap-2 h-8">
                <button
                  type="button"
                  role="switch"
                  aria-checked={downloadEnabled}
                  onClick={() => setDownloadEnabled((v) => !v)}
                  className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${downloadEnabled ? "bg-primary" : "bg-muted"}`}
                >
                  <span className={`pointer-events-none inline-block size-4 rounded-full bg-white shadow-sm transition-transform ${downloadEnabled ? "translate-x-4" : "translate-x-0"}`} />
                </button>
                <span className="text-xs text-muted-foreground">{downloadEnabled ? "Allowed" : "Blocked"}</span>
              </div>
            </div>
          </div>

          {/* Expiry */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground flex items-center gap-1">
              <CalendarDays className="size-3" />
              Expiry date <span className="opacity-60">(optional)</span>
            </Label>
            <Input
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              min={minDate}
              className="h-8 text-xs"
            />
          </div>

          {/* Document selection */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">
              Add documents <span className="opacity-60">({selectedIds.length} selected)</span>
            </Label>
            {loadingShares ? (
              <div className="flex items-center gap-2 py-4 justify-center text-muted-foreground text-xs">
                <Loader2 className="size-3.5 animate-spin" />
                Loading…
              </div>
            ) : availableShares.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2">No active shares available. Create a share first, then add it to a room.</p>
            ) : (
              <div className="max-h-44 overflow-y-auto rounded-lg border border-border divide-y divide-border">
                {availableShares.map((share) => {
                  const checked = selectedIds.includes(share.id);
                  return (
                    <label
                      key={share.id}
                      className={`flex items-center gap-3 px-3 py-2 cursor-pointer hover:bg-muted/50 transition-colors ${checked ? "bg-primary/5" : ""}`}
                    >
                      <input
                        type="checkbox"
                        className="rounded border-border accent-primary"
                        checked={checked}
                        onChange={() => toggleItem(share.id)}
                      />
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-foreground truncate">{share.title}</p>
                        <p className="text-[11px] text-muted-foreground truncate">{share.fileName}</p>
                      </div>
                      {checked && <X className="size-3 text-muted-foreground shrink-0" onClick={(e) => { e.preventDefault(); toggleItem(share.id); }} />}
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => handleClose(false)} disabled={creating}>
            Cancel
          </Button>
          <Button size="sm" onClick={handleCreate} disabled={creating || !title.trim()}>
            {creating && <Loader2 className="size-3.5 animate-spin" />}
            Create room
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
