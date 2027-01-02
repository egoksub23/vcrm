"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  DndContext,
  PointerSensor,
  pointerWithin,
  useDndContext,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Collision,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { ArrowDown, ArrowUp, GripVertical, Loader2, Lock, Pencil, Plus, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/use-auth";
import { useLeaveGuard } from "@/hooks/use-leave-guard";
import { useTicketFields } from "@/hooks/use-ticket-fields";
import { useTicketForm } from "@/hooks/use-ticket-form";
import { useTicketTypes } from "@/hooks/use-ticket-types";
import { TICKET_FIELD_TYPES, parseOptions } from "@/lib/tickets/custom-fields";
import {
  MAX_SECTION_TITLE,
  canRequire,
  customId,
  customKey,
  findItem,
  isLocked,
  pickLayout,
  placeBeside,
  placeItem,
  removeItem,
  resolveLayout,
  stepItem,
  updateItem,
  type BuiltinField,
  type FieldWidth,
  type FormLayout,
  type LayoutItem,
  type LayoutSection,
} from "@/lib/tickets/form-layout";
import { cn } from "@/lib/utils";
import type { TicketFieldDefinition, TicketFieldType } from "@/types";
import { SettingsChip } from "./settings-chip";

const ALL = "__all__";
const OFF = "off";

/** The name of each built-in field, as the New ticket form shows it (Tickets.create). */
const BUILTIN_LABEL: Record<BuiltinField, string> = {
  type: "typeLabel",
  customer: "contactLabel",
  summary: "summaryLabel",
  description: "descriptionLabel",
  assignee: "assigneeLabel",
  team: "teamLabel",
  priority: "priorityLabel",
  due_date: "dueDateLabel",
  labels: "labelsLabel",
  attachments: "attachmentsLabel",
};

/** What the field window edits. `def` is null for a built-in field. */
interface FieldDraft {
  key: string;
  isNew: boolean;
  def: TicketFieldDefinition | null;
  optionsText: string;
  width: FieldWidth;
  required: boolean;
}

type Side = "left" | "right";
/** How much of a field, at each end, means "beside it" and not "in its place". */
const SIDE_ZONE = 0.3;
const sideOf = (hit: Collision | undefined) => (hit?.data as { side?: Side | null } | undefined)?.side ?? null;

/**
 * A field under the pointer wins over the section around it. Its left or right
 * end, or the empty half of its row, means "on the same row". On a phone every
 * field takes the whole row, so there is no beside.
 */
const collide: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  const pointer = args.pointerCoordinates;
  const twoColumns = window.matchMedia("(min-width: 640px)").matches;
  const isField = (id: unknown) => String(id).startsWith("item:");

  const field = hits.find((h) => isField(h.id));
  if (field) {
    const rect = args.droppableRects.get(field.id);
    if (!rect || !pointer || !twoColumns) return [field];
    const x = (pointer.x - rect.left) / rect.width;
    const side: Side | null = x < SIDE_ZONE ? "left" : x > 1 - SIDE_ZONE ? "right" : null;
    return [{ ...field, data: { ...field.data, side } }];
  }

  const section = hits.find((h) => String(h.id).startsWith("section:"));
  const area = section && args.droppableRects.get(section.id);
  if (area && pointer && twoColumns) {
    for (const { id } of args.droppableContainers) {
      const rect = isField(id) ? args.droppableRects.get(id) : undefined;
      if (!rect || rect.left < area.left || rect.right > area.right) continue;
      if (pointer.y < rect.top || pointer.y > rect.bottom) continue;
      return [{ id, data: { side: pointer.x > rect.left + rect.width / 2 ? "right" : "left" } }];
    }
  }
  return hits;
};

