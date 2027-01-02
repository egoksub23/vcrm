"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { playChime } from "@/lib/sounds/chime";
import { useOnQueuedSent, useOutboxOwner } from "@/hooks/use-sembang-outbox";
import { queueMessage } from "@/lib/sembang/outbox";
import { OutboxList } from "./outbox-list";
import { format } from "date-fns";
import { toast } from "sonner";
import {
  Archive,
  ArrowLeft,
  Bell,
  BellOff,
  Bookmark,
  Check,
  CheckSquare,
  Hash,
  Link2,
  Loader2,
  Lock,
  MessageSquareText,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Pin,
  Search as SearchIcon,
  Users,
  Bot,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PersonAvatar } from "@/components/tickets/ticket-visuals";
import { useAuth } from "@/hooks/use-auth";
import { useAccountMembers } from "@/hooks/use-account-members";
import { hasMinRole } from "@/lib/auth/roles";
import { cn } from "@/lib/utils";
import { useSembangChannelRealtime } from "@/hooks/use-sembang-realtime";
import { useTypingIndicator } from "@/hooks/use-typing-indicator";
import { useSembangPresence } from "@/hooks/use-sembang-presence";
import { MessageComposer, type MessageComposerHandle, type PendingSembangAttachment } from "./message-composer";
import { MembersPanel } from "./members-panel";
import { VisibilityDialog } from "./visibility-dialog";
import { useAccountSse } from "@/hooks/use-account-sse";
import { AgentsDialog } from "./agents-dialog";
import { MessageRow } from "./message-row";
import { ThreadPanel } from "./thread-panel";
import { PinsTabBody } from "./pins-panel";
import { TasksTabBody } from "./tasks-panel";
import { ChannelResourcesTabBody } from "./channel-resources-panel";
import { ScheduleMeetingDialog } from "./schedule-meeting-dialog";
import {
  addMessageToTask,
  editMessage,
  reactToMessage,
  removeMessage,
  toggleMessagePin,
  toggleMessageStar,
} from "@/lib/sembang/message-actions";
import type {
  SembangChannel,
  SembangMember,
  SembangMessage,
  SembangPin,
  SembangReactionSummary,
  SembangTask,
  SembangTaskStatus,
} from "@/types";

const MESSAGES_PAGE_SIZE = 50;
const MEETING_URL = "https://meet.google.com/new";
const SEARCH_DEBOUNCE_MS = 300;

/** Bolds the first case-insensitive match of `query` inside `text` — used
 *  for the search popover's result snippets (server does no ranking or
 *  highlighting, per SPEC-P1.md's frontend item 8). */
function boldMatch(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <strong className="font-semibold text-foreground">{text.slice(idx, idx + q.length)}</strong>
      {text.slice(idx + q.length)}
    </>
  );
}

/** Slack-style content tabs next to the channel name. Members is
 *  deliberately not one of these — it stays a header button + Sheet,
 *  matching Slack's own header (member count sits apart from the
 *  content tabs there too). */
type ChannelTab = "messages" | "pins" | "tasks" | "files" | "links" | "bookmarks";

interface ChannelThreadProps {
  channelId: string | null;
  /** Mobile back button — deselects the active channel. `lg:hidden`,
   *  exactly like message-thread.tsx's `onBack`. */
  onBack?: () => void;
  /** Fired once the channel is marked read server-side, so the page can
   *  optimistically zero the sidebar's unread badge. */
  onChannelRead?: (channelId: string) => void;
  /** Migration 100. Fired once "Archive channel" succeeds — the page
   *  drops the channel from the sidebar list and clears the selection
   *  (same shape as an existing "channel no longer accessible" path). */
  onChannelArchived?: (channelId: string) => void;
}

