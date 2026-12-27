"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useCapability } from "@/hooks/use-can";
import { useTags } from "@/hooks/use-tags";
import { toast } from "sonner";
import { addContactTag, deleteContactTag } from "@/lib/contacts/tag-api";
import { addConversationLabel, deleteConversationLabel } from "@/lib/conversations/label-api";
import type { ChannelType, Contact, Deal, Message, Tag } from "@/types";
import {
  Copy,
  Check,
  User,
  Tag as TagIcon,
  Bookmark,
  DollarSign,
  EyeOff,
  Loader2,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { readOnlyTitle } from "@/components/ui/gated-button";
import { useTranslations } from "next-intl";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import { ConversationSessionLog } from "./conversation-session-log";
import { ContactFieldsCard } from "./contact-fields-card";
import { ConversationSummaryCard } from "./conversation-summary-card";
import { KnowledgeTab } from "./knowledge-tab";
import { TagChip } from "./tag-chip";
import { TagPicker } from "./tag-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";

interface ContactSidebarProps {
  contact: Contact | null;
  /** Active conversation, for the session-log section (migration 065). */
  conversationId?: string | null;
  /** Channel type of the active conversation — used to show email-specific actions. */
  channelType?: ChannelType | null;
  /** The conversation's labels (migration 044), owned by the inbox page. */
  labels?: Tag[];
  /** Called after a label is added/removed here so the list and thread header stay in step. */
  onLabelsChange?: (conversationId: string, labels: Tag[]) => void;
  /** Same, for the contact's own tags. */
  onContactTagsChange?: (contactId: string, tags: Tag[]) => void;
  /** Called after an inline edit of a contact field saves. */
  onContactUpdated?: (contactId: string, patch: Partial<Contact>) => void;
  /** Called after a suppression rule is added, so the inbox can remove the conversation. */
  onConversationSuppressed?: (conversationId: string) => void;
  /** The open conversation's messages: the Knowledge tab suggests articles
   *  from what the customer just wrote. */
  messages?: Message[];
}

export function ContactSidebar({
  contact,
  conversationId = null,
  channelType = null,
  labels = [],
  onLabelsChange,
  onContactTagsChange,
  onContactUpdated,
  onConversationSuppressed,
  messages = [],
}: ContactSidebarProps) {
  const tSidebar = useTranslations("Inbox.sidebar");
  const tKnowledge = useTranslations("Knowledge.agent");
  const tThread = useTranslations("Inbox.messageThread");

  const [tab, setTab] = useState<"contact" | "knowledge">("contact");
  const [copied, setCopied] = useState(false);
  const [deals, setDeals] = useState<Deal[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  // Tag/label writes go through the API (audit + automation triggers), one
  // at a time — `busy` ignores a second click while one is in flight.
  const [busy, setBusy] = useState(false);
  const canEdit = useCapability("contacts.edit");
  // Conversation labels are conversation work, not contact data: conversations.manage.
  const canManageConv = useCapability("conversations.manage");
  // The link goes to Settings, which also needs menu.settings.
  const canOpenSettings = useCapability("menu.settings");
  const canManageFields = useCapability("settings.workspace") && canOpenSettings;
  const { contactTags: tagOptions, conversationLabels: labelOptions } = useTags();

  // Email suppression quick-add state
  const [suppressOpen, setSuppressOpen] = useState(false);
  const [suppressPattern, setSuppressPattern] = useState<'email' | 'domain'>('domain');
  const [suppressMode, setSuppressMode] = useState<'hard' | 'soft'>('soft');
  const [suppressSaving, setSuppressSaving] = useState(false);

  const contactId = contact?.id ?? null;
  const fetchContactData = useCallback(async () => {
    if (!contactId) return;

    // Fetch deals and tags in parallel (notes live in the column beside the chat).
    const [dealsJson, tagsJson] = await Promise.all([
      fetch(`/api/deals?contactId=${encodeURIComponent(contactId)}&with_stage=true&limit=50`)
        .then((r) => r.json()).catch(() => ({})),
      fetch(`/api/contacts/${contactId}/tags?details=true`)
        .then((r) => r.json()).catch(() => ({})),
    ]);

    if (dealsJson.deals) setDeals(dealsJson.deals);
    if (tagsJson.tags) setTags(tagsJson.tags as Tag[]);
    // Keyed on the id, not the object: the inbox page re-creates the
    // contact whenever its tags change, which must not refetch deals.
  }, [contactId]);

  // Load on contact change. setContactData/setTags run inside async
  // Supabase callbacks, not synchronously in the effect body.
  useEffect(() => {
    fetchContactData();
  }, [fetchContactData]);

  const handleToggleTag = useCallback(
    async (tag: Tag) => {
      if (!contactId || busy) return;
      const selected = tags.some((t) => t.id === tag.id);
      setBusy(true);
      try {
        if (selected) await deleteContactTag(contactId, tag.id);
        else await addContactTag(contactId, tag.id);
        const next = selected ? tags.filter((t) => t.id !== tag.id) : [...tags, tag];
        setTags(next);
        onContactTagsChange?.(contactId, next);
      } catch (err) {
        console.error("Failed to update contact tag:", err);
        toast.error(tSidebar("tagUpdateFailed"));
      } finally {
        setBusy(false);
      }
    },
    [contactId, busy, tags, onContactTagsChange, tSidebar],
  );

  const handleToggleLabel = useCallback(
    async (label: Tag) => {
      if (!conversationId || busy) return;
      const selected = labels.some((l) => l.id === label.id);
      setBusy(true);
      try {
        if (selected) await deleteConversationLabel(conversationId, label.id);
        else await addConversationLabel(conversationId, label.id);
        onLabelsChange?.(
          conversationId,
          selected ? labels.filter((l) => l.id !== label.id) : [...labels, label],
        );
      } catch (err) {
        console.error("Failed to update conversation label:", err);
        toast.error(tSidebar("labelUpdateFailed"));
      } finally {
        setBusy(false);
      }
    },
    [conversationId, busy, labels, onLabelsChange, tSidebar],
  );

  const handleCopyPhone = useCallback(async () => {
    // Copies whatever the row displays — a BSUID-only contact has no
    // phone number to copy, but its @username still identifies them.
    const handle = contact ? contactHandle(contact) : '';
    if (!handle) return;
    await navigator.clipboard.writeText(handle);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    // Dep is the whole `contact` object (not `contact?.phone`) so the
    // React Compiler's inference agrees with the manual dep list —
    // fixes the `preserve-manual-memoization` lint error.
  }, [contact]);

  const handleAddSuppression = useCallback(async () => {
    if (!contact?.email) return;
    setSuppressSaving(true);
    const domain = contact.email.split('@')[1] ?? '';
    const pattern = suppressPattern === 'domain' ? domain : contact.email;
    const description = suppressPattern === 'domain'
      ? `All mail from @${domain}`
      : `From ${contact.email}`;
    try {
      const res = await fetch('/api/account/email-suppression', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pattern,
          pattern_type: suppressPattern,
          mode: suppressMode,
          reason: description,
          added_from: 'inbox',
          added_from_description: `Added from inbox conversation with ${contact.email}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? 'Failed to add rule');
        return;
      }
      const count: number = data.suppressed_count ?? 0;
      toast.success(count > 0
        ? `Suppression rule added — ${count} conversation${count !== 1 ? 's' : ''} closed`
        : 'Suppression rule added'
      );
      setSuppressOpen(false);
      if (conversationId) onConversationSuppressed?.(conversationId);
    } catch {
      toast.error('Failed to add suppression rule');
    } finally {
      setSuppressSaving(false);
    }
  }, [contact, suppressPattern, suppressMode, conversationId, onConversationSuppressed]);

  if (!contact) {
    return (
      <div className="flex h-full w-full items-center justify-center border-l border-border bg-card">
        <p className="text-sm text-muted-foreground">{tThread("selectConversation")}</p>
      </div>
    );
  }

  const displayName = contact.name || contactHandle(contact);
  const initials = displayName.charAt(0).toUpperCase();

  return (
    <div className="flex h-full min-h-0 w-full flex-col border-l border-border bg-card">
      {/* Contact | Knowledge. (Tickets and notes keep their own column.) */}
      <div role="tablist" className="flex shrink-0 border-b border-border px-2 pt-1.5">
        {(["contact", "knowledge"] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={
              tab === id
                ? "flex-1 border-b-2 border-primary px-2 pb-1.5 text-xs font-semibold text-foreground"
                : "flex-1 border-b-2 border-transparent px-2 pb-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
            }
          >
            {id === "contact" ? tKnowledge("tabContact") : tKnowledge("tabKnowledge")}
          </button>
        ))}
      </div>
      {tab === "knowledge" ? (
        <div className="min-h-0 flex-1">
          <KnowledgeTab
            messages={messages}
            contactLanguage={contact.language ?? null}
            hasConversation={!!conversationId}
          />
        </div>
      ) : (
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          {/* Contact Info */}
          <div className="flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted text-lg font-semibold text-foreground">
              {contact.avatar_url ? (
                <img
                  src={contact.avatar_url}
                  alt={displayName}
                  className="h-16 w-16 rounded-full object-cover"
                />
              ) : (
                initials
              )}
            </div>
            <h3 className="mt-3 text-sm font-semibold text-foreground">
              {displayName}
            </h3>
            {contact.company && (
              <p className="text-xs text-muted-foreground">{contact.company}</p>
            )}
            {/* Exclude from inbox — email channel only */}
            {channelType === 'email' && contact.email && (
              <button
                type="button"
                onClick={() => setSuppressOpen(true)}
                className="mt-2 flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                title="Exclude this sender from your inbox"
              >
                <EyeOff className="h-3 w-3" />
                Exclude from inbox
              </button>
            )}
          </div>

          {/* Suppress-email dialog */}
          {channelType === 'email' && contact.email && (
            <Dialog open={suppressOpen} onOpenChange={setSuppressOpen}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Exclude from inbox</DialogTitle>
                  <DialogDescription>
                    Add a suppression rule so future emails from this sender don&apos;t appear in your inbox.
                    Existing open conversations matching the rule will be closed automatically.
                  </DialogDescription>
                </DialogHeader>
                <div className="grid gap-4 py-2">
                  <div className="grid gap-2">
                    <Label>Suppress</Label>
                    <div className="grid gap-1.5">
                      {[
                        { value: 'domain' as const, label: `All mail from @${contact.email.split('@')[1] ?? ''}` },
                        { value: 'email' as const, label: `Only this address (${contact.email})` },
                      ].map(opt => (
                        <label key={opt.value} className="flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 text-sm transition-colors hover:bg-muted/50 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                          <input
                            type="radio"
                            name="suppressPattern"
                            value={opt.value}
                            checked={suppressPattern === opt.value}
                            onChange={() => setSuppressPattern(opt.value)}
                            className="mt-0.5 accent-primary"
                          />
                          <span className="min-w-0 break-all">{opt.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label>Mode</Label>
                    <div className="grid gap-1.5">
                      {[
                        { value: 'soft' as const, label: 'Soft', description: 'Close existing conversations, but allow new ones' },
                        { value: 'hard' as const, label: 'Hard', description: 'Never create a conversation from this sender' },
                      ].map(opt => (
                        <label key={opt.value} className="flex cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2.5 text-sm transition-colors hover:bg-muted/50 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
                          <input
                            type="radio"
                            name="suppressMode"
                            value={opt.value}
                            checked={suppressMode === opt.value}
                            onChange={() => setSuppressMode(opt.value)}
                            className="mt-0.5 accent-primary"
                          />
                          <div className="min-w-0">
                            <span className="font-medium">{opt.label}</span>
                            <span className="text-muted-foreground"> — {opt.description}</span>
                          </div>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setSuppressOpen(false)}>Cancel</Button>
                  <Button onClick={handleAddSuppression} disabled={suppressSaving}>
                    {suppressSaving && <Loader2 className="size-4 animate-spin" />}
                    Add rule
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}

          {/* AI summary of this conversation, on demand. */}
          {conversationId ? <ConversationSummaryCard key={conversationId} conversationId={conversationId} /> : null}

          {/* Contact fields — click a value to edit. Language is the
              customer's preferred conversation language (AI answers in it). */}
          <div className="mt-4">
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <User className="h-3 w-3" />
              <span className="flex-1">{tSidebar("contactFields")}</span>
              {canManageFields ? (
                <Link
                  href="/settings?tab=fields"
                  className="text-[10px] font-medium normal-case tracking-normal text-primary hover:underline"
                >
                  {tSidebar("manageFields")}
                </Link>
              ) : null}
            </div>
            <div className="mt-1">
              <ContactFieldsCard
                contact={contact}
                canEdit={canEdit}
                onUpdated={(id, patch) => onContactUpdated?.(id, patch)}
                phoneAction={
                  contactHandle(contact) ? (
                    <button
                      type="button"
                      onClick={handleCopyPhone}
                      aria-label={tSidebar("copyPhone")}
                      title={tSidebar("copyPhone")}
                      className="shrink-0 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      {copied ? <Check className="h-3 w-3 text-primary" /> : <Copy className="h-3 w-3" />}
                    </button>
                  ) : null
                }
              />
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Tags — about the person; colour-coded, and shown on the
              conversation list too. */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <TagIcon className="h-3 w-3" />
              <span className="flex-1">{tSidebar("tags")}</span>
              <TagPicker
                options={tagOptions}
                selectedIds={new Set(tags.map((t) => t.id))}
                onToggle={handleToggleTag}
                disabled={busy || !canEdit}
                disabledReason={canEdit ? undefined : readOnlyTitle("edit contacts")}
                addLabel={tSidebar("addTag")}
                searchPlaceholder={tSidebar("searchTags")}
                emptyLabel={tSidebar("noTagsDefined")}
                noMatchesLabel={tSidebar("noMatches")}
              />
            </div>
            <div className="mt-2 flex flex-wrap gap-1">
              {tags.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noTags")}</p>
              ) : (
                tags.map((tag) => (
                  <TagChip
                    key={tag.id}
                    tag={tag}
                    kind="tag"
                    onRemove={canEdit ? () => handleToggleTag(tag) : undefined}
                    removeLabel={tSidebar("removeTag", { name: tag.name })}
                  />
                ))
              )}
            </div>
          </div>

          {/* Conversation labels — about this conversation's topic. */}
          {conversationId ? (
            <>
              <div className="my-4 border-t border-border" />
              <div>
                <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <Bookmark className="h-3 w-3" />
                  <span className="flex-1">{tSidebar("labels")}</span>
                  <TagPicker
                    options={labelOptions}
                    selectedIds={new Set(labels.map((l) => l.id))}
                    onToggle={handleToggleLabel}
                    disabled={busy || !canManageConv}
                    disabledReason={canManageConv ? undefined : readOnlyTitle("manage conversations")}
                    addLabel={tSidebar("addLabel")}
                    searchPlaceholder={tSidebar("searchLabels")}
                    emptyLabel={tSidebar("noLabelsDefined")}
                    noMatchesLabel={tSidebar("noMatches")}
                  />
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {labels.length === 0 ? (
                    <p className="px-1 text-xs text-muted-foreground">{tSidebar("noLabels")}</p>
                  ) : (
                    labels.map((label) => (
                      <TagChip
                        key={label.id}
                        tag={label}
                        kind="label"
                        onRemove={canManageConv ? () => handleToggleLabel(label) : undefined}
                        removeLabel={tSidebar("removeLabel", { name: label.name })}
                      />
                    ))
                  )}
                </div>
              </div>
            </>
          ) : null}

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Active Deals */}
          <div>
            <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
              <DollarSign className="h-3 w-3" />
              {tSidebar("deals")}
            </div>
            <div className="mt-2 space-y-2">
              {deals.length === 0 ? (
                <p className="px-1 text-xs text-muted-foreground">{tSidebar("noDeals")}</p>
              ) : (
                deals.map((deal) => (
                  <div
                    key={deal.id}
                    className="rounded-lg bg-muted px-3 py-2"
                  >
                    <p className="text-sm font-medium text-foreground">
                      {deal.title}
                    </p>
                    <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                      <span>
                        {deal.currency ?? "$"}
                        {deal.value.toLocaleString()}
                      </span>
                      {deal.stage && (
                        <span
                          className="rounded-full px-1.5 py-0.5 text-[10px]"
                          style={{
                            backgroundColor: `${deal.stage.color}20`,
                            color: deal.stage.color,
                          }}
                        >
                          {deal.stage.name}
                        </span>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Divider */}
          <div className="my-4 border-t border-border" />

          {/* Session log (migration 065) */}
          <ConversationSessionLog conversationId={conversationId} />
        </div>
      </ScrollArea>
      )}
    </div>
  );
}