function FieldCard({
  item,
  label,
  detail,
  required,
  readOnly,
  children,
}: {
  item: LayoutItem;
  label: string;
  detail: string;
  required: boolean;
  readOnly: boolean;
  children: ReactNode;
}) {
  const { setNodeRef: setDragRef, listeners, isDragging } = useDraggable({ id: item.key, disabled: readOnly });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `item:${item.key}`, disabled: readOnly });
  const { collisions } = useDndContext();
  const target = isOver && !isDragging;
  const side = target ? sideOf(collisions?.[0]) : null;
  return (
    <li
      ref={setDropRef}
      data-field={item.key}
      className={cn(
        "relative flex min-w-0 items-center gap-1.5 rounded-lg border border-border bg-background py-1.5 pr-1 pl-2",
        item.width === "full" && "sm:col-span-2",
        target && !side && "border-primary ring-2 ring-primary/30",
        isDragging && "opacity-40",
      )}
    >
      {side && (
        <span
          aria-hidden
          data-drop-side={side}
          className={cn(
            "pointer-events-none absolute inset-y-0 w-1/2 rounded-lg border-2 border-primary bg-primary/15",
            side === "left" ? "left-0" : "right-0",
          )}
        />
      )}
      <div
        ref={setDragRef}
        {...listeners}
        className={cn("flex min-w-0 flex-1 items-center gap-2", !readOnly && "cursor-grab")}
      >
        {!readOnly && <GripVertical className="size-4 shrink-0 touch-none text-muted-foreground" aria-hidden />}
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">
            {label}
            {required && <span className="text-destructive"> *</span>}
          </p>
          <p className="truncate text-xs text-muted-foreground">{detail}</p>
        </div>
      </div>
      {children}
    </li>
  );
}

function SectionGrid({ section, empty, children }: { section: LayoutSection; empty: string; children: ReactNode }) {
  const { isOver, setNodeRef } = useDroppable({ id: `section:${section.id}` });
  return (
    <ul
      ref={setNodeRef}
      className={cn("grid min-h-14 gap-2 rounded-lg sm:grid-cols-2", isOver && "bg-primary/5 ring-2 ring-primary/20")}
    >
      {section.items.length === 0 ? (
        <li className="self-center px-2 text-xs text-muted-foreground sm:col-span-2">{empty}</li>
      ) : (
        children
      )}
    </ul>
  );
}

function OffForm({ children }: { children: ReactNode }) {
  const { isOver, setNodeRef } = useDroppable({ id: OFF });
  return (
    <div
      ref={setNodeRef}
      className={cn("rounded-lg border border-dashed border-border p-3", isOver && "border-primary bg-primary/5")}
    >
      {children}
    </div>
  );
}

function OffChip({ id, label, readOnly, onAdd }: { id: string; label: string; readOnly: boolean; onAdd: () => void }) {
  const t = useTranslations("Settings.ticketForm");
  const { setNodeRef, listeners, isDragging } = useDraggable({ id, disabled: readOnly });
  if (readOnly) return <SettingsChip>{label}</SettingsChip>;
  return (
    <div ref={setNodeRef} {...listeners} className={cn(isDragging && "opacity-40")}>
      <Button variant="outline" size="sm" onClick={onAdd} title={t("putBack", { name: label })}>
        <Plus className="size-3.5" />
        {label}
      </Button>
    </div>
  );
}

/**
 * Settings, Ticket form: the New ticket form itself, to rearrange. Every change
 * (fields and layout) stays here until Save, which stores all of it or nothing
 * (migration 270). Taking a field off the form never deletes its answers.
 */
