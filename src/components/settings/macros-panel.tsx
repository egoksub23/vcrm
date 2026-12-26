"use client";

import { useState, useEffect, useCallback } from "react";
import {
  ChevronDown,
  ChevronUp,
  Edit2,
  Loader2,
  Plus,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import type { Macro, MacroActionType, MacroStep } from "@/types";

const ACTION_LABELS: Record<MacroActionType, string> = {
  assign_agent: "Assign to agent",
  set_status: "Set conversation status",
  add_label: "Add conversation label",
  send_message: "Post internal note",
};

const ACTION_OPTIONS: MacroActionType[] = [
  "assign_agent",
  "set_status",
  "add_label",
  "send_message",
];

const STATUS_OPTIONS = ["open", "resolved", "pending", "snoozed"];

function StepRow({
  step,
  index,
  total,
  onChange,
  onRemove,
  onMove,
}: {
  step: MacroStep;
  index: number;
  total: number;
  onChange: (s: MacroStep) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
}) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-border bg-card p-3">
      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          disabled={index === 0}
          onClick={() => onMove(-1)}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30"
          aria-label="Move step up"
        >
          <ChevronUp className="h-3 w-3" />
        </button>
        <button
          type="button"
          disabled={index === total - 1}
          onClick={() => onMove(1)}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30"
          aria-label="Move step down"
        >
          <ChevronDown className="h-3 w-3" />
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-2">
        <Select
          value={step.action}
          onValueChange={(v) =>
            onChange({ action: v as MacroActionType, value: undefined })
          }
        >
          <SelectTrigger className="h-8 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ACTION_OPTIONS.map((a) => (
              <SelectItem key={a} value={a}>
                {ACTION_LABELS[a]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {step.action === "set_status" ? (
          <Select
            value={step.value ?? "resolved"}
            onValueChange={(v) => onChange({ ...step, value: v ?? undefined })}
          >
            <SelectTrigger className="h-8 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((s) => (
                <SelectItem key={s} value={s}>
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : step.action === "send_message" ? (
          <Textarea
            value={step.value ?? ""}
            onChange={(e) => onChange({ ...step, value: e.target.value })}
            placeholder="Note text to post internally…"
            rows={2}
            className="resize-none text-sm"
          />
        ) : step.action === "add_label" ? (
          <Input
            value={step.value ?? ""}
            onChange={(e) => onChange({ ...step, value: e.target.value })}
            placeholder="Label tag ID"
            className="h-8 text-sm"
          />
        ) : (
          <Input
            value={step.value ?? ""}
            onChange={(e) => onChange({ ...step, value: e.target.value })}
            placeholder="User ID (leave blank to unassign)"
            className="h-8 text-sm"
          />
        )}
      </div>
      <button
        type="button"
        onClick={onRemove}
        className="mt-1 rounded p-0.5 text-muted-foreground hover:text-destructive"
        aria-label="Remove step"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function MacroDialog({
  macro,
  onClose,
  onSaved,
}: {
  macro: Macro | null;
  onClose: () => void;
  onSaved: (m: Macro) => void;
}) {
  const [name, setName] = useState(macro?.name ?? "");
  const [description, setDescription] = useState(macro?.description ?? "");
  const [steps, setSteps] = useState<MacroStep[]>(macro?.steps ?? []);
  const [saving, setSaving] = useState(false);

  const addStep = () => {
    if (steps.length >= 10) return;
    setSteps((s) => [...s, { action: "set_status", value: "resolved" }]);
  };

  const updateStep = (i: number, s: MacroStep) =>
    setSteps((prev) => prev.map((x, j) => (j === i ? s : x)));

  const removeStep = (i: number) =>
    setSteps((prev) => prev.filter((_, j) => j !== i));

  const moveStep = (i: number, dir: -1 | 1) => {
    setSteps((prev) => {
      const next = [...prev];
      const target = i + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[i], next[target]] = [next[target], next[i]];
      return next;
    });
  };

  const handleSave = async () => {
    if (!name.trim()) {
      toast.error("Name is required");
      return;
    }
    setSaving(true);
    try {
      const url = macro ? `/api/macros/${macro.id}` : "/api/macros";
      const method = macro ? "PUT" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          steps,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? "Failed to save");
        return;
      }
      toast.success(macro ? "Macro updated" : "Macro created");
      onSaved(
        macro
          ? {
              ...macro,
              name: name.trim(),
              description: description.trim() || null,
              steps,
            }
          : (data as Macro),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{macro ? "Edit macro" : "New macro"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1">
            <label className="text-sm font-medium">Name</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Close and thank customer"
              maxLength={80}
            />
          </div>
          <div className="space-y-1">
            <label className="text-sm font-medium text-muted-foreground">
              Description (optional)
            </label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What this macro does…"
              maxLength={300}
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium">Steps</label>
              <span className="text-xs text-muted-foreground">
                {steps.length}/10
              </span>
            </div>
            <div className="space-y-2">
              {steps.map((step, i) => (
                <StepRow
                  key={i}
                  step={step}
                  index={i}
                  total={steps.length}
                  onChange={(s) => updateStep(i, s)}
                  onRemove={() => removeStep(i)}
                  onMove={(dir) => moveStep(i, dir)}
                />
              ))}
            </div>
            {steps.length < 10 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addStep}
                className="w-full"
              >
                <Plus className="mr-1 h-3 w-3" />
                Add step
              </Button>
            )}
            {steps.length === 0 && (
              <p className="text-center text-xs text-muted-foreground">
                No steps yet. Add at least one.
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving || !name.trim() || steps.length === 0}
          >
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {macro ? "Save changes" : "Create macro"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MacrosPanel() {
  const [macros, setMacros] = useState<Macro[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Macro | null | "new">(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/macros");
      if (!res.ok) return;
      setMacros(await res.json());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this macro? This cannot be undone.")) return;
    const res = await fetch(`/api/macros/${id}`, { method: "DELETE" });
    if (res.ok) {
      setMacros((prev) => prev.filter((m) => m.id !== id));
      toast.success("Macro deleted");
    } else {
      toast.error("Failed to delete");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">Macros</h2>
          <p className="text-sm text-muted-foreground">
            One-click action sequences your team can run from the inbox.
          </p>
        </div>
        <Button size="sm" onClick={() => setEditing("new")}>
          <Plus className="mr-1 h-4 w-4" />
          New macro
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : macros.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-12 text-center">
          <Zap className="mx-auto mb-3 h-8 w-8 text-muted-foreground/40" />
          <p className="text-sm font-medium text-muted-foreground">
            No macros yet
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Create your first macro to automate repetitive inbox actions.
          </p>
          <Button
            size="sm"
            variant="outline"
            className="mt-4"
            onClick={() => setEditing("new")}
          >
            <Plus className="mr-1 h-3 w-3" />
            New macro
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {macros.map((m) => (
            <div
              key={m.id}
              className="flex items-center gap-3 rounded-lg border border-border bg-card p-3"
            >
              <Zap className="h-4 w-4 shrink-0 text-primary" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{m.name}</p>
                {m.description && (
                  <p className="truncate text-xs text-muted-foreground">
                    {m.description}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  {m.steps.length} step{m.steps.length !== 1 ? "s" : ""}
                </p>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => setEditing(m)}
                >
                  <Edit2 className="h-3.5 w-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 text-destructive hover:text-destructive"
                  onClick={() => handleDelete(m.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editing !== null && (
        <MacroDialog
          macro={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(m) => {
            if (editing === "new") {
              setMacros((prev) =>
                [...prev, m].sort((a, b) => a.name.localeCompare(b.name)),
              );
            } else {
              setMacros((prev) => prev.map((x) => (x.id === m.id ? m : x)));
            }
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}