export function ChannelThread({ channelId, onBack, onChannelRead, onChannelArchived }: ChannelThreadProps) {
  const t = useTranslations("Sembang.thread");
  const tVisibility = useTranslations("Sembang.visibility");
  const tTasksPanel = useTranslations("Sembang.tasksPanel");
  const outboxOwner = useOutboxOwner();
  const { user, profile, accountRole } = useAuth();
  const { members: accountMembers } = useAccountMembers();

  const [channel, setChannel] = useState<SembangChannel | null>(null);
  const [channelError, setChannelError] = useState(false);
  const [messages, setMessages] = useState<SembangMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [hasMoreEarlier, setHasMoreEarlier] = useState(false);
  const [members, setMembers] = useState<SembangMember[] | null>(null);
  const [membersPanelOpen, setMembersPanelOpen] = useState(false);
  const [visibilityOpen, setVisibilityOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [joining, setJoining] = useState(false);

  // ---- P1: pins / tasks / thread / search / topic editing --------------
  const [pins, setPins] = useState<SembangPin[] | null>(null);
  const [unpinningId, setUnpinningId] = useState<string | null>(null);

  const [tasks, setTasks] = useState<SembangTask[] | null>(null);
  const [creatingTask, setCreatingTask] = useState(false);
  const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null);

  // Slack-style persistent tabs next to the channel name — replaces the
  // earlier "buttons that pop a sliding Sheet" pattern for everything
  // that isn't Members (Members stays a header button + Sheet, same as
  // Slack keeps its member count separate from the content tabs).
  const [activeTab, setActiveTab] = useState<ChannelTab>("messages");

  // ---- P4: Schedule a meeting — self-fetched connection status inside
  // the dialog, this component only owns whether it's open. --------------
  const [scheduleMeetingOpen, setScheduleMeetingOpen] = useState(false);

  // Only `.id` is ever read from the open thread's parent (ThreadPanel
  // fetches the full parent + replies itself from `parentMessageId`), so
  // this holds just the id rather than a full `SembangMessage` — which
  // lets the "↪ replied to a thread" context line (migration 101) open a
  // thread it only has a `parentPreview.id` for, without needing a full
  // message object to satisfy the state's type.
  const [threadParentId, setThreadParentId] = useState<string | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SembangMessage[] | null>(null);
  const [searching, setSearching] = useState(false);

  const [editingTopic, setEditingTopic] = useState(false);
  const [topicDraft, setTopicDraft] = useState("");
  const [savingTopic, setSavingTopic] = useState(false);

  // ---- P2: DM header label / archive channel ----------------------------
  const [archiving, setArchiving] = useState(false);

  // ---- P3: mute toggle ----------------------------------------------------
  const [muting, setMuting] = useState(false);

  // ---- Typing indicator + per-room presence (ephemeral, no DB) ------------
  const userName = profile?.full_name ?? user?.email ?? "";
  const userAvatar = (profile as unknown as { avatar_url?: string } | null)?.avatar_url ?? null;
  const { typingUsers, notifyTyping } = useTypingIndicator(channelId, user?.id ?? null, userName);
  const { presentUsers } = useSembangPresence(channelId, user?.id ?? null, userName, userAvatar);

  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<MessageComposerHandle>(null);
  const suppressAutoScrollRef = useRef(false);
  // "Jump to new messages" — the id of the last message we last reacted to,
  // so a merge that doesn't actually change the bottom message (a reaction
  // refetch, an edit) is never mistaken for a new arrival.
  const prevLastIdRef = useRef<string | null>(null);
  const [unseenCount, setUnseenCount] = useState(0);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setUnseenCount(0);
  }, []);

  const handleThreadScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) setUnseenCount(0);
  }, []);

  // ---- Channel detail --------------------------------------------------
  useEffect(() => {
    if (!channelId) {
      setChannel(null);
      return;
    }
    let cancelled = false;
    setChannelError(false);
    (async () => {
      try {
        const res = await fetch(`/api/sembang/channels/${channelId}`, { cache: "no-store" });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setChannel(null);
          setChannelError(true);
          return;
        }
        setChannel(data.channel as SembangChannel);
      } catch {
        if (!cancelled) {
          setChannel(null);
          setChannelError(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [channelId]);

  useEffect(() => {
    setEditingTopic(false);
    setThreadParentId(null);
    setSearchOpen(false);
    setActiveTab("messages");
    // A different channel's first paint should always land at the bottom,
    // never be mistaken for "new messages arrived while reading history".
    prevLastIdRef.current = null;
    setUnseenCount(0);
  }, [channelId]);

  // Someone else renaming it, or changing who can see it, shows without reselecting.
  useAccountSse(
    "sembang_channels",
    channelId
      ? (payload) => {
          const row = payload.new as { id?: string; name?: string; topic?: string | null; is_private?: boolean };
          if (row.id !== channelId || typeof row.is_private !== "boolean") return;
          const isPrivate = row.is_private;
          setChannel((prev) =>
            prev && prev.id === row.id ? { ...prev, isPrivate, name: row.name ?? prev.name, topic: row.topic ?? null } : prev,
          );
        }
      : undefined,
    !!channelId,
  );

  // The service worker asks before alerting: nothing pops up for the channel on screen.
  useEffect(() => {
    if (!channelId || !("serviceWorker" in navigator)) return;
    const answer = (event: MessageEvent) => {
      if (event.data?.type !== "sembang:viewing?") return;
      event.ports[0]?.postMessage(event.data.channelId === channelId && document.visibilityState === "visible");
    };
    navigator.serviceWorker.addEventListener("message", answer);
    navigator.serviceWorker.startMessages();
    return () => navigator.serviceWorker.removeEventListener("message", answer);
  }, [channelId]);

  // ---- Members -----------------------------------------------------------
  const fetchMembers = useCallback(async () => {
    if (!channelId) return;
    try {
      const res = await fetch(`/api/sembang/channels/${channelId}/members`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setMembers((data.members as SembangMember[]) ?? []);
    } catch {
      // Best-effort — the members button/panel just stays at its last value.
    }
  }, [channelId]);

  useEffect(() => {
    setMembers(null);
    void fetchMembers();
  }, [fetchMembers]);

  // ---- Pins / tasks --------------------------------------------------------
  const fetchPins = useCallback(async () => {
    if (!channelId) return;
    try {
      const res = await fetch(`/api/sembang/channels/${channelId}/pins`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setPins((data.pins as SembangPin[]) ?? []);
    } catch {
      // Best-effort — the Pinned button/panel just stays at its last value.
    }
  }, [channelId]);

  const fetchTasks = useCallback(async () => {
    if (!channelId) return;
    try {
      const res = await fetch(`/api/sembang/channels/${channelId}/tasks`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok) setTasks((data.tasks as SembangTask[]) ?? []);
    } catch {
      // Best-effort — the Tasks button/panel just stays at its last value.
    }
  }, [channelId]);

  useEffect(() => {
    setPins(null);
    setTasks(null);
    void fetchPins();
    void fetchTasks();
  }, [fetchPins, fetchTasks]);

  const pinnedMessageIds = useMemo(() => new Set((pins ?? []).map((p) => p.messageId)), [pins]);

  // ---- Messages -----------------------------------------------------------
  const fetchMessages = useCallback(
    async (before?: string): Promise<SembangMessage[]> => {
      if (!channelId) return [];
      const params = new URLSearchParams({ limit: String(MESSAGES_PAGE_SIZE) });
      if (before) params.set("before", before);
      const res = await fetch(`/api/sembang/channels/${channelId}/messages?${params.toString()}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      return (data.messages as SembangMessage[]) ?? [];
    },
    [channelId],
  );

  const mergeMessages = useCallback((incoming: SembangMessage[]) => {
    setMessages((prev) => {
      const map = new Map(prev.map((m) => [m.id, m]));
      for (const m of incoming) map.set(m.id, m);
      return Array.from(map.values()).sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      );
    });
  }, []);

  useEffect(() => {
    if (!channelId) {
      setMessages([]);
      setHasMoreEarlier(false);
      return;
    }
    let cancelled = false;
    setMessagesLoading(true);
    setMessagesError(false);
    fetchMessages()
      .then((fresh) => {
        if (cancelled) return;
        setMessages(fresh);
        setHasMoreEarlier(fresh.length >= MESSAGES_PAGE_SIZE);
      })
      .catch(() => {
        if (!cancelled) setMessagesError(true);
      })
      .finally(() => {
        if (!cancelled) setMessagesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [channelId, fetchMessages]);

  const handleLoadEarlier = useCallback(async () => {
    if (!channelId || messages.length === 0 || loadingEarlier) return;
    setLoadingEarlier(true);
    suppressAutoScrollRef.current = true;
    try {
      const older = await fetchMessages(messages[0].createdAt);
      mergeMessages(older);
      setHasMoreEarlier(older.length >= MESSAGES_PAGE_SIZE);
    } catch {
      toast.error(t("loadFailed"));
    } finally {
      setLoadingEarlier(false);
    }
  }, [channelId, messages, loadingEarlier, fetchMessages, mergeMessages, t]);

  // Auto-scroll to bottom on new messages — but only when a message was
  // actually appended at the bottom (not a reaction/edit refetch, which
  // also replaces the `messages` array), and only when that wouldn't yank
  // the view away from history the user is currently reading: force-scroll
  // when already near the bottom, sending your own message, or this is the
  // channel's first paint; otherwise show the "jump to new messages" pill
  // instead. Suppressed right after "load earlier" prepends older ones.
  useEffect(() => {
    const el = scrollRef.current;
    const last = messages[messages.length - 1];

    if (suppressAutoScrollRef.current) {
      suppressAutoScrollRef.current = false;
      prevLastIdRef.current = last?.id ?? prevLastIdRef.current;
      return;
    }

    const isFirstPaint = prevLastIdRef.current === null;
    const isNewAppend = !!last && last.id !== prevLastIdRef.current;
    prevLastIdRef.current = last?.id ?? prevLastIdRef.current;

    if (!el || !isNewAppend) return;

    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    const isSelf = last.authorId === user?.id;

    if (isFirstPaint || nearBottom || isSelf) {
      el.scrollTop = el.scrollHeight;
      setUnseenCount(0);
    } else {
      setUnseenCount((c) => c + 1);
    }
  }, [messages, user?.id]);

  // ---- Realtime: messages (+ replies), reactions, pins, tasks ------------
  useSembangChannelRealtime({
    channelId,
    onMessageEvent: (event) => {
      if (event.eventType === "INSERT") {
        const row = event.new;
        if (row.parent_message_id) {
          // A reply to a top-level message — replies never show inline
          // (see the backend's `.is('parent_message_id', null)` filter),
          // so just keep the "N replies" affordance live. Our own reply is
          // bumped by `handleReplyPosted` instead, mirroring the existing
          // "skip self-authored inserts" convention below (the realtime
          // payload has no author/reactions join to render with either way).
          if (row.author_id === user?.id) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === row.parent_message_id
                ? { ...m, replyCount: (m.replyCount ?? 0) + 1, lastReplyAt: row.created_at }
                : m,
            ),
          );
          return;
        }
        // Our own sends are appended straight from the POST response;
        // only refetch for messages that arrived from someone else (the
        // realtime payload has no author/attachments join to render with).
        if (row.author_id === user?.id) return;
        playChime();
        void fetchMessages()
          .then(mergeMessages)
          .catch(() => {});
      } else if (event.eventType === "UPDATE") {
        const row = event.new;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === row.id
              ? {
                  ...m,
                  body: row.body,
                  editedAt: row.edited_at ?? m.editedAt,
                  deletedAt: row.deleted_at,
                  deletedBy: row.deleted_by,
                }
              : m,
          ),
        );
      }
    },
    onReactionEvent: (event) => {
      const row = event.eventType === "DELETE" ? event.old : event.new;
      const messageId = row?.message_id;
      const actorId = row?.user_id;
      if (!messageId || actorId === user?.id) return; // our own toggle already patched local state
      if (messages.some((m) => m.id === messageId)) {
        void fetchMessages()
          .then(mergeMessages)
          .catch(() => {});
      }
    },
    onPinEvent: () => {
      void fetchPins();
    },
    onTaskEvent: () => {
      void fetchTasks();
    },
    onLinkPreviewEvent: (event) => {
      const messageId = event.new?.message_id;
      if (!messageId) return;
      if (messages.some((m) => m.id === messageId)) {
        void fetchMessages()
          .then(mergeMessages)
          .catch(() => {});
      }
    },
  });

  // ---- Mark read: on open, and whenever the message list grows while
  // the thread stays open. Skipped for a public channel the caller can
  // see but hasn't joined — there's no membership row to mark read yet. --
  const onChannelReadRef = useRef(onChannelRead);
  useEffect(() => {
    onChannelReadRef.current = onChannelRead;
  });
  useEffect(() => {
    if (!channelId || !channel || !channel.memberRole) return;
    fetch(`/api/sembang/channels/${channelId}/read`, { method: "POST" }).catch(() => {});
    onChannelReadRef.current?.(channelId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelId, channel?.memberRole, messages.length]);

  // Messages queued offline reach the list by refetching (realtime skips our own inserts).
  useOnQueuedSent((sent) => {
    if (sent.some((i) => i.channelId === channelId)) {
      void fetchMessages().then(mergeMessages).catch(() => {});
    }
  });

  // ---- Join (public channel, not yet a member) --------------------------
  const handleJoin = useCallback(async () => {
    if (!channelId || !user?.id || joining) return;
    setJoining(true);
    try {
      const res = await fetch(`/api/sembang/channels/${channelId}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userIds: [user.id] }),
      });
      // The route can return 200 OR 207 (partial) — both are `res.ok`
      // (207 is a 2xx status), so success must be read from `added`,
      // not the HTTP status alone.
      const data = (await res.json().catch(() => ({}))) as {
        added?: string[];
        failed?: { userId: string; error: string }[];
        error?: string;
      };
      if (!res.ok || !data.added?.includes(user.id)) {
        toast.error(data.failed?.[0]?.error || data.error || t("joinFailed"));
        return;
      }
      setChannel((prev) => (prev ? { ...prev, memberRole: "member" } : prev));
      void fetchMembers();
    } catch {
      toast.error(t("joinFailed"));
    } finally {
      setJoining(false);
    }
  }, [channelId, user?.id, joining, t, fetchMembers]);

  // ---- Quote reply (main thread) ------------------------------------------
  const handleQuoteReply = useCallback((message: SembangMessage) => {
    const authorName =
      accountMembers.find((m) => m.user_id === message.authorId)?.full_name ?? message.authorId;
    composerRef.current?.quoteMessage({ id: message.id, authorName, body: message.body ?? "" });
  }, [accountMembers]);

  // ---- Send / edit / remove message ---------------------------------------
  const handleSendMessage = useCallback(
    async (
      body: string,
      mentions: string[],
      attachments: PendingSembangAttachment[],
      parentMessageId?: string,
      alsoInChannel?: boolean,
      quotedMessageId?: string,
    ): Promise<boolean> => {
      if (!channelId) return false;

      const payload = {
        body,
        mentions,
        attachments: attachments.length > 0 ? attachments : undefined,
        parentMessageId,
        alsoInChannel,
        quotedMessageId,
      };

      // Offline: keep it to send later. If it can't be stored, the fetch below fails visibly.
      if (!navigator.onLine && outboxOwner && queueMessage(outboxOwner, channelId, payload)) {
        toast.info(t("savedOffline"));
        return true;
      }

      try {
        const res = await fetch(`/api/sembang/channels/${channelId}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data?.error || t("sendFailed"));
          return false;
        }
        const message = data.message as SembangMessage | undefined;
        if (message) {
          setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
        } else {
          void fetchMessages().then(mergeMessages).catch(() => {});
        }
        return true;
      } catch {
        toast.error(t("sendFailed"));
        return false;
      }
    },
    [channelId, t, fetchMessages, mergeMessages, outboxOwner],
  );

  /** action: 'edit' — author-only, PATCH .../messages/[id]. Resolves to the
   *  updated message on success so callers (this list, and thread-panel.tsx
   *  for the same message shown in an open thread) can patch local state. */
  const handleEditMessage = useCallback(
    async (messageId: string, body: string): Promise<SembangMessage | null> => {
      if (!channelId) return null;
      const result = await editMessage(channelId, messageId, body);
      if (!result.ok) {
        toast.error(result.error || t("editFailed"));
        return null;
      }
      setMessages((prev) => prev.map((m) => (m.id === messageId ? result.message : m)));
      return result.message;
    },
    [channelId, t],
  );

  /** action: 'remove' — soft-delete. Works for either the author deleting
   *  their own message or a moderator/admin removing someone else's; RLS
   *  (migration 099) sorts out which policy applied, this just attempts the
   *  PATCH and surfaces a 403 if neither matched. */
  const handleRemoveMessage = useCallback(
    async (messageId: string): Promise<SembangMessage | null> => {
      if (!channelId) return null;
      const result = await removeMessage(channelId, messageId);
      if (!result.ok) {
        toast.error(result.error || t("removeMessageFailed"));
        return null;
      }
      if (result.message) {
        setMessages((prev) => prev.map((m) => (m.id === messageId ? result.message! : m)));
        return result.message;
      }
      // Fallback for a route that doesn't echo the message back.
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId ? { ...m, deletedAt: new Date().toISOString(), deletedBy: user?.id ?? null } : m,
        ),
      );
      return null;
    },
    [channelId, t, user?.id],
  );

  // ---- Reactions -----------------------------------------------------------
  const handleReact = useCallback(
    async (messageId: string, emoji: string): Promise<SembangReactionSummary[] | null> => {
      if (!channelId) return null;
      const result = await reactToMessage(channelId, messageId, emoji);
      if (!result.ok) {
        toast.error(result.error || t("reactFailed"));
        return null;
      }
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, reactions: result.reactions } : m)));
      return result.reactions;
    },
    [channelId, t],
  );

  // ---- Pins -----------------------------------------------------------
  const handleTogglePin = useCallback(
    async (message: SembangMessage, pinned: boolean) => {
      if (!channelId) return;
      const result = await toggleMessagePin(channelId, message.id, pinned);
      if (!result.ok) {
        toast.error(result.error || (pinned ? t("unpinFailed") : t("pinFailed")));
        return;
      }
      void fetchPins();
    },
    [channelId, t, fetchPins],
  );

  const handleUnpinFromPanel = useCallback(
    async (messageId: string) => {
      if (!channelId || unpinningId) return;
      setUnpinningId(messageId);
      try {
        const res = await fetch(`/api/sembang/channels/${channelId}/messages/${messageId}/pin`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          toast.error(data?.error || t("unpinFailed"));
          return;
        }
        setPins((prev) => (prev ?? []).filter((p) => p.messageId !== messageId));
      } catch {
        toast.error(t("unpinFailed"));
      } finally {
        setUnpinningId(null);
      }
    },
    [channelId, unpinningId, t],
  );

  // ---- Tasks -----------------------------------------------------------
  const handleAddToTask = useCallback(
    async (message: SembangMessage) => {
      if (!channelId) return;
      const result = await addMessageToTask(channelId, message);
      if (!result.ok) {
        toast.error(result.error || t("addToTasksFailed"));
        return;
      }
      if (result.task) setTasks((prev) => [...(prev ?? []), result.task!]);
      setActiveTab("tasks");
      toast.success(t("addedToTasks"));
    },
    [channelId, t],
  );

  const handleCreateTask = useCallback(
    async (title: string) => {
      if (!channelId) return;
      setCreatingTask(true);
      try {
        const res = await fetch(`/api/sembang/channels/${channelId}/tasks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data?.error || tTasksPanel("createFailed"));
          return;
        }
        const task = data.task as SembangTask | undefined;
        if (task) setTasks((prev) => [...(prev ?? []), task]);
      } catch {
        toast.error(tTasksPanel("createFailed"));
      } finally {
        setCreatingTask(false);
      }
    },
    [channelId, tTasksPanel],
  );

  const handleToggleTaskStatus = useCallback(
    async (task: SembangTask) => {
      if (!channelId) return;
      // Binary quick-toggle: an in_progress task's checkbox marks it done
      // too — reaching in_progress itself is only via the detail
      // dialog's status dropdown.
      const nextStatus: SembangTaskStatus = task.status === "done" ? "open" : "done";
      // Optimistic: flip immediately, revert on failure.
      setTasks((prev) => (prev ?? []).map((tk) => (tk.id === task.id ? { ...tk, status: nextStatus } : tk)));
      try {
        const res = await fetch(`/api/sembang/channels/${channelId}/tasks/${task.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: nextStatus }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || "failed");
        const updated = data.task as SembangTask | undefined;
        if (updated) setTasks((prev) => (prev ?? []).map((tk) => (tk.id === task.id ? updated : tk)));
      } catch {
        setTasks((prev) => (prev ?? []).map((tk) => (tk.id === task.id ? task : tk)));
        toast.error(tTasksPanel("updateFailed"));
      }
    },
    [channelId, tTasksPanel],
  );

  const handleDeleteTask = useCallback(
    async (taskId: string) => {
      if (!channelId || deletingTaskId) return;
      setDeletingTaskId(taskId);
      try {
        const res = await fetch(`/api/sembang/channels/${channelId}/tasks/${taskId}`, { method: "DELETE" });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          toast.error(data?.error || tTasksPanel("deleteFailed"));
          return;
        }
        setTasks((prev) => (prev ?? []).filter((tk) => tk.id !== taskId));
      } catch {
        toast.error(tTasksPanel("deleteFailed"));
      } finally {
        setDeletingTaskId(null);
      }
    },
    [channelId, deletingTaskId, tTasksPanel],
  );

  // ---- Migration 103: task -> ticket bridge -----------------------------
  // TasksPanel already did the PATCH itself (it owns the CreateTicketDialog
  // and needs the response to show a friendly error); this just patches
  // local state once that PATCH has already succeeded.
  const handleTicketLinked = useCallback((taskId: string, ticketId: string, ticketNumber: number) => {
    setTasks((prev) =>
      (prev ?? []).map((tk) => (tk.id === taskId ? { ...tk, ticketId, ticketNumber } : tk)),
    );
  }, []);

  // TaskDetailDialog (migration 121) already PATCHes/POSTs/DELETEs
  // through its own routes and re-fetches its own detail; this just
  // patches the row-list's local copy of the task once that's done, same
  // one-line shape as handleTicketLinked above.
  const handleTaskUpdated = useCallback((updated: SembangTask) => {
    setTasks((prev) => (prev ?? []).map((tk) => (tk.id === updated.id ? updated : tk)));
  }, []);

  // ---- Thread -----------------------------------------------------------
  const handleOpenThread = useCallback((message: SembangMessage) => {
    setThreadParentId(message.id);
  }, []);

  // Migration 101 — the "↪ replied to a thread" context line on a reply
  // mixed into the main timeline via `alsoInChannel` opens the thread for
  // its PARENT (`message.parentPreview.id`), not the reply's own id.
  const handleOpenParentThread = useCallback((parentMessageId: string) => {
    setThreadParentId(parentMessageId);
  }, []);

  const handleReplyPosted = useCallback((parentId: string, reply: SembangMessage) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === parentId ? { ...m, replyCount: (m.replyCount ?? 0) + 1, lastReplyAt: reply.createdAt } : m,
      ),
    );
  }, []);

  // ---- Meeting quick link -------------------------------------------------
  const handleStartMeeting = useCallback(async () => {
    await handleSendMessage(t("meetingMessage", { url: MEETING_URL }), [], []);
  }, [handleSendMessage, t]);

  // ---- P4: Schedule a meeting — posts a confirmation into the channel
  // the same way the instant-meeting link does, once the calendar event
  // itself has already been created server-side. ---------------------------
  const handleMeetingScheduled = useCallback(
    async (meeting: {
      title: string;
      htmlLink: string;
      meetingUrl: string | null;
      when: string;
      attendeeCount: number;
    }) => {
      const link = meeting.meetingUrl || meeting.htmlLink;
      let body = t("scheduledMeetingMessage", { title: meeting.title, when: meeting.when, url: link });
      if (meeting.attendeeCount > 0) {
        body += "\n" + t("scheduledMeetingAttendees", { count: meeting.attendeeCount });
      }
      await handleSendMessage(body, [], []);
    },
    [handleSendMessage, t],
  );

  // ---- Search (within this channel) ---------------------------------------
  useEffect(() => {
    if (!searchOpen) {
      setSearchQuery("");
      setSearchResults(null);
      setSearching(false);
    }
  }, [searchOpen]);

  useEffect(() => {
    if (!searchOpen || !channelId) return;
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    setSearching(true);
    const id = window.setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/sembang/channels/${channelId}/messages?q=${encodeURIComponent(q)}`,
          { cache: "no-store" },
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || "search failed");
        setSearchResults((data.messages as SembangMessage[]) ?? []);
      } catch {
        toast.error(t("searchFailed"));
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [searchOpen, channelId, searchQuery, t]);

  // ---- Topic editing ---------------------------------------------------
  const handleTopicSave = useCallback(async () => {
    if (!channelId || savingTopic) return;
    setSavingTopic(true);
    try {
      const res = await fetch(`/api/sembang/channels/${channelId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: topicDraft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || t("topicSaveFailed"));
        return;
      }
      setChannel(data.channel as SembangChannel);
      setEditingTopic(false);
    } catch {
      toast.error(t("topicSaveFailed"));
    } finally {
      setSavingTopic(false);
    }
  }, [channelId, savingTopic, topicDraft, t]);

  const peopleNames = useMemo(() => accountMembers.map((m) => m.full_name), [accountMembers]);

  // ---- Migration 100: DM header label -------------------------------
  // `SembangChannel` (GET .../channels/[id]) doesn't carry
  // `dmParticipantNames` — only `SembangChannelSummary` (the sidebar RPC)
  // does. `members` is already fetched for every channel regardless of
  // type, so the DM header derives its label from that instead of
  // threading the summary row's fields down from page.tsx.
  const dmOtherMembers = useMemo(
    () => (members ?? []).filter((m) => m.userId !== user?.id),
    [members, user?.id],
  );
  // Header title AND the composer's "Message #<name>" placeholder both need
  // a non-null string — `SembangChannel.name` is nullable for a DM
  // (migration 100), so this is the one place that resolves it either way.
  const channelDisplayName = channel?.isDm
    ? dmOtherMembers.map((m) => m.fullName).join(", ") || t("directMessageFallback")
    : (channel?.name ?? "");

  // ---- Migration 100: star toggle ----------------------------------------
  const handleToggleStar = useCallback(
    (message: SembangMessage, starred: boolean) => {
      if (!channelId) return;
      const nextStarred = !starred;
      // Optimistic — `starredByMe` lives on the message itself (not a
      // separately fetched list like pins), so flip it locally right away
      // and revert on failure; same idea as handleToggleTaskStatus above.
      setMessages((prev) =>
        prev.map((m) => (m.id === message.id ? { ...m, starredByMe: nextStarred } : m)),
      );
      void toggleMessageStar(channelId, message.id, starred).then((result) => {
        if (!result.ok) {
          setMessages((prev) =>
            prev.map((m) => (m.id === message.id ? { ...m, starredByMe: starred } : m)),
          );
          toast.error(starred ? t("unstarFailed") : t("starFailed"));
        }
      });
    },
    [channelId, t],
  );

  // ---- Migration 100: archive channel (channels only, not DMs) ----------
  const handleArchiveChannel = useCallback(async () => {
    if (!channelId || !channel || archiving) return;
    if (!window.confirm(t("archiveConfirm", { name: channel.name ?? "" }))) return;
    setArchiving(true);
    try {
      const res = await fetch(`/api/sembang/channels/${channelId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || t("archiveFailed"));
        return;
      }
      toast.success(t("archived"));
      onChannelArchived?.(channelId);
    } catch {
      toast.error(t("archiveFailed"));
    } finally {
      setArchiving(false);
    }
  }, [channelId, channel, archiving, t, onChannelArchived]);

  // ---- Migration 101: mute toggle (both channels and DMs — muting a
  // noisy DM makes just as much sense as muting a noisy channel, so this
  // is NOT gated on `!isDm` the way Archive is). Same optimistic-flip/
  // revert-on-failure shape as `handleToggleStar` above; `set_sembang_
  // channel_muted` is a self-scoped RPC, so this needs no extra guard
  // beyond "we have a channel and aren't already mid-toggle." -----------
  const handleToggleMute = useCallback(async () => {
    if (!channelId || !channel || muting) return;
    const nextMuted = !channel.muted;
    setChannel((prev) => (prev ? { ...prev, muted: nextMuted } : prev));
    setMuting(true);
    try {
      const res = await fetch(`/api/sembang/channels/${channelId}/mute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ muted: nextMuted }),
      });
      if (!res.ok) throw new Error("failed");
    } catch {
      setChannel((prev) => (prev ? { ...prev, muted: !nextMuted } : prev));
      toast.error(nextMuted ? t("muteFailed") : t("unmuteFailed"));
    } finally {
      setMuting(false);
    }
  }, [channelId, channel, muting, t]);

  const canManageMembers = channel?.memberRole === "moderator" || hasMinRole(accountRole ?? "viewer", "admin");
  const canRemoveMessages = canManageMembers;
  const isMember = !!channel?.memberRole;
  const openTaskCount = (tasks ?? []).filter((tk) => tk.status === "open").length;

  // ---- Empty state: no channel selected ----------------------------------
  if (!channelId) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center bg-background">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <Hash className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-muted-foreground">{t("selectChannel")}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{t("selectChannelHint")}</p>
      </div>
    );
  }

  return (
    // A container, so the thread panel sizes itself on the room there is here, not on the width of the window.
    <div className="@container flex min-w-0 flex-1 overflow-hidden">
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col bg-background",
          threadParentId ? "hidden @3xl:flex" : "flex",
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-b border-border bg-card px-3 py-3 sm:px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {onBack && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="lg:hidden"
                onClick={onBack}
                aria-label={t("backAriaLabel")}
              >
                <ArrowLeft className="h-4 w-4" />
              </Button>
            )}
            {channel?.isDm ? (
              <PersonAvatar
                name={dmOtherMembers[0]?.fullName}
                avatarUrl={dmOtherMembers[0]?.avatarUrl}
                size="sm"
              />
            ) : channel?.isPrivate ? (
              <Lock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            ) : (
              <Hash className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <p className="truncate text-sm font-semibold text-foreground">
                  {channel ? channelDisplayName : "…"}
                </p>
                {channel && !channel.isDm && (
                  <button
                    type="button"
                    onClick={() => setVisibilityOpen(true)}
                    aria-label={tVisibility("badgeAriaLabel", {
                      visibility: channel.isPrivate ? tVisibility("private") : tVisibility("public"),
                    })}
                    className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] leading-none text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {channel.isPrivate ? tVisibility("private") : tVisibility("public")}
                  </button>
                )}
              </div>
              {/* DM membership is fixed at creation — no topic to show/edit
                  (migration 100, frontend item 3). */}
              {channel?.isDm ? null : editingTopic ? (
                <div className="mt-0.5 flex items-center gap-1">
                  <Input
                    autoFocus
                    value={topicDraft}
                    onChange={(e) => setTopicDraft(e.target.value)}
                    placeholder={t("topicPlaceholder")}
                    aria-label={t("editTopicAriaLabel")}
                    className="h-6 text-xs"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleTopicSave();
                      } else if (e.key === "Escape") {
                        setEditingTopic(false);
                      }
                    }}
                  />
                  <Button size="icon-xs" onClick={handleTopicSave} disabled={savingTopic} aria-label={t("topicSave")}>
                    {savingTopic ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    onClick={() => setEditingTopic(false)}
                    aria-label={t("topicCancel")}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={
                    canManageMembers
                      ? () => {
                          setTopicDraft(channel?.topic ?? "");
                          setEditingTopic(true);
                        }
                      : undefined
                  }
                  className={cn(
                    "group/topic flex min-w-0 items-center gap-1 text-left",
                    canManageMembers ? "cursor-pointer" : "cursor-default",
                  )}
                >
                  <span className="truncate text-xs text-muted-foreground">{channel?.topic || t("noTopic")}</span>
                  {canManageMembers && (
                    <Pencil
                      className="h-3 w-3 shrink-0 text-muted-foreground opacity-0 group-hover/topic:opacity-100"
                      aria-hidden
                    />
                  )}
                </button>
              )}
            </div>
          </div>
          {channel && (
            <div className="flex flex-wrap items-center gap-1.5">
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={t("meetingMenuAriaLabel")}
                  title={t("meetingMenuAriaLabel")}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground dark:border-input dark:bg-input/30"
                >
                  <Video className="h-4 w-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 border-border bg-popover">
                  <DropdownMenuItem onClick={handleStartMeeting}>{t("startMeeting")}</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setScheduleMeetingOpen(true)}>
                    {t("scheduleMeeting")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Popover open={searchOpen} onOpenChange={setSearchOpen}>
                <PopoverTrigger
                  aria-label={t("searchAriaLabel")}
                  title={t("searchAriaLabel")}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground dark:border-input dark:bg-input/30"
                >
                  <SearchIcon className="h-4 w-4" />
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 gap-2 p-2.5">
                  <Input
                    autoFocus
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t("searchPlaceholder")}
                    aria-label={t("searchPlaceholder")}
                    className="h-8"
                  />
                  <div className="max-h-72 overflow-y-auto">
                    {searching ? (
                      <div className="flex items-center justify-center py-6">
                        <Loader2 className="h-4 w-4 animate-spin text-primary" />
                      </div>
                    ) : searchResults === null ? null : searchResults.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">{t("searchNoResults")}</p>
                    ) : (
                      <div className="flex flex-col gap-0.5">
                        {searchResults.map((m) => (
                          <button
                            key={m.id}
                            type="button"
                            // Jumping to the message in its full history is
                            // deferred past P1 (SPEC-P1.md's frontend item
                            // 8) — closing the popover is the whole
                            // interaction for now.
                            onClick={() => setSearchOpen(false)}
                            className="rounded-md px-2 py-1.5 text-left hover:bg-muted"
                          >
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="truncate text-xs font-semibold text-foreground">
                                {m.author?.fullName ?? t("unknownAuthor")}
                              </span>
                              <span className="shrink-0 text-[10px] text-muted-foreground">
                                {format(new Date(m.createdAt), "MMM d, HH:mm")}
                              </span>
                            </div>
                            <p className="truncate text-xs text-muted-foreground">{boldMatch(m.body, searchQuery)}</p>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </PopoverContent>
              </Popover>
              {/* Per-room presence — avatars of members currently viewing */}
              {presentUsers.length > 0 && (
                <div className="flex -space-x-1.5" title={presentUsers.map((p) => p.name).join(", ")}>
                  {presentUsers.slice(0, 5).map((p) => (
                    <PersonAvatar
                      key={p.userId}
                      name={p.name}
                      avatarUrl={p.avatarUrl}
                      size="sm"
                      className="h-5 w-5 ring-2 ring-background"
                    />
                  ))}
                  {presentUsers.length > 5 && (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-[10px] font-medium text-muted-foreground ring-2 ring-background">
                      +{presentUsers.length - 5}
                    </span>
                  )}
                </div>
              )}
              {/* DM participants are fixed at creation — no manage controls
                  needed, so the whole button is hidden rather than shown
                  read-only (migration 100, frontend item 3). */}
              {/* Outside AI agents (migration 269): private channels, members only. */}
              {!channel.isDm && channel.isPrivate && isMember && (
                <Button variant="outline" size="sm" onClick={() => setAgentsOpen(true)}>
                  <Bot className="h-4 w-4" />
                  {t("agentsButton")}
                </Button>
              )}
              {!channel.isDm && (
                <Button variant="outline" size="sm" onClick={() => setMembersPanelOpen(true)}>
                  <Users className="h-4 w-4" />
                  {t("membersButton", { count: members?.length ?? 0 })}
                </Button>
              )}
              {/* Mute (migration 101) is available to any member of either a
                  channel or a DM. Archive stays channel-only, not built for
                  DMs this pass — a DM's `archived_at` is shared between both
                  participants, so one person archiving it would hide it for
                  the other too (migration 100, frontend item 3/7) — and
                  stays gated on `canManageMembers`, unlike Mute. Both live in
                  this one kebab menu rather than a second menu. */}
              {isMember && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label={t("moreActions")}
                    title={t("moreActions")}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground dark:border-input dark:bg-input/30"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52 border-border bg-popover">
                    <DropdownMenuItem onClick={handleToggleMute} disabled={muting}>
                      {channel.muted ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
                      {channel.muted ? t("unmuteChannel") : t("muteChannel")}
                    </DropdownMenuItem>
                    {!channel.isDm && canManageMembers && (
                      <DropdownMenuItem variant="destructive" onClick={handleArchiveChannel} disabled={archiving}>
                        <Archive className="h-3.5 w-3.5" />
                        {t("archiveChannel")}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )}
        </div>

        {channel && (
          <div className="flex items-center gap-1 overflow-x-auto border-b border-border bg-card px-2 sm:px-3" role="tablist">
            {(
              [
                { key: "messages" as const, label: t("tabMessages"), icon: MessageSquareText },
                { key: "pins" as const, label: t("tabPins", { count: pins?.length ?? 0 }), icon: Pin },
                { key: "tasks" as const, label: t("tabTasks", { count: openTaskCount }), icon: CheckSquare },
                { key: "files" as const, label: t("tabFiles"), icon: Paperclip },
                { key: "links" as const, label: t("tabLinks"), icon: Link2 },
                { key: "bookmarks" as const, label: t("tabBookmarks"), icon: Bookmark },
              ]
            ).map((tb) => (
              <button
                key={tb.key}
                type="button"
                role="tab"
                aria-selected={activeTab === tb.key}
                onClick={() => setActiveTab(tb.key)}
                className={cn(
                  "flex items-center gap-1.5 border-b-2 px-2.5 py-2.5 text-[13px] font-medium whitespace-nowrap transition-colors",
                  activeTab === tb.key
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                <tb.icon className="h-3.5 w-3.5" />
                {tb.label}
              </button>
            ))}
          </div>
        )}

        {channelError ? (
          <div className="flex flex-1 flex-col items-center justify-center">
            <p className="text-sm text-destructive">{t("channelLoadFailed")}</p>
          </div>
        ) : !channel ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : activeTab === "pins" ? (
          <PinsTabBody pins={pins} peopleNames={peopleNames} onUnpin={handleUnpinFromPanel} unpinningId={unpinningId} />
        ) : activeTab === "tasks" ? (
          <TasksTabBody
            channelId={channel.id}
            channelName={channelDisplayName}
            tasks={tasks}
            onCreate={handleCreateTask}
            onToggleStatus={handleToggleTaskStatus}
            onDelete={handleDeleteTask}
            onTicketLinked={handleTicketLinked}
            onTaskUpdated={handleTaskUpdated}
            creating={creatingTask}
            deletingId={deletingTaskId}
          />
        ) : activeTab === "files" || activeTab === "links" || activeTab === "bookmarks" ? (
          <ChannelResourcesTabBody channelId={channel.id} section={activeTab} />
        ) : (
          <div className="relative min-h-0 flex-1">
          <div ref={scrollRef} onScroll={handleThreadScroll} className="absolute inset-0 overflow-y-auto py-2">
            {hasMoreEarlier && (
              <div className="flex justify-center py-2">
                <Button variant="outline" size="sm" onClick={handleLoadEarlier} disabled={loadingEarlier}>
                  {loadingEarlier && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {t("loadEarlier")}
                </Button>
              </div>
            )}

            {messagesLoading && messages.length === 0 ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
              </div>
            ) : messagesError && messages.length === 0 ? (
              <div className="flex items-center justify-center py-12">
                <p className="text-sm text-destructive">{t("loadFailed")}</p>
              </div>
            ) : messages.length === 0 ? (
              <div className="flex items-center justify-center py-12">
                <p className="text-sm text-muted-foreground">{t("noMessages")}</p>
              </div>
            ) : (
              messages.map((m) => (
                <MessageRow
                  key={m.id}
                  message={m}
                  currentUserId={user?.id}
                  peopleNames={peopleNames}
                  isPinned={pinnedMessageIds.has(m.id)}
                  canRemoveOthers={canRemoveMessages}
                  onReplyInThread={handleOpenThread}
                  onOpenThread={handleOpenThread}
                  onOpenParentThread={handleOpenParentThread}
                  onReact={handleReact}
                  onTogglePin={handleTogglePin}
                  onToggleStar={handleToggleStar}
                  onEdit={handleEditMessage}
                  onRemove={handleRemoveMessage}
                  onAddToTask={handleAddToTask}
                  onQuoteReply={handleQuoteReply}
                />
              ))
            )}
          </div>
          {unseenCount > 0 && (
            <button
              type="button"
              onClick={scrollToBottom}
              className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-lg hover:bg-primary/90"
            >
              {t("newMessages", { count: unseenCount })}
            </button>
          )}
          </div>
        )}

        {channel && activeTab === "messages" && typingUsers.length > 0 && (
          <div
            aria-live="polite"
            aria-atomic="true"
            className="animate-pulse border-t border-border bg-card px-4 py-1.5 text-xs text-muted-foreground"
          >
            {typingUsers.length === 1
              ? t("typingOne", { name: typingUsers[0]!.name })
              : typingUsers.length === 2
              ? t("typingTwo", { name1: typingUsers[0]!.name, name2: typingUsers[1]!.name })
              : t("typingSeveral")}
          </div>
        )}
        {channel && activeTab === "messages" && <OutboxList channelId={channel.id} />}
        {channel && activeTab !== "messages" ? null : channel && isMember ? (
          <MessageComposer ref={composerRef} channelId={channel.id} channelName={channelDisplayName} onSend={handleSendMessage} onTyping={notifyTyping} />
        ) : channel && !channel.isPrivate && !channel.isDm ? (
          <div className="border-t border-border bg-card p-3.5 text-center">
            <Button onClick={handleJoin} disabled={joining}>
              {joining && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("joinChannel")}
            </Button>
          </div>
        ) : null}
      </div>

      {/* Thread column — a flex sibling of the channel content above, not a
          Sheet, so it sits alongside the messages/composer like Slack's
          thread pane rather than floating over them. */}
      {channel && (
        <ThreadPanel
          open={!!threadParentId}
          onOpenChange={(open) => {
            if (!open) setThreadParentId(null);
          }}
          channelId={channel.id}
          channelName={channelDisplayName}
          parentMessageId={threadParentId}
          currentUserId={user?.id}
          peopleNames={peopleNames}
          canRemoveMessages={canRemoveMessages}
          pinnedMessageIds={pinnedMessageIds}
          onReact={handleReact}
          onTogglePin={handleTogglePin}
          onToggleStar={handleToggleStar}
          onEditMessage={handleEditMessage}
          onRemoveMessage={handleRemoveMessage}
          onAddToTask={handleAddToTask}
          onReplyPosted={handleReplyPosted}
        />
      )}

      {channel && (
        <>
          {!channel.isDm && (
            <MembersPanel
              open={membersPanelOpen}
              onOpenChange={setMembersPanelOpen}
              channelId={channel.id}
              isPrivate={channel.isPrivate}
              canManage={canManageMembers}
              members={members}
              onMembersChange={setMembers}
              onMyRoleChange={(memberRole) => setChannel((prev) => (prev ? { ...prev, memberRole } : prev))}
            />
          )}
          {!channel.isDm && (
            <VisibilityDialog
              open={visibilityOpen}
              onOpenChange={setVisibilityOpen}
              channelId={channel.id}
              isPrivate={channel.isPrivate}
              canManage={canManageMembers}
              onChanged={setChannel}
            />
          )}
          {!channel.isDm && channel.isPrivate && (
            <AgentsDialog open={agentsOpen} onOpenChange={setAgentsOpen} channelId={channel.id} members={members} />
          )}
          <ScheduleMeetingDialog
            open={scheduleMeetingOpen}
            onOpenChange={setScheduleMeetingOpen}
            channelId={channel.id}
            channelName={channel.name ?? ""}
            memberCount={members?.length ?? 0}
            onScheduled={handleMeetingScheduled}
          />
        </>
      )}
    </div>
  );
}