export function TicketFormDesigner({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations("Settings.ticketForm");
  const tForm = useTranslations("Tickets.create");
  const { accountId } = useAuth();
  const { fields, loading: fieldsLoading, reload: reloadFields } = useTicketFields();
  const { layouts, loading: layoutsLoading, failed, reload: reloadLayouts } = useTicketForm();
  const { types, active: activeTypes } = useTicketTypes();

  const router = useRouter();
  const [category, setCategory] = useState("");
  /** undefined = untouched, null = back to the original form. */
  const [draft, setDraft] = useState<FormLayout | null | undefined>(undefined);
  const [changed, setChanged] = useState<Record<string, TicketFieldDefinition>>({});
  const [editing, setEditing] = useState<FieldDraft | null>(null);
  /** The type someone asked for while there were changes to lose. */
  const [pendingCategory, setPendingCategory] = useState<string | null>(null);
  /** The page someone clicked, or the steps Back or Forward went, while there were changes to lose. */
  const [pendingLeave, setPendingLeave] = useState<string | number | null>(null);
  const [saving, setSaving] = useState(false);

  const dirty = draft !== undefined || Object.keys(changed).length > 0;
  useLeaveGuard(dirty, setPendingLeave);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const isStored = (f: TicketFieldDefinition) => fields.some((x) => x.id === f.id);
  const defs = [...fields.map((f) => changed[f.id] ?? f), ...Object.values(changed).filter((f) => !isStored(f))];
  const byId = new Map(defs.map((d) => [d.id, d]));
  const own = layouts.find((l) => l.category === category)?.layout ?? null;
  // Back to original for one type means the layout for all types again.
  const fallback = category === "" ? null : pickLayout(layouts, "");
  const base = draft === undefined ? (own ?? fallback) : (draft ?? fallback);
  const layout = resolveLayout(base, defs, category);
  const archived = defs.filter(
    (d) =>
      !d.is_active &&
      (category === "" || d.applies_to_categories.length === 0 || d.applies_to_categories.includes(category)),
  );
  const offKeys = [...layout.hidden, ...archived.map((d) => customKey(d.id))];

  const typeName = (slug: string) => types.find((ty) => ty.slug === slug)?.name ?? slug;
  const nameOf = (key: string) => {
    const id = customId(key);
    return id ? (byId.get(id)?.label ?? "") : tForm(BUILTIN_LABEL[key as BuiltinField]);
  };

  const setField = (def: TicketFieldDefinition) => setChanged((prev) => ({ ...prev, [def.id]: def }));

  const unarchive = (key: string) => {
    const def = byId.get(customId(key) ?? "");
    if (def && !def.is_active) setField({ ...def, is_active: true });
  };

  const putBack = (key: string, sectionId?: string, before?: string | null) => {
    unarchive(key);
    const target = sectionId ?? layout.sections[layout.sections.length - 1]?.id;
    if (target) setDraft(placeItem(layout, key, target, before));
  };

  const takeOff = (key: string) => {
    const def = byId.get(customId(key) ?? "");
    // Never saved, so there is nothing to keep.
    if (def && !isStored(def)) {
      setChanged((prev) => {
        const next = { ...prev };
        delete next[def.id];
        return next;
      });
      const without = removeItem(layout, key);
      setDraft({ ...without, hidden: without.hidden.filter((k) => k !== key) });
      return;
    }
    setDraft(removeItem(layout, key));
  };

  const onDragEnd = ({ active, over, collisions }: DragEndEvent) => {
    if (!over) return;
    const key = String(active.id);
    const target = String(over.id);
    if (target === OFF) {
      if (isLocked(key)) toast.error(t("lockedHint", { name: nameOf(key) }));
      else if (findItem(layout, key)) takeOff(key);
      return;
    }
    if (target.startsWith("section:")) {
      putBack(key, target.slice("section:".length));
      return;
    }
    const overKey = target.slice("item:".length);
    const to = findItem(layout, overKey);
    if (!to || overKey === key) return;
    const side = sideOf(collisions?.[0]);
    if (side) {
      unarchive(key);
      setDraft(placeBeside(layout, key, overKey, side));
      return;
    }
    const from = findItem(layout, key);
    const section = layout.sections[to.section];
    // Dragged down in its own section: it takes that place, so it goes after the field it was dropped on.
    const after = from?.section === to.section && from.index < to.index;
    putBack(key, section.id, after ? (section.items[to.index + 1]?.key ?? null) : overKey);
  };

  const openNew = () => {
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    setEditing({
      key: customKey(id),
      isNew: true,
      def: {
        id,
        account_id: accountId ?? "",
        label: "",
        field_type: "text",
        options: [],
        is_required: false,
        applies_to_categories: category === "" ? [] : [category],
        position: defs.reduce((max, d) => Math.max(max, d.position), 0) + 1,
        is_active: true,
        created_at: now,
        updated_at: now,
      },
      optionsText: "",
      width: "full",
      required: false,
    });
  };

  const openEdit = (item: LayoutItem) => {
    const def = byId.get(customId(item.key) ?? "") ?? null;
    setEditing({
      key: item.key,
      isNew: false,
      def,
      optionsText: def?.options.join("\n") ?? "",
      width: item.width,
      required: def ? def.is_required : item.required === true,
    });
  };

  const options = editing?.def?.field_type === "dropdown" ? parseOptions(editing.optionsText) : [];
  const needsOptions = editing?.def?.field_type === "dropdown" && options.length === 0;
  const editLabel = editing?.def?.label.trim() ?? "";
  const duplicate =
    !!editing?.def &&
    defs.some((d) => d.is_active && d.id !== editing.def?.id && d.label.trim().toLowerCase() === editLabel.toLowerCase());
  const canApply = !!editing && (!editing.def || (editLabel.length > 0 && !needsOptions && !duplicate));

  const applyField = () => {
    if (!editing || !canApply) return;
    const { key, def, width, required, isNew } = editing;
    if (def) {
      const next = { ...def, label: editLabel, options, is_required: required };
      const before = byId.get(def.id);
      if (!before || JSON.stringify(before) !== JSON.stringify(next)) setField(next);
    }
    const last = layout.sections[layout.sections.length - 1];
    const placed = isNew && last ? placeItem(layout, key, last.id) : layout;
    const item = findItem(placed, key)?.item;
    const builtinRequired = !def && canRequire(key) ? required : undefined;
    if (isNew || item?.width !== width || (!def && (item?.required === true) !== required)) {
      setDraft(updateItem(placed, key, def ? { width } : { width, required: builtinRequired }));
    }
    setEditing(null);
  };

  const patchDef = (patch: Partial<TicketFieldDefinition>) =>
    setEditing((e) => (e?.def ? { ...e, def: { ...e.def, ...patch } } : e));

  const discard = () => {
    setDraft(undefined);
    setChanged({});
  };
  const stay = () => {
    setPendingCategory(null);
    setPendingLeave(null);
  };

  const save = async () => {
    setSaving(true);
    // Only fields changed: a type that had no layout of its own still has none.
    const toStore = draft === undefined ? (own ? layout : null) : draft === null ? null : layout;
    const res = await fetch("/api/account/ticket-form", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category, layout: toStore, fields: Object.values(changed) }),
    }).catch(() => null);
    if (!res?.ok) {
      setSaving(false);
      toast.error(res?.status === 409 ? t("duplicateName") : t("formSaveFailed"));
      return;
    }
    await Promise.all([reloadFields(), reloadLayouts()]);
    discard();
    setSaving(false);
    toast.success(t("formSaved"));
  };

  const addSection = () =>
    setDraft({ ...layout, sections: [...layout.sections, { id: crypto.randomUUID(), title: "", items: [] }] });
  const renameSection = (id: string, title: string) =>
    setDraft({ ...layout, sections: layout.sections.map((s) => (s.id === id ? { ...s, title } : s)) });
  const dropSection = (id: string) =>
    setDraft({ ...layout, sections: layout.sections.filter((s) => s.id !== id) });

  if (fieldsLoading || layoutsLoading) {
    return (
      <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t("loading")}
      </div>
    );
  }
  if (failed) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-border p-4 text-sm text-muted-foreground">
        {t("formLoadFailed")}
        <Button variant="outline" size="sm" onClick={() => void reloadLayouts()}>
          {t("tryAgain")}
        </Button>
      </div>
    );
  }

  return (
    <>
      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-1.5">
              <Label className="text-foreground">{t("layoutFor")}</Label>
              <Select
                value={category || ALL}
                onValueChange={(v) => {
                  const next = !v || v === ALL ? "" : v;
                  if (next === category) return;
                  if (dirty) setPendingCategory(next);
                  else setCategory(next);
                }}
              >
                <SelectTrigger className="w-52 bg-muted" aria-label={t("layoutFor")}>
                  <SelectValue>{category ? typeName(category) : t("allTypes")}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t("allTypes")}</SelectItem>
                  {activeTypes.map((ty) => (
                    <SelectItem key={ty.slug} value={ty.slug}>
                      {ty.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={addSection} disabled={saving || layout.sections.length >= 20}>
                  <Plus className="size-4" />
                  {t("addSection")}
                </Button>
                <Button variant="outline" onClick={openNew} disabled={saving}>
                  <Plus className="size-4" />
                  {t("addField")}
                </Button>
              </div>
            )}
          </div>
          {category !== "" && !own && draft === undefined && (
            <p className="text-xs text-muted-foreground">{t("usesAllTypes", { type: typeName(category) })}</p>
          )}

          <DndContext id="ticket-form-designer" sensors={sensors} collisionDetection={collide} onDragEnd={onDragEnd}>
            <div className="space-y-3">
              {layout.sections.map((section) => (
                <div key={section.id} className="space-y-2 rounded-lg border border-border bg-muted/30 p-3">
                  {(canEdit || section.title) && (
                    <div className="flex items-center gap-2">
                      <Input
                        value={section.title}
                        onChange={(e) => renameSection(section.id, e.target.value)}
                        placeholder={t("sectionPlaceholder")}
                        aria-label={t("sectionName")}
                        maxLength={MAX_SECTION_TITLE}
                        disabled={!canEdit || saving}
                        className="h-8 max-w-64 font-medium"
                      />
                      {canEdit && section.items.length === 0 && layout.sections.length > 1 && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => dropSection(section.id)}
                          title={t("removeSection")}
                          aria-label={t("removeSection")}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                  )}
                  <SectionGrid section={section} empty={t("sectionEmpty")}>
                    {section.items.map((item) => {
                      const def = byId.get(customId(item.key) ?? "");
                      const name = nameOf(item.key);
                      const scope = def?.applies_to_categories ?? [];
                      const detail = def
                        ? [t(`type.${def.field_type}`), scope.length > 0 && t("appliesTo", { categories: scope.map(typeName).join(", ") })]
                            .filter(Boolean)
                            .join(" · ")
                        : t("builtIn");
                      return (
                        <FieldCard
                          key={item.key}
                          item={item}
                          label={name}
                          detail={detail}
                          required={def ? def.is_required : item.required === true || item.key === "summary" || item.key === "customer"}
                          readOnly={!canEdit || saving}
                        >
                          {canEdit && (
                            <div className="flex shrink-0 items-center">
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                disabled={saving}
                                onClick={() => setDraft(stepItem(layout, item.key, -1))}
                                title={t("moveUp")}
                                aria-label={`${t("moveUp")}: ${name}`}
                              >
                                <ArrowUp className="size-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                disabled={saving}
                                onClick={() => setDraft(stepItem(layout, item.key, 1))}
                                title={t("moveDown")}
                                aria-label={`${t("moveDown")}: ${name}`}
                              >
                                <ArrowDown className="size-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                disabled={saving}
                                onClick={() => openEdit(item)}
                                title={t("edit")}
                                aria-label={`${t("edit")}: ${name}`}
                              >
                                <Pencil className="size-4" />
                              </Button>
                              {isLocked(item.key) ? (
                                <span className="flex size-7 items-center justify-center" title={t("lockedHint", { name })}>
                                  <Lock className="size-3.5 text-muted-foreground" aria-label={t("lockedHint", { name })} />
                                </span>
                              ) : (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={saving}
                                  onClick={() => takeOff(item.key)}
                                  title={t("removeField")}
                                  aria-label={`${t("removeField")}: ${name}`}
                                  className="text-muted-foreground hover:text-destructive"
                                >
                                  <X className="size-4" />
                                </Button>
                              )}
                            </div>
                          )}
                        </FieldCard>
                      );
                    })}
                  </SectionGrid>
                </div>
              ))}

              <OffForm>
                <p className="text-sm font-medium text-foreground">{t("offForm")}</p>
                <p className="mb-2 text-xs text-muted-foreground">{t("offFormHint")}</p>
                <div className="flex flex-wrap gap-2">
                  {offKeys.length === 0 ? (
                    <span className="text-xs text-muted-foreground">{t("offFormEmpty")}</span>
                  ) : (
                    offKeys.map((key) => (
                      <OffChip key={key} id={key} label={nameOf(key)} readOnly={!canEdit || saving} onAdd={() => putBack(key)} />
                    ))
                  )}
                </div>
              </OffForm>
            </div>
          </DndContext>

          {canEdit && (
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
              <Button
                variant="ghost"
                onClick={() => setDraft(null)}
                disabled={saving || draft === null || (draft === undefined && !own)}
              >
                {category === "" ? t("reset") : t("resetType")}
              </Button>
              <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
                {dirty ? t("unsaved") : ""}
              </span>
              {dirty && (
                <Button variant="outline" onClick={discard} disabled={saving}>
                  {t("discard")}
                </Button>
              )}
              <Button onClick={() => void save()} disabled={!dirty || saving}>
                {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                {t("save")}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={pendingCategory !== null || pendingLeave !== null} onOpenChange={(o) => !o && stay()}>
        <DialogContent className="border-border bg-popover text-popover-foreground sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground">{t("discardTitle")}</DialogTitle>
            <DialogDescription className="text-muted-foreground">{t("discardBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="border-border bg-popover">
            <Button variant="outline" onClick={stay}>
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                discard();
                if (typeof pendingLeave === "number") window.history.go(pendingLeave);
                else if (pendingLeave !== null) router.push(pendingLeave);
                else setCategory(pendingCategory ?? "");
                stay();
              }}
            >
              {t("discard")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto border-border bg-popover text-popover-foreground sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground">{editing?.isNew ? t("addTitle") : t("editTitle")}</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {editing && !editing.def ? t("builtInDesc", { name: nameOf(editing.key) }) : t("dialogDesc")}
            </DialogDescription>
          </DialogHeader>

          {editing && (
            <div className="space-y-3">
              {editing.def && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="tf-label" className="text-foreground">
                      {t("labelLabel")}
                    </Label>
                    <Input
                      id="tf-label"
                      value={editing.def.label}
                      onChange={(e) => patchDef({ label: e.target.value })}
                      placeholder={t("labelPlaceholder")}
                      maxLength={80}
                      autoFocus
                    />
                    {duplicate && <p className="text-xs text-destructive">{t("duplicate", { name: editLabel })}</p>}
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-foreground">{t("typeLabel")}</Label>
                    <Select
                      value={editing.def.field_type}
                      disabled={isStored(editing.def)}
                      onValueChange={(v) => patchDef({ field_type: (v ?? "text") as TicketFieldType })}
                    >
                      <SelectTrigger className="w-full bg-muted" aria-label={t("typeLabel")}>
                        <SelectValue>{t(`type.${editing.def.field_type}`)}</SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {TICKET_FIELD_TYPES.map((ft) => (
                          <SelectItem key={ft} value={ft}>
                            {t(`type.${ft}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {isStored(editing.def) && <p className="text-xs text-muted-foreground">{t("typeLocked")}</p>}
                  </div>

                  {editing.def.field_type === "dropdown" && (
                    <div className="space-y-1.5">
                      <Label htmlFor="tf-options" className="text-foreground">
                        {t("optionsLabel")}
                      </Label>
                      <textarea
                        id="tf-options"
                        value={editing.optionsText}
                        onChange={(e) => setEditing({ ...editing, optionsText: e.target.value })}
                        rows={4}
                        placeholder={t("optionsPlaceholder")}
                        className="w-full resize-none rounded-lg border border-border bg-muted px-3 py-2 text-sm text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
                      />
                      <p className="text-xs text-muted-foreground">
                        {needsOptions ? t("optionsNeeded") : t("optionsHint", { count: options.length })}
                      </p>
                    </div>
                  )}
                </>
              )}

              <div className="space-y-1.5">
                <Label className="text-foreground">{t("widthLabel")}</Label>
                <div className="flex gap-2">
                  {(["half", "full"] as const).map((w) => (
                    <Button
                      key={w}
                      type="button"
                      size="sm"
                      variant={editing.width === w ? "default" : "outline"}
                      aria-pressed={editing.width === w}
                      onClick={() => setEditing({ ...editing, width: w })}
                    >
                      {t(`width.${w}`)}
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">{t("widthHint")}</p>
              </div>

              {(editing.def || canRequire(editing.key)) && (
                <label className="flex cursor-pointer items-center gap-2">
                  <Checkbox
                    checked={editing.required}
                    onCheckedChange={(c) => setEditing({ ...editing, required: c === true })}
                  />
                  <span className="text-sm text-foreground">{t("requiredLabel")}</span>
                </label>
              )}

              {editing.def && (
                <div className="space-y-1.5">
                  <Label className="text-foreground">{t("scopeLabel")}</Label>
                  <p className="text-xs text-muted-foreground">{t("scopeHint")}</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {types
                      .filter((ty) => ty.is_active || editing.def?.applies_to_categories.includes(ty.slug))
                      .map(({ slug, name }) => {
                        const scope = editing.def?.applies_to_categories ?? [];
                        return (
                          <label key={slug} className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
                            <Checkbox
                              checked={scope.includes(slug)}
                              onCheckedChange={() =>
                                patchDef({
                                  applies_to_categories: scope.includes(slug)
                                    ? scope.filter((x) => x !== slug)
                                    : [...scope, slug],
                                })
                              }
                            />
                            {name}
                          </label>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          )}

          <DialogFooter className="border-border bg-popover">
            <Button variant="outline" onClick={() => setEditing(null)}>
              {t("cancel")}
            </Button>
            <Button onClick={applyField} disabled={!canApply}>
              {editing?.isNew ? t("addField") : t("done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
