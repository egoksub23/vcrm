"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useAuth } from "@/hooks/use-auth";
import { playChime } from "@/lib/sounds/chime";
import { useAccountSse, type SsePayload } from "@/hooks/use-account-sse";
import { usePresence } from "@/hooks/use-presence";
import { useTeams } from "@/hooks/use-teams";
import { useTags } from "@/hooks/use-tags";
import { TagChip } from "./tag-chip";
import { CardStatusProvider } from "./card-status";
import { countLinkCards } from "@/lib/compliance/chat-link/card-view";
import { RaiseTicketMenu } from "@/components/inbox/raise-ticket-menu";
import { PresenceDot } from "@/components/presence/presence-dot";
import { presenceLabel } from "@/lib/presence";
import { cn } from "@/lib/utils";
import type {
  ChannelType,
  Conversation,
  ConversationPriority,
  Message,
  MessageReaction,
  Contact,
  ConversationStatus,
  MessageTemplate,
  Profile,
  Tag,
  ConversationEvent,
  InteractiveMessagePayload,
} from "@/types";
import {
  MessageSquare,
  Flag,
  ChevronDown,
  UserPlus,
  Users,
  Tag as TagIcon,
  Check,
  Clock,
  ArrowLeft,
  RefreshCw,
  PanelRightOpen,
  PanelRightClose,
  Ticket as TicketIcon,
  Building2,
} from "lucide-react";
import { CHANNEL_ICONS } from "./channel-icons";
import { CreateTicketDialog } from "@/components/tickets/create-ticket-dialog";
import { pingEmailSubscriptionHeartbeat } from "@/lib/ms365/subscription-heartbeat-client";
import { useMailInbox } from "@/hooks/use-mail-inbox";
import { composerChannels } from "@/lib/inbox/mail-inbox";
import { notifyVircleRead } from "@/lib/vircle-chat/client";
import { VircleTypingIndicator } from "./vircle-typing-indicator";
import { format, isToday, isYesterday, differenceInHours, formatDistanceToNow } from "date-fns";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  addConversationLabel,
  deleteConversationLabel,
} from "@/lib/conversations/label-api";
import { postComment } from "@/lib/conversations/comment-api";
import { ScrollArea } from "@/components/ui/scroll-area";
import { MessageBubble } from "./message-bubble";
import { MessageActions } from "./message-actions";
import { useFailureText } from "./failure-text";
import type { SendFailureBody } from "./send-failure";
import { failedMessagePatch, sendFailureToastValues } from "./send-failure";
import { ArticleDialog } from "@/components/knowledge/article-dialog";
import { buildKnowledgeQuery } from "@/lib/inbox/kb-agent";
import type { ArticleDraftSeed } from "@/lib/knowledge-types";
import { useCapability } from "@/hooks/use-can";
import { readOnlyTitle } from "@/components/ui/gated-button";
import { MediaLightbox } from "./media-lightbox";
import { collectMediaGallery } from "@/lib/media/gallery";
import {
  MessageComposer,
  CHAT_MEDIA_BUCKET,
  type SendMediaPayload,
} from "./message-composer";
import { deleteAccountMedia } from "@/lib/storage/upload-media";
import { TemplatePicker } from "./template-picker";
import { HandoffNoteDialog } from "./handoff-note-dialog";
import { CloseConversationDialog, type SuggestedLabel } from "./close-conversation-dialog";
import {
  closeConversationWithNote,
  fetchConversationEvents,
  reopenConversation,
} from "@/lib/conversations/session-log-api";
import {
  buildSessionMarkers,
  isMarkerId,
  markerEventId,
  mergeMarkersIntoTimeline,
} from "@/lib/inbox/session-markers";
import { SessionEventMarker } from "./session-event-marker";
import { AiThreadBanner } from "./ai-thread-banner";
import { AiCopilotPanel } from "./ai-copilot-panel";
import { useConversationViewers } from "@/hooks/use-conversation-viewers";
import { WidgetDuplicateBar, WidgetIdentityBadges, useWidgetIdentity } from "./widget-identity";
import { buildReplyPreview } from "./reply-quote";
import { renderTemplateBody } from "@/lib/whatsapp/template-body";
import { contactHandle } from "@/lib/whatsapp/wa-identity";
import { buildQuoteHtml } from "@/lib/email/build-quote-html";
import { toast } from "sonner";

interface ReplyDraft {
  id: string;
  authorLabel: string;
  preview: string;
}

interface MessageThreadProps {
  conversation: Conversation | null;
  contact: Contact | null;
  messages: Message[];
  onMessagesLoaded: (messages: Message[]) => void;
  onNewMessage: (message: Message) => void;
  onUpdateMessage: (id: string, updates: Partial<Message>) => void;
  onStatusChange: (conversationId: string, status: ConversationStatus) => void;
  onPriorityChange: (
    conversationId: string,
    priority: ConversationPriority,
  ) => void;
  onAssignChange: (
    conversationId: string,
    assignedAgentId: string | null,
  ) => void;
  onTeamChange: (
    conversationId: string,
    assignedTeamId: string | null,
  ) => void;
  onLabelsChange: (
    conversationId: string,
    labels: Tag[],
  ) => void;
  /**
   * On mobile, the thread is shown full-screen with the conversation list
   * hidden. This callback lets the page deselect the active conversation
   * and reveal the list again. Rendered as a back-arrow in the header on
   * mobile only.
   */
  onBack?: () => void;
  /**
   * Increment to force the messages + reactions fetch effects to refire.
   * Parent bumps this on realtime reconnect / tab visibility → visible
   * so the open thread catches up on any events sent while the WS was
   * disconnected or the tab was throttled. Optional so existing callers
   * keep working.
   */
  resyncToken?: number;
  /**
   * Fired by the manual-refresh button in the thread header. The parent
   * typically bumps the same `resyncToken` it controls — this gives the
   * user a way to force a refetch when they suspect realtime missed an
   * event (or they're impatient). Optional so existing callers keep
   * working; the button is only rendered when this is provided.
   */
  onRefresh?: () => void;
  /**
   * Called immediately after every successful send. The parent bumps
   * `resyncToken` so the real DB row (with its stored id) replaces the
   * optimistic temp bubble without waiting for the next poll cycle.
   * Optional so existing callers keep working.
   */
  onMessageSent?: () => void;
  /**
   * Desktop-only contact-panel toggle. The page owns the open/closed
   * state (it's the one that renders the sidebar), so the thread just
   * reflects it and asks the page to flip it. Both optional so existing
   * callers keep working; the toggle button only renders when
   * `onToggleContactPanel` is wired up.
   */
  contactPanelOpen?: boolean;
  onToggleContactPanel?: () => void;
  /** Ticket-history column beside the thread (xl+). */
  ticketPanelOpen?: boolean;
  onToggleTicketPanel?: () => void;
  /**
   * Opens the Vircle Back Office panel. Passed only when the Back Office is configured. Shown as a header button below xl, where the
   * Back Office rail beside the Customer information panel is not drawn.
   */
  onOpenBackOffice?: () => void;
  /** A Back Office panel was put away into the rail: the header button says so and brings it back. */
  backOfficeMinimized?: boolean;
}

function formatDateSeparator(dateStr: string, t: ReturnType<typeof useTranslations>): string {
  const date = new Date(dateStr);
  if (isToday(date)) return t("today");
  if (isYesterday(date)) return t("yesterday");
  return format(date, "MMMM d, yyyy");
}

function groupMessagesByDate(messages: Message[]) {
  const groups: { date: string; messages: Message[] }[] = [];
  let currentDate = "";

  for (const msg of messages) {
    const day = format(new Date(msg.created_at), "yyyy-MM-dd");
    if (day !== currentDate) {
      currentDate = day;
      groups.push({ date: msg.created_at, messages: [msg] });
    } else {
      groups[groups.length - 1].messages.push(msg);
    }
  }

  return groups;
}

const STATUS_OPTIONS: { label: string; value: ConversationStatus; color: string }[] = [
  { label: "Open", value: "open", color: "text-primary" },
  { label: "Pending", value: "pending", color: "text-amber-400" },
  { label: "Closed", value: "closed", color: "text-muted-foreground" },
];

const PRIORITY_OPTIONS: { value: ConversationPriority; color: string }[] = [
  { value: "urgent", color: "text-red-500" },
  { value: "high", color: "text-amber-400" },
  { value: "normal", color: "text-muted-foreground" },
  { value: "low", color: "text-sky-400" },
];

/**
 * Plain chat-area background (both the active thread and the empty
 * state). Defined once at module scope so the two render paths can't
 * drift — if the surface ever changes, both spots update together.
 */
const CHAT_BG_CLASSES = "bg-background";

export function MessageThread({
  conversation,
  contact,
  messages,
  onMessagesLoaded,
  onNewMessage,
  onUpdateMessage,
  onStatusChange,
  onPriorityChange,
  onAssignChange,
  onTeamChange,
  onLabelsChange,
  onBack,
  resyncToken = 0,
  onRefresh,
  onMessageSent,
  contactPanelOpen,
  onToggleContactPanel,
  ticketPanelOpen,
  onToggleTicketPanel,
  onOpenBackOffice,
  backOfficeMinimized = false,
}: MessageThreadProps) {
  const t = useTranslations("Inbox.messageThread");
  const tBackOffice = useTranslations("Inbox.backOffice");
  const tTimer = useTranslations("Inbox.sessionTimer");
  const tQuote = useTranslations("Inbox.replyQuote");
  const tFailure = useTranslations("Inbox.failure");
  const failureText = useFailureText();

  const { user, slaResponseMinutes } = useAuth();
  // Priority, status, assignee, team and labels are conversation work
  // (conversations.manage); raising a ticket from the chat is tickets.work.
  const canManageConv = useCapability("conversations.manage");
  const canWorkTickets = useCapability("tickets.work");
  const convHint = canManageConv ? undefined : readOnlyTitle("manage conversations");
  // `now` (a ticking clock, re-derived every RE_DERIVE_MS) already
  // exists on usePresence for staleness checks — reused here for the
  // aging-response indicator instead of a second interval.
  const { getPresence, getRow, now } = usePresence();
  const { teams } = useTeams();
  const { conversationLabels: allTags } = useTags();
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  // Closed / reopened events (migration 065) shown inline as staff-only
  // markers. Separate channel name from ConversationSessionLog's own
  // subscription — two .on() registrations on one named channel would
  // collide.
  const [sessionEvents, setSessionEvents] = useState<ConversationEvent[]>([]);
  const [reactions, setReactions] = useState<MessageReaction[]>([]);
  // Purely visual spin state for the manual-refresh button. The actual
  // refetch is fire-and-forget through `onRefresh` (which bumps the
  // parent's resyncToken); the 700ms spin is just feedback so the click
  // doesn't feel like a no-op. Cleared via the timer ref on unmount.
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);
  const handleRefreshClick = useCallback(() => {
    if (isRefreshing || !onRefresh) return;
    setIsRefreshing(true);
    onRefresh();
    refreshTimerRef.current = setTimeout(() => {
      setIsRefreshing(false);
      refreshTimerRef.current = null;
    }, 700);
  }, [isRefreshing, onRefresh]);
  const [replyTo, setReplyTo] = useState<ReplyDraft | null>(null);
  const [copilotDraft, setCopilotDraft] = useState<string | null>(null);
  const viewers = useConversationViewers(conversation?.id ?? null);
  // Which attachment the media viewer is showing. Lives here rather than in
  // the bubble so the viewer can page through every image/video in the
  // thread (issue #373). Paired with the conversation it belongs to and read
  // back through that check below, so switching threads closes the viewer
  // without an effect racing the messages refetch.
  const [openMedia, setOpenMedia] = useState<{
    conversationId: string;
    messageId: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/account/profiles")
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        setProfiles((json.profiles as Profile[]) ?? []);
      })
      .catch((err) => console.error("Failed to fetch profiles:", err));
    return () => {
      cancelled = true;
    };
  }, []);

  // 24-hour session timer
  const sessionInfo = useMemo(() => {
    if (!messages.length) return { expired: false, remaining: "" };

    // The 24-hour window is a WhatsApp rule: only the customer's last
    // WhatsApp message counts (older rows default to whatsapp).
    const lastCustomerMsg = [...messages]
      .reverse()
      .find(
        (m) =>
          m.sender_type === "customer" && (m.channel_type ?? "whatsapp") === "whatsapp",
      );

    if (!lastCustomerMsg) return { expired: true, remaining: tTimer("noCustomerMessages") };

    const hoursSince = differenceInHours(new Date(), new Date(lastCustomerMsg.created_at));
    const expired = hoursSince >= 24;

    if (expired) {
      return { expired: true, remaining: tTimer("expired") };
    }

    const hoursLeft = 24 - hoursSince;
    const remaining =
      hoursLeft >= 1
        ? tTimer("xhRemaining", { hours: Math.floor(hoursLeft) })
        : tTimer("xmRemaining", { minutes: Math.floor(hoursLeft * 60) });

    return { expired, remaining };
  }, [messages, tTimer]);

  // Store latest callback in a ref so fetchMessages doesn't need to
  // depend on `onMessagesLoaded` — otherwise parent re-renders cause
  // fetchMessages to change → useEffect re-fires → refetch → realtime
  // UPDATE on conversations.unread_count → parent re-renders → LOOP.
  // The ref is written inside an effect so the mutation doesn't happen
  // during render (React 19 refs rule); consumers only read `.current`
  // inside the async fetch completion, which runs after the render.
  const onMessagesLoadedRef = useRef(onMessagesLoaded);
  useEffect(() => {
    onMessagesLoadedRef.current = onMessagesLoaded;
  });

  const conversationId = conversation?.id;

  // Track the conversation the last fetch ran for.  Only show the
  // loading spinner when switching to a new conversation — background
  // resyncToken bumps (10-s poll, post-send refresh) must not blank
  // the thread between fetches.
  const prevFetchedConvIdRef = useRef<string | null>(null);
  const hasUnread = (conversation?.unread_count ?? 0) > 0;
  const isVircleChat = conversation?.last_channel_type === "vircle_chat";

  const mediaMessageId =
    openMedia && openMedia.conversationId === conversationId
      ? openMedia.messageId
      : null;
  const handleMediaChange = useCallback(
    (messageId: string | null) => {
      setOpenMedia(
        messageId && conversationId ? { conversationId, messageId } : null,
      );
    },
    [conversationId],
  );

  // Fetch messages whenever the selected conversation changes. Kept
  // separate from the unread-reset effect so that incoming messages
  // arriving while the thread is open don't trigger a full refetch —
  // they only flip hasUnread, which only the reset effect listens to.
  useEffect(() => {
    if (!conversationId) return;

    let cancelled = false;

    (async () => {
      // Show the spinner only when opening a different conversation.
      // Periodic resyncs (resyncToken bumps) fetch silently so the
      // message list doesn't blank out every 10 seconds.
      const isConvSwitch = prevFetchedConvIdRef.current !== conversationId;
      prevFetchedConvIdRef.current = conversationId;
      if (isConvSwitch) setLoading(true);

      // Fetch via the internal API so we read from the same local
      // PostgreSQL that the server writes to, not from Supabase cloud
      // (which no longer receives new inserts since Phase 1).
      const res = await fetch(`/api/conversations/${conversationId}/messages`);

      if (cancelled) return;

      if (!res.ok) {
        console.error("Failed to fetch messages:", res.status);
      } else {
        const data: Message[] = await res.json();
        onMessagesLoadedRef.current(data);
      }

      if (!cancelled) setLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, resyncToken]);

  // Reactions fetch — pulls the current state from the DB. Kept separate
  // from the channel subscription below so a `resyncToken` bump just
  // refetches the rows without also tearing down and rebuilding the
  // realtime channel.
  useEffect(() => {
    if (!conversationId) {
      setReactions([]);
      return;
    }
    let cancelled = false;

    fetch(`/api/conversations/${conversationId}/reactions`, { cache: "no-store" })
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        setReactions((json.reactions as MessageReaction[]) ?? []);
      })
      .catch((err) => console.error("Failed to fetch reactions:", err));

    return () => {
      cancelled = true;
    };
  }, [conversationId, resyncToken]);

  // Reactions realtime subscription per conversation. Subscribing here
  // Live reaction updates for the open conversation.
  useAccountSse(
    "message_reactions",
    conversationId
      ? (payload: SsePayload) => {
          if (payload.eventType === "DELETE") {
            const old = payload.old as Partial<MessageReaction>;
            if (!old?.id) return;
            setReactions((prev) => prev.filter((r) => r.id !== old.id));
            return;
          }
          if ((payload.new as { conversation_id?: string }).conversation_id !== conversationId) return;
          if (payload.eventType === "INSERT") {
            const row = payload.new as MessageReaction;
            setReactions((prev) => {
              if (prev.some((r) => r.id === row.id)) return prev;
              const tempIdx = prev.findIndex(
                (r) =>
                  r.id.startsWith("temp-") &&
                  r.message_id === row.message_id &&
                  r.actor_type === row.actor_type &&
                  r.actor_id === row.actor_id,
              );
              if (tempIdx >= 0) {
                const copy = prev.slice();
                copy[tempIdx] = row;
                return copy;
              }
              return [...prev, row];
            });
          } else if (payload.eventType === "UPDATE") {
            const row = payload.new as MessageReaction;
            setReactions((prev) => prev.map((r) => (r.id === row.id ? row : r)));
          }
        }
      : undefined,
    !!conversationId,
  );

  // Per-conversation Realtime subscription for new messages.
  // The global inbox subscription filters by account_id, but the messages
  // table has no account_id column, so those INSERT events never fire.
  // Subscribing here by conversation_id delivers inbound messages in real
  // time when the open conversation receives a new message.
  const onNewMessageRef = useRef(onNewMessage);
  useEffect(() => {
    onNewMessageRef.current = onNewMessage;
  });
  useAccountSse(
    "messages",
    conversationId
      ? (payload: SsePayload) => {
          if (payload.eventType !== "INSERT") return;
          if ((payload.new as { conversation_id?: string }).conversation_id !== conversationId) return;
          const incoming = payload.new as Message;
          if (incoming.sender_type === "customer") playChime();
          onNewMessageRef.current(incoming);
        }
      : undefined,
    !!conversationId,
  );

  // Clear any in-progress reply draft when the active conversation changes —
  // a quote pulled from conversation A shouldn't bleed into conversation B.
  useEffect(() => {
    setReplyTo(null);
  }, [conversationId]);

  // Second trigger point for the Graph mail subscription keep-alive
  // (migration 060) — opening an Email(MS365) conversation specifically,
  // on top of the Inbox-page-mount ping. Same 24h server-side rate
  // limit, so this is just another cheap chance to catch it.
  // Not when the mailbox is switched off as the customer care inbox: it has no subscription on purpose (the server skips the ping too).
  const mailInbox = useMailInbox();
  const emailInboxOff = mailInbox.offChannels.includes("email");
  useEffect(() => {
    if (conversationId && conversation?.last_channel_type === "email" && !emailInboxOff) {
      pingEmailSubscriptionHeartbeat();
    }
  }, [conversationId, conversation?.last_channel_type, emailInboxOff]);

  // Reset the server-side unread_count to 0 whenever an unread count
  // surfaces on the active conversation — covers both (a) opening a
  // conversation that had unread messages and (b) new messages arriving
  // while the user is already viewing the thread (webhook server-bumps
  // unread_count to N+1; the realtime UPDATE propagates it into the
  // client, which re-runs this effect and flips it back to 0).
  //
  // Guarding on hasUnread prevents the eq-update loop: once unread_count
  // is 0 the condition is false, so no further UPDATE is issued.
  useEffect(() => {
    if (!conversationId || !hasUnread) return;
    fetch(`/api/conversations/${conversationId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ unread_count: 0 }),
    }).then((res) => {
      if (!res.ok) { console.error("Failed to reset unread_count:", res.status); return; }
      // Vircle Chat: the database has now marked the user's messages read, so tell the app
      // (the "read" ticks). Fire-and-forget; a failure is retried the next time.
      if (isVircleChat) notifyVircleRead(conversationId);
    });
  }, [conversationId, hasUnread, isVircleChat]);

  // Auto-scroll to bottom on new messages
  const lastMessageId = messages[messages.length - 1]?.id;
  useEffect(() => {
    if (scrollRef.current) {
      const el = scrollRef.current;
      el.scrollTop = el.scrollHeight;
    }
    // Only a new last message: a status or reaction change must not pull the reader away from the middle of a long email.
  }, [lastMessageId]);

  // Every channel this conversation has actually seen a message on —
  // a merged conversation (migration 048) can span several, and the
  // composer's channel selector only offers a pick among these rather
  // than every channel type that exists in the abstract. Always
  // includes the current last_channel_type rollup even if `messages`
  // hasn't loaded yet, so the selector is never empty.
  //
  // An email channel whose mailbox is switched off as the customer care
  // inbox (migration 179) is not offered while there is another channel to
  // reply on; when it is the only one, the composer shows it read-only with
  // a notice. The conversation and its messages stay as history.
  const usedChannels = useMemo(() => {
    const set = new Set<ChannelType>(messages.map((m) => m.channel_type));
    if (conversation) set.add(conversation.last_channel_type);
    return Array.from(set);
  }, [messages, conversation]);
  const composer = useMemo(
    () =>
      conversation
        ? composerChannels({ used: usedChannels, last: conversation.last_channel_type, off: mailInbox.offChannels })
        : { channels: usedChannels, initial: undefined },
    [usedChannels, conversation, mailInbox.offChannels],
  );
  const availableChannels = composer.channels;

  // Web Widget v2: for a contact that has used the web widget, show whether
  // the visitor's identity was verified by the host app or only claimed,
  // and any "possible duplicate" the widget recorded (no automatic merge).
  const hasWidgetChannel = availableChannels.includes("web_widget");
  const { identity: widgetIdentity, reload: reloadWidgetIdentity } = useWidgetIdentity(
    contact?.id,
    hasWidgetChannel,
  );

  // A send the channel rejected is saved by the server as a failed message;
  // the response names it. Point the optimistic bubble at that saved row (same
  // id, so the realtime insert does not add a second one) and carry the
  // reason, so Resend and the details popover work straight away.
  const markSendFailed = useCallback(
    (tempId: string, body: SendFailureBody | null | undefined) => {
      onUpdateMessage(tempId, failedMessagePatch(body));
    },
    [onUpdateMessage],
  );

  // Toast for a rejected send: the friendly reason when the server gave one,
  // otherwise the raw sentence the old code showed.
  const notifySendFailure = useCallback(
    (
      body: SendFailureBody | null | undefined,
      rawReason: string,
      channel: ChannelType | undefined,
      fallbackKey: "sendFailed" | "sendTemplateFailed" = "sendFailed",
    ) => {
      const values = sendFailureToastValues(body);
      if (values) {
        const text = failureText({ ...values, channel });
        toast.error(tFailure("toastFailed", { title: text.title, action: text.action }));
        return;
      }
      toast.error(t(fallbackKey, { reason: rawReason }));
    },
    [failureText, tFailure, t],
  );

  // Resolves true once the send went through, false when it failed (the
  // failed bubble and toast are already shown). The composer waits on this
  // so a knowledge base file never goes out ahead of, or after a failed,
  // text.
  const handleSend = useCallback(
    async (text: string, replyToId?: string, channel?: ChannelType, html?: string): Promise<boolean> => {
      if (!conversation) return false;

      const tempId = `temp-${Date.now()}`;
      const effectiveChannel = channel ?? conversation.last_channel_type;

      // A WYSIWYG send on Email(MS365)/Gmail gets the quoted-history
      // block appended below the agent's own HTML — the same "On <date>,
      // <name> wrote:" chain any mail client's own Reply builds, so the
      // customer's inbox threads it normally. Built here (not in the
      // composer) because this is where the full `messages` array
      // already lives.
      let contentHtml: string | undefined;
      if (html && (effectiveChannel === "email" || effectiveChannel === "gmail")) {
        const priorInbound = [...messages]
          .reverse()
          .find((m) => m.sender_type === "customer" && m.channel_type === effectiveChannel);
        contentHtml = priorInbound
          ? html +
            buildQuoteHtml({
              senderLabel: contact?.name || contact?.email || "the customer",
              senderEmail: contact?.email,
              createdAt: priorInbound.created_at,
              contentHtml: priorInbound.content_html,
              contentText: priorInbound.content_text,
            })
          : html;
      }

      // Optimistic update — shows the message immediately with "sending" status
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "text",
        content_text: text,
        content_html: contentHtml ?? null,
        channel_type: effectiveChannel,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "text",
            content_text: text,
            content_html: contentHtml,
            reply_to_message_id: replyToId,
            channel_override: channel,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send message:", reason);
          notifySendFailure(payload, reason, effectiveChannel);
          // Mark the optimistic bubble as failed so the user sees what happened
          markSendFailed(tempId, payload);
          return false;
        }

        // Success — the realtime INSERT event will replace the temp bubble
        // with the real DB row. If realtime hasn't arrived yet, at least
        // flip status to 'sent' so the UI stops showing "sending", then
        // ask the parent to bump resyncToken so the real DB row (with its
        // stored UUID) replaces the temp bubble promptly.
        onUpdateMessage(tempId, { status: "sent" });
        onMessageSent?.();
        return true;
      } catch (err) {
        console.error("Failed to send message:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
        return false;
      }
    },
    [conversation, contact, messages, onNewMessage, onUpdateMessage, t, notifySendFailure, markSendFailed]
  );

  // Shared by the composer's "Comment" mode and the handoff-note dialog —
  // both post an internal comment the same way, they just differ in what
  // (if anything) happens after it lands.
  const postCommentAndSync = useCallback(
    async (text: string, mentions: string[]): Promise<boolean> => {
      if (!conversation) return false;

      const tempId = `temp-${Date.now()}`;
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        sender_id: user?.id,
        content_type: "text",
        content_text: text,
        channel_type: conversation.last_channel_type,
        status: "sent",
        created_at: new Date().toISOString(),
        is_internal: true,
        mentions,
      };
      onNewMessage(optimisticMsg);

      try {
        await postComment(conversation.id, text, mentions);
        // Realtime's message INSERT handler swaps the temp bubble for
        // the real row (same dedup path every other send goes through).
        // Also ask the parent to bump resyncToken in case Realtime is down.
        onMessageSent?.();
        return true;
      } catch (err) {
        console.error("Failed to post comment:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(t("commentFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
        return false;
      }
    },
    [conversation, user?.id, onNewMessage, onUpdateMessage, t],
  );

  const handleSendComment = useCallback(
    (text: string, mentions: string[]) => {
      void postCommentAndSync(text, mentions);
    },
    [postCommentAndSync],
  );

  const handleSendMedia = useCallback(
    async (payload: SendMediaPayload, channel?: ChannelType): Promise<boolean> => {
      if (!conversation) return false;

      // Documents show their filename in our own bubble (and to the
      // recipient as the Meta caption when no caption was typed); other
      // kinds use the caption as-is. Audio carries no caption.
      const contentText =
        payload.kind === "document"
          ? payload.caption || payload.filename || "Document"
          : payload.caption;

      const tempId = `temp-${Date.now()}`;
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: payload.kind,
        content_text: contentText,
        media_url: payload.mediaUrl,
        channel_type: channel ?? conversation.last_channel_type,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: payload.replyToId,
      };
      onNewMessage(optimisticMsg);
      setReplyTo(null);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: payload.kind,
            media_url: payload.mediaUrl,
            content_text: contentText,
            filename: payload.filename,
            reply_to_message_id: payload.replyToId,
            channel_override: channel,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send media:", reason);
          notifySendFailure(data, reason, channel ?? conversation.last_channel_type);
          markSendFailed(tempId, data);
          // The upload never reached the recipient — GC the orphaned
          // object rather than leaving it in the public bucket forever.
          // A knowledge base file is shared with its article, so it stays.
          // When the server saved the message as a failed bubble, that row
          // (and its Resend) still points at the file: keep it.
          if (!payload.keepObject && !data?.failed_message_id) {
            void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
          }
          return false;
        }

        onUpdateMessage(tempId, { status: "sent" });
        onMessageSent?.();
        return true;
      } catch (err) {
        console.error("Failed to send media:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
        if (!payload.keepObject) {
          void deleteAccountMedia(CHAT_MEDIA_BUCKET, payload.path).catch(() => {});
        }
        return false;
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t, notifySendFailure, markSendFailed],
  );

  const handleSendInteractive = useCallback(
    async (payload: InteractiveMessagePayload, replyToId?: string, channel?: ChannelType) => {
      if (!conversation) return;

      const tempId = `temp-${Date.now()}`;
      // Optimistic bubble — renders the buttons/list immediately via the
      // interactive_payload, same as the persisted row will.
      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "interactive",
        content_text: payload.body,
        interactive_payload: payload,
        channel_type: channel ?? conversation.last_channel_type,
        status: "sending",
        created_at: new Date().toISOString(),
        reply_to_message_id: replyToId,
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "interactive",
            interactive_payload: payload,
            reply_to_message_id: replyToId,
            channel_override: channel,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = data?.error || `HTTP ${res.status}`;
          console.error("Failed to send interactive message:", reason);
          notifySendFailure(data, reason, channel ?? conversation.last_channel_type);
          markSendFailed(tempId, data);
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
        onMessageSent?.();
      } catch (err) {
        console.error("Failed to send interactive message:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(t("sendFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t, notifySendFailure, markSendFailed],
  );

  const sessionEventsConversationId = conversation?.id ?? null;
  useEffect(() => {
    setSessionEvents([]);
    if (!sessionEventsConversationId) return;
    let cancelled = false;
    fetchConversationEvents(sessionEventsConversationId)
      .then((rows) => {
        if (!cancelled) setSessionEvents(rows);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [sessionEventsConversationId]);

  useAccountSse(
    "conversation_events",
    sessionEventsConversationId
      ? (payload: SsePayload) => {
          if (payload.eventType !== "INSERT") return;
          if ((payload.new as { conversation_id?: string }).conversation_id !== sessionEventsConversationId) return;
          setSessionEvents((prev) => [...prev, payload.new as ConversationEvent]);
        }
      : undefined,
    !!sessionEventsConversationId,
  );

  // ---- Closure note + session log (migration 065, klink.cloud parity) --
  // Closing requires a note — routed through CloseConversationDialog
  // instead of an immediate update. Moving OFF 'closed' (however it got
  // there) goes through the reopen_conversation RPC so it lands in the
  // conversation_events timeline too; open<->pending stays a plain update,
  // same as before this feature — the session log tracks assignment,
  // priority, and open/closed lifecycle events, not every status nuance.
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeBusy, setCloseBusy] = useState(false);

  const handleStatusChange = useCallback(
    async (status: ConversationStatus) => {
      if (!conversation) return;

      if (status === "closed") {
        setCloseDialogOpen(true);
        return;
      }

      if (conversation.status === "closed") {
        try {
          await reopenConversation(conversation.id);
        } catch (err) {
          console.error("Failed to reopen conversation:", err);
          toast.error(t("statusUpdateFailed"));
          return;
        }
        onStatusChange(conversation.id, status);
        return;
      }

      await fetch(`/api/conversations/${conversation.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });

      onStatusChange(conversation.id, status);
    },
    [conversation, onStatusChange, t]
  );

  const handleConfirmClose = useCallback(
    async (note: string, suggested?: SuggestedLabel | null) => {
      if (!conversation) return;
      setCloseBusy(true);
      try {
        await closeConversationWithNote(conversation.id, note);
        onStatusChange(conversation.id, "closed");
        setCloseDialogOpen(false);
        // The AI-suggested label the agent kept ticked: apply it now that
        // the chat is closed. Best-effort — the close itself already worked.
        const tag = suggested ? allTags.find((x) => x.id === suggested.id) : undefined;
        if (tag && !(conversation.labels ?? []).some((l) => l.id === tag.id)) {
          try {
            await addConversationLabel(conversation.id, tag.id);
            onLabelsChange(conversation.id, [...(conversation.labels ?? []), tag]);
          } catch (labelErr) {
            console.error("Failed to apply the suggested label:", labelErr);
          }
        }
      } catch (err) {
        console.error("Failed to close conversation:", err);
        toast.error(t("statusUpdateFailed"));
      } finally {
        setCloseBusy(false);
      }
    },
    [conversation, onStatusChange, onLabelsChange, allTags, t]
  );

  const handlePriorityChange = useCallback(
    async (priority: ConversationPriority) => {
      if (!conversation) return;

      await fetch(`/api/conversations/${conversation.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priority }),
      });

      onPriorityChange(conversation.id, priority);
    },
    [conversation, onPriorityChange]
  );

  const handleOpenTemplates = useCallback(() => {
    setTemplateModalOpen(true);
  }, []);

  const handleSendTemplate = useCallback(
    async (
      template: MessageTemplate,
      values: {
        body: string[];
        headerText?: string;
        buttonParams?: Record<number, string>;
      },
    ) => {
      if (!conversation) return;

      const renderedBody = renderTemplateBody(template.body_text, values.body);
      const tempId = `temp-${Date.now()}`;

      const optimisticMsg: Message = {
        id: tempId,
        conversation_id: conversation.id,
        sender_type: "agent",
        content_type: "template",
        content_text: renderedBody,
        template_name: template.name,
        channel_type: conversation.last_channel_type,
        status: "sending",
        created_at: new Date().toISOString(),
      };
      onNewMessage(optimisticMsg);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversation_id: conversation.id,
            message_type: "template",
            template_name: template.name,
            template_language: template.language,
            // Structured params drive the new send-builder path
            // (header media + URL button substitution). Body values
            // are mirrored under both shapes so the route can fall
            // back if the template row isn't found locally.
            template_message_params: {
              body: values.body,
              headerText: values.headerText,
              buttonParams: values.buttonParams,
            },
            template_params: values.body,
            content_text: renderedBody,
          }),
        });

        const payload = await res.json().catch(() => ({}));

        if (!res.ok) {
          const reason = payload?.error || `HTTP ${res.status}`;
          console.error("Failed to send template:", reason);
          notifySendFailure(payload, reason, conversation.last_channel_type, "sendTemplateFailed");
          markSendFailed(tempId, payload);
          return;
        }

        onUpdateMessage(tempId, { status: "sent" });
        onMessageSent?.();
      } catch (err) {
        console.error("Failed to send template:", err);
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(t("sendTemplateFailed", { reason }));
        onUpdateMessage(tempId, { status: "failed" });
      }
    },
    [conversation, onNewMessage, onUpdateMessage, t, notifySendFailure, markSendFailed],
  );

  // Build a quick id → Message map so reply quotes can be rendered without
  // an extra fetch — the thread already holds the full conversation.
  const messagesById = useMemo(() => {
    const map = new Map<string, Message>();
    for (const m of messages) map.set(m.id, m);
    return map;
  }, [messages]);

  // Images + videos in the thread, in order — the set the media viewer
  // pages through with ← / →.
  const mediaGallery = useMemo(() => collectMediaGallery(messages), [messages]);

  // Bucket reactions by their target message_id for O(1) per-bubble lookup.
  const reactionsByMessageId = useMemo(() => {
    const map = new Map<string, MessageReaction[]>();
    for (const r of reactions) {
      const bucket = map.get(r.message_id);
      if (bucket) bucket.push(r);
      else map.set(r.message_id, [r]);
    }
    return map;
  }, [reactions]);

  const contactDisplayName =
    contact?.name || (contact ? contactHandle(contact) : "") || t("customer");

  // Author label for a quoted message: "You" when we sent the parent,
  // contact name when the customer sent it.
  const authorLabelFor = useCallback(
    (m: Message): string => {
      const isAgentMsg =
        m.sender_type === "agent" || m.sender_type === "bot";
      return isAgentMsg ? "You" : contactDisplayName;
    },
    [contactDisplayName],
  );

  // ---- Knowledge base ---------------------------------------------------
  // "Add to knowledge base" from a message (or from the composer's
  // Knowledge tab) opens the shared article dialog, pre-filled. An agent's
  // reply becomes the answer under the customer's question just above it;
  // a customer message becomes the question, ready for an answer.
  const canAddKnowledge = useCapability("knowledge.draft");
  const [kbSeed, setKbSeed] = useState<{ key: number; seed: ArticleDraftSeed } | null>(null);
  const openKnowledgeDialog = useCallback((seed: ArticleDraftSeed) => {
    setKbSeed({ key: Date.now(), seed });
  }, []);
  const seedFromMessage = useCallback(
    (msg: Message): ArticleDraftSeed => {
      const text = (msg.content_text ?? "").trim();
      const conversationId = conversation?.id ?? null;
      if (msg.sender_type === "customer") {
        return { title: text.slice(0, 200), kind: "qa", sourceConversationId: conversationId };
      }
      const idx = messages.findIndex((m) => m.id === msg.id);
      const question = messages
        .slice(0, Math.max(idx, 0))
        .reverse()
        .find((m) => m.sender_type === "customer" && !m.is_internal && (m.content_text ?? "").trim());
      return {
        title: (question?.content_text ?? "").trim().slice(0, 200),
        content: text,
        kind: question ? "qa" : "article",
        sourceConversationId: conversationId,
      };
    },
    [messages, conversation?.id],
  );
  // What the composer's Knowledge tab searches on until the agent types:
  // the customer's last few messages.
  const knowledgeQuery = useMemo(() => buildKnowledgeQuery(messages), [messages]);

  const handleStartReply = useCallback(
    (msg: Message) => {
      setReplyTo({
        id: msg.id,
        authorLabel: authorLabelFor(msg),
        preview: buildReplyPreview(msg, tQuote),
      });
    },
    [authorLabelFor],
  );

  // Single reaction-set primitive. emoji === "" removes; otherwise adds/swaps.
  // The "toggle" semantic (pill click) is computed at the call site where the
  // current reactions for the bubble are already in scope — keeps this
  // function dependency-free w.r.t. the reaction list.
  const postReaction = useCallback(
    async (messageId: string, emoji: string) => {
      if (!user?.id || !conversation) {
        console.warn("[reactions] missing user or conversation");
        return;
      }
      if (messageId.startsWith("temp-")) {
        toast.error(t("waitForSending"));
        return;
      }

      const convId = conversation.id;
      const userId = user.id;
      let snapshot: MessageReaction[] = [];

      // Functional updater — captures the freshest reactions list, never a
      // stale closure. Snapshot stored for rollback on POST failure.
      setReactions((prev) => {
        snapshot = prev;
        const own = prev.find(
          (r) =>
            r.message_id === messageId &&
            r.actor_type === "agent" &&
            r.actor_id === userId,
        );
        if (emoji === "") return own ? prev.filter((r) => r !== own) : prev;
        if (own) return prev.map((r) => (r === own ? { ...own, emoji } : r));
        return [
          ...prev,
          {
            id: `temp-${Date.now()}`,
            message_id: messageId,
            conversation_id: convId,
            actor_type: "agent",
            actor_id: userId,
            emoji,
            created_at: new Date().toISOString(),
          },
        ];
      });

      try {
        const res = await fetch("/api/whatsapp/react", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message_id: messageId, emoji }),
        });
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}));
          throw new Error(payload?.error || `HTTP ${res.status}`);
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : "network error";
        toast.error(t("reactionFailed", { reason }));
        setReactions(snapshot);
      }
    },
    [conversation, user?.id, t],
  );

  // "Move to Trash" — soft-flags the message (pending_delete, migration
  // 062) rather than deleting it outright. It vanishes from this thread
  // immediately (filtered into `visibleMessages` above); an agent then
  // reviews everything flagged account-wide in the Pending Delete panel
  // and either restores it or clears it for real from there.
  const handleMoveToTrash = useCallback(
    async (messageId: string) => {
      if (messageId.startsWith("temp-")) return;
      const res = await fetch(`/api/messages/${messageId}/trash`, {
        method: 'POST',
      });
      if (!res.ok) {
        toast.error(t("trashFailed"));
        return;
      }
      onUpdateMessage(messageId, { pending_delete: true });
      toast.success(t("movedToTrash"));
    },
    [onUpdateMessage, t],
  );

  // "Delete" on a failed bubble. A saved failed message goes through the same
  // Move to Trash flag as any message; one that never reached the server (a
  // network error) only exists in this browser, so it is just hidden.
  const handleDiscardFailed = useCallback(
    async (message: Message) => {
      if (message.id.startsWith("temp-")) {
        onUpdateMessage(message.id, { pending_delete: true });
        return;
      }
      await handleMoveToTrash(message.id);
    },
    [handleMoveToTrash, onUpdateMessage],
  );

  // Ids with a resend in flight. The ref answers a second click in the same
  // tick (state would not have updated yet); the state drives the spinner. The
  // server also claims the row, so two tabs cannot both resend it.
  const resendingRef = useRef<Set<string>>(new Set());
  const [resendingIds, setResendingIds] = useState<Set<string>>(() => new Set());

  const handleResend = useCallback(
    async (message: Message) => {
      if (!conversation || message.id.startsWith("temp-")) return;
      if (resendingRef.current.has(message.id)) return;

      // On WhatsApp only a template can reopen a closed 24-hour window: do
      // not retry blindly, send the agent to Templates instead. (The server
      // checks this too.)
      if (
        message.channel_type === "whatsapp" &&
        message.content_type !== "template" &&
        sessionInfo.expired
      ) {
        toast.error(tFailure("windowClosed"));
        handleOpenTemplates();
        return;
      }

      resendingRef.current.add(message.id);
      setResendingIds(new Set(resendingRef.current));
      try {
        const res = await fetch(`/api/messages/${message.id}/resend`, { method: "POST" });
        const body = (await res.json().catch(() => ({}))) as SendFailureBody & {
          message_id?: string;
        };

        if (res.ok) {
          // The failed bubble is gone; the new one arrives through realtime.
          // Add it here as well in case realtime is behind (same id, so the
          // insert event is ignored when it lands).
          onUpdateMessage(message.id, { pending_delete: true });
          if (body.message_id) {
            onNewMessage({
              ...message,
              id: body.message_id,
              status: "sent",
              created_at: new Date().toISOString(),
              error_code: null,
              error_title: null,
              error_details: null,
              pending_delete: false,
            });
          }
          toast.success(tFailure("resent"));
          return;
        }

        if (body.code === "window_closed") {
          toast.error(tFailure("windowClosed"));
          handleOpenTemplates();
          return;
        }
        if (body.code === "in_progress") {
          toast.message(tFailure("resendBusy"));
          return;
        }
        if (body.failure) {
          onUpdateMessage(message.id, failedMessagePatch(body));
        }
        notifySendFailure(body, body.error || `HTTP ${res.status}`, message.channel_type);
      } catch (err) {
        console.error("Failed to resend message:", err);
        toast.error(
          tFailure("resendFailed", {
            reason: err instanceof Error ? err.message : "network error",
          }),
        );
      } finally {
        resendingRef.current.delete(message.id);
        setResendingIds(new Set(resendingRef.current));
      }
    },
    [
      conversation,
      sessionInfo.expired,
      tFailure,
      handleOpenTemplates,
      onUpdateMessage,
      onNewMessage,
      notifySendFailure,
    ],
  );

  const handleAssignChange = useCallback(
    async (agentId: string | null) => {
      if (!conversation) return;

      const res = await fetch(`/api/conversations/${conversation.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigned_agent_id: agentId }),
      });
      if (!res.ok) {
        console.error("Failed to update assignment:", res.status);
        toast.error(t("assignmentUpdateFailed"));
        return;
      }

      onAssignChange(conversation.id, agentId);
    },
    [conversation, onAssignChange, t],
  );

  const handleTeamChange = useCallback(
    async (teamId: string | null) => {
      if (!conversation) return;

      const res = await fetch(`/api/conversations/${conversation.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assigned_team_id: teamId }),
      });
      if (!res.ok) {
        console.error("Failed to update team assignment:", res.status);
        toast.error(t("teamAssignmentUpdateFailed"));
        return;
      }

      onTeamChange(conversation.id, teamId);
    },
    [conversation, onTeamChange, t],
  );

  const handleToggleLabel = useCallback(
    async (tag: Tag) => {
      if (!conversation) return;
      const current = conversation.labels ?? [];
      const isSelected = current.some((l) => l.id === tag.id);

      try {
        if (isSelected) {
          await deleteConversationLabel(conversation.id, tag.id);
          onLabelsChange(conversation.id, current.filter((l) => l.id !== tag.id));
        } else {
          await addConversationLabel(conversation.id, tag.id);
          onLabelsChange(conversation.id, [...current, tag]);
        }
      } catch (err) {
        console.error("Failed to update conversation label:", err);
        toast.error(t("labelUpdateFailed"));
      }
    },
    [conversation, onLabelsChange, t],
  );

  // ---- Agent handoff note --------------------------------------------
  // Reassigning to a different human agent opens a small "add context"
  // dialog instead of assigning immediately. A note (optional) posts as
  // an internal comment right before the assignment change, so it's the
  // most recent thing the new owner sees when they open the conversation.
  const [raiseTicketOpen, setRaiseTicketOpen] = useState(false);
  const [pendingHandoffAgent, setPendingHandoffAgent] = useState<Profile | null>(null);
  const [handoffBusy, setHandoffBusy] = useState(false);

  const handleConfirmHandoff = useCallback(
    async (note: string) => {
      if (!pendingHandoffAgent) return;
      setHandoffBusy(true);
      try {
        const trimmed = note.trim();
        if (trimmed) {
          const posted = await postCommentAndSync(
            t("handoffCommentBody", { note: trimmed }),
            [],
          );
          if (!posted) return; // error already toasted; don't reassign on a failed note
        }
        await handleAssignChange(pendingHandoffAgent.user_id);
        setPendingHandoffAgent(null);
      } finally {
        setHandoffBusy(false);
      }
    },
    [pendingHandoffAgent, postCommentAndSync, handleAssignChange, t],
  );

  // Empty state — same WhatsApp-style doodle background as the active
  // thread below, so swapping between empty/selected doesn't change the
  // pattern under the user's eye.
  if (!conversation || !contact) {
    return (
      <div className={cn("flex flex-1 flex-col items-center justify-center", CHAT_BG_CLASSES)}>
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
          <MessageSquare className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="mt-4 text-sm font-medium text-muted-foreground">
          {t("selectConversation")}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t("selectConversationHint")}
        </p>
      </div>
    );
  }

  const displayName = contact.name || contactHandle(contact);
  // Messages marked pending_delete (the "Move to Trash" action below)
  // vanish from the thread immediately — they're not gone yet, just
  // held in the account-wide Pending Delete panel until an agent
  // clears or restores them. `messagesById` above stays built from the
  // full, unfiltered `messages` so a reply-quote pointing at a now-
  // trashed message still resolves its preview text.
  const visibleMessages = messages.filter((m) => !m.pending_delete);
  const sessionMarkers = buildSessionMarkers(sessionEvents, conversation);
  const sessionMarkersById = new Map(sessionMarkers.map((e) => [e.id, e]));
  const messageGroups = groupMessagesByDate(
    mergeMarkersIntoTimeline(visibleMessages, sessionMarkers),
  );
  // Only the most recent email-rendered message defaults to expanded —
  // older ones in the same thread default collapsed to a one-line
  // preview (EmailBodyContent in message-bubble.tsx), the way a real
  // email client's history stays out of the way until you open it.
  // The "latest email" is the most recent message that is either an HTML
  // email (incoming) or an outbound message on an email/gmail channel.
  // Incoming HTML emails before it collapse; outbound emails always expand.
  const latestEmailMessageId =
    [...visibleMessages].reverse().find((m) =>
      m.content_html ||
      (m.sender_type !== 'customer' && (m.channel_type === 'email' || m.channel_type === 'gmail'))
    )?.id ?? null;
  const currentStatus = STATUS_OPTIONS.find(
    (s) => s.value === conversation.status
  );
  const currentPriority = PRIORITY_OPTIONS.find(
    (p) => p.value === conversation.priority
  );
  const assignedAgentId = conversation.assigned_agent_id ?? null;
  const currentAssignee = profiles.find((p) => p.user_id === assignedAgentId);
  const assignLabel = assignedAgentId
    ? (currentAssignee?.full_name ?? t("assigned"))
    : t("assign");

  const assignedTeamId = conversation.assigned_team_id ?? null;
  const currentTeam = teams.find((tm) => tm.id === assignedTeamId);
  const teamLabel = assignedTeamId ? (currentTeam?.name ?? t("team")) : t("team");

  const activeLabels = conversation.labels ?? [];

  return (
    // `min-w-0` is load-bearing: the page already puts min-w-0 on the
    // thread's flex *wrapper* (issue #165), but this root keeps the
    // default `min-width: auto`, so a single wide message (long unbroken
    // URL/word) expands the whole thread past its flex share and the chat
    // paints on top of the contact sidebar at lg+ — outgoing bubbles get
    // clipped and the hover toolbar overlaps the Tags panel. Letting the
    // root shrink lets the bubbles' break-words / max-w caps apply.
    // Issue #257.
    <div className={cn("flex min-w-0 flex-1 flex-col", CHAT_BG_CLASSES)}>
      {/* Header — solid card surface sits on top of the doodle so the
          name/avatar/dropdowns stay legible. */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-b border-border bg-card px-3 py-3 sm:px-4">
        <div className="flex min-w-0 flex-1 basis-56 items-center gap-2 sm:gap-3">
          {/* Back-to-list button — mobile only. Hidden on lg+ where the
              conversation list is always visible next to the thread. */}
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={t("backToConversations")}
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
          )}
          <div className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-foreground">
            {displayName.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">{displayName}</h2>
            <p className="truncate text-xs text-muted-foreground">
              {contactHandle(contact)}
            </p>
            <WidgetIdentityBadges identity={widgetIdentity} className="mt-0.5" />
            {/* Colour-coded tags (contact) and labels (conversation) —
                the same chips the list rows show. */}
            {(contact?.tags?.length ?? 0) + activeLabels.length > 0 && (
              <div className="mt-0.5 flex flex-wrap items-center gap-1">
                {(contact?.tags ?? []).slice(0, 4).map((tag) => (
                  <TagChip key={`tag-${tag.id}`} tag={tag} kind="tag" size="xs" title={t("tagTitle", { name: tag.name })} />
                ))}
                {activeLabels.slice(0, 4).map((tag) => (
                  <TagChip key={`label-${tag.id}`} tag={tag} kind="label" size="xs" title={t("labelTitle", { name: tag.name })} />
                ))}
              </div>
            )}
          </div>
          {/* Session timer badge — hidden on the narrowest phones so
              the name + back arrow keep their room. */}
          {conversation?.last_channel_type === "whatsapp" && (
          <Badge
            variant="outline"
            className={cn(
              "ml-1 hidden gap-1 border-border text-[10px] sm:inline-flex sm:ml-2",
              sessionInfo.expired ? "text-red-400" : "text-primary"
            )}
          >
            <Clock className="h-3 w-3" />
            {sessionInfo.remaining}
          </Badge>
          )}
        </div>

        <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
          {/* Contact-panel toggle — desktop only. The contact sidebar
              eats a chunk of horizontal width that crowds the thread on
              smaller laptops; this lets agents reclaim it when they just
              want to read and reply. Hidden on mobile, where the sidebar
              never renders as a permanent panel anyway. Issue #258. */}
          {onToggleTicketPanel && (
            <button
              type="button"
              onClick={onToggleTicketPanel}
              aria-label={ticketPanelOpen ? t("hideTicketHistory") : t("showTicketHistory")}
              title={ticketPanelOpen ? t("hideTicketHistory") : t("showTicketHistory")}
              aria-pressed={ticketPanelOpen}
              className={cn(
                "hidden h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground xl:inline-flex",
                ticketPanelOpen ? "text-primary" : "text-muted-foreground",
              )}
            >
              <TicketIcon className="h-4 w-4" />
            </button>
          )}

          {onOpenBackOffice && (
            <button
              type="button"
              onClick={onOpenBackOffice}
              aria-label={backOfficeMinimized ? tBackOffice("railLabelMinimised") : tBackOffice("railLabel")}
              title={backOfficeMinimized ? tBackOffice("railLabelMinimised") : tBackOffice("railLabel")}
              aria-haspopup="dialog"
              data-minimized={backOfficeMinimized ? "true" : "false"}
              className="relative inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring xl:hidden"
            >
              <Building2 className="h-4 w-4" aria-hidden="true" />
              {backOfficeMinimized && <span aria-hidden="true" className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-primary ring-2 ring-card" />}
            </button>
          )}

          {onToggleContactPanel && (
            <button
              type="button"
              onClick={onToggleContactPanel}
              aria-label={
                contactPanelOpen ? t("hideContactPanel") : t("showContactPanel")
              }
              title={contactPanelOpen ? t("hideContact") : t("showContact")}
              aria-pressed={contactPanelOpen}
              className={cn(
                "hidden h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-muted hover:text-foreground lg:inline-flex",
                contactPanelOpen ? "text-primary" : "text-muted-foreground",
              )}
            >
              {contactPanelOpen ? (
                <PanelRightClose className="h-4 w-4" />
              ) : (
                <PanelRightOpen className="h-4 w-4" />
              )}
            </button>
          )}

          {/* Manual refresh — forces a refetch of the messages + the
              conversation list (the parent bumps its resyncToken). Useful
              when realtime missed an event or the agent just wants to be
              sure nothing's stale. Only rendered when the parent wires
              up `onRefresh`. */}
          {onRefresh && (
            <button
              type="button"
              onClick={handleRefreshClick}
              disabled={isRefreshing}
              aria-label={t("refreshConversation")}
              title={t("refresh")}
              className={cn(
                "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60",
              )}
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5", isRefreshing && "animate-spin")}
              />
            </button>
          )}

          {/* Channel badge — static, not a control. Shows the channel of
              the MOST RECENT message (migration 048's last_channel_type
              rollup) — a merged conversation can span both channels, so
              this is a rollup, not a fixed per-conversation value. */}
          {(() => {
            const ChannelIcon = CHANNEL_ICONS[conversation.last_channel_type];
            return (
              <span
                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground"
                title={t(`channel.${conversation.last_channel_type}`)}
              >
                <ChannelIcon className="h-4 w-4" />
                <span className="hidden sm:inline">
                  {t(`channel.${conversation.last_channel_type}`)}
                </span>
              </span>
            );
          })()}

          {/* "Aging response" indicator (migration 049) — mirrors the
              chip in conversation-list.tsx. Only meaningful for a
              still-open/pending conversation genuinely waiting on us. */}
          {conversation.awaiting_response &&
            conversation.status !== "closed" &&
            conversation.last_customer_message_at &&
            (() => {
              const waitingMinutes =
                (now - new Date(conversation.last_customer_message_at!).getTime()) / 60000;
              const isBreached = waitingMinutes >= slaResponseMinutes;
              return (
                <span
                  className={cn(
                    "inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium",
                    isBreached
                      ? "bg-red-500/15 text-red-500"
                      : "bg-amber-500/15 text-amber-500",
                  )}
                  title={t("awaitingResponseSince", {
                    time: formatDistanceToNow(
                      new Date(conversation.last_customer_message_at!),
                      { addSuffix: true },
                    ),
                  })}
                >
                  <Clock className="h-3 w-3" />
                  <span className="hidden sm:inline">
                    {formatDistanceToNow(
                      new Date(conversation.last_customer_message_at!),
                      { addSuffix: false },
                    )}
                  </span>
                </span>
              );
            })()}

          {/* Raise ticket — ONE control. The ticket entry opens the
              create-ticket dialog pre-filled with this contact +
              conversation (so the new ticket links straight back to the
              chat it came from); where the person holds compliance.raise
              (migration 184; the capability goes with the workspace's
              compliance flag) it is a menu that also offers "Compliance
              request", and their raised requests show as status chips. */}
          <RaiseTicketMenu
            conversationId={conversation.id}
            canWorkTickets={canWorkTickets}
            onRaiseTicket={() => setRaiseTicketOpen(true)}
          />

          {/* Priority dropdown — manual set; the set_priority automation
              step (migration 047) sets the same column. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={!canManageConv}
              title={convHint}
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50",
                currentPriority?.color ?? "text-muted-foreground"
              )}
            >
              <Flag className="h-3 w-3" />
              <span className="hidden sm:inline">
                {t(`priority.${conversation.priority}`)}
              </span>
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="border-border bg-popover">
              {PRIORITY_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => handlePriorityChange(opt.value)}
                  className={cn("text-sm", opt.color)}
                >
                  <Flag className="mr-2 h-3 w-3" />
                  {t(`priority.${opt.value}`)}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Primary Close / Reopen action — one click for the most common workflow */}
          {conversation.status !== "closed" ? (
            <button
              type="button"
              disabled={!canManageConv}
              title={convHint}
              onClick={() => handleStatusChange("closed")}
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2.5 text-xs font-medium rounded-md transition-colors",
                "bg-primary/10 text-primary hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-50",
              )}
            >
              <Check className="h-3 w-3" />
              {t("statusClosed")}
            </button>
          ) : (
            <button
              type="button"
              disabled={!canManageConv}
              title={convHint}
              onClick={() => handleStatusChange("open")}
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2.5 text-xs font-medium rounded-md transition-colors",
                "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50",
              )}
            >
              <RefreshCw className="h-3 w-3" />
              {t("statusOpen")}
            </button>
          )}

          {/* Status dropdown — for Pending and other status changes */}
          {conversation.status !== "closed" && (
            <DropdownMenu>
              <DropdownMenuTrigger
                  disabled={!canManageConv}
                  title={convHint}
                  className={cn(
                    "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50",
                    currentStatus?.color ?? "text-muted-foreground"
                  )}>
                  <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="border-border bg-popover"
              >
                {STATUS_OPTIONS.map((opt) => (
                  <DropdownMenuItem
                    key={opt.value}
                    onClick={() => handleStatusChange(opt.value)}
                    className={cn("text-sm", opt.color)}
                  >
                    {t(`status${opt.label}`)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Assign dropdown */}
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={!canManageConv}
              title={convHint}
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50",
                assignedAgentId ? "text-primary" : "text-muted-foreground"
              )}
            >
              <UserPlus className="h-3 w-3" />
              <span className="hidden sm:inline">{assignLabel}</span>
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {profiles.length === 0 ? (
                <DropdownMenuItem disabled className="text-sm text-muted-foreground">
                  {t("noTeammates")}
                </DropdownMenuItem>
              ) : (
                profiles.map((p) => {
                  const isSelected = p.user_id === assignedAgentId;
                  const presence = getPresence(p.user_id);
                  return (
                    <DropdownMenuItem
                      key={p.id}
                      onClick={() => {
                        if (isSelected) return;
                        setPendingHandoffAgent(p);
                      }}
                      className={cn(
                        "text-sm",
                        isSelected ? "text-primary" : "text-popover-foreground"
                      )}
                    >
                      <PresenceDot
                        status={presence}
                        label={presenceLabel(
                          presence,
                          getRow(p.user_id)?.last_seen_at ?? null,
                          now
                        )}
                        className="mr-2"
                      />
                      <span className="flex-1">
                        {p.full_name}
                        {p.user_id === user?.id ? t("me") : ""}
                      </span>
                      {isSelected && <Check className="ml-2 h-3 w-3" />}
                    </DropdownMenuItem>
                  );
                })
              )}
              {assignedAgentId && (
                <>
                  <DropdownMenuSeparator className="bg-border" />
                  <DropdownMenuItem
                    onClick={() => handleAssignChange(null)}
                    className="text-sm text-muted-foreground"
                  >
                    {t("unassign")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Team dropdown — routes the conversation to a group (Tech,
              Compliance, Payments, ...) independently of the individual
              agent assignment above. */}
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={!canManageConv}
              title={convHint}
              className={cn(
                "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50",
                assignedTeamId ? "text-primary" : "text-muted-foreground"
              )}
            >
              {currentTeam ? (
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: currentTeam.color }}
                />
              ) : (
                <Users className="h-3 w-3" />
              )}
              <span className="hidden sm:inline">{teamLabel}</span>
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="border-border bg-popover"
            >
              {teams.length === 0 ? (
                <DropdownMenuItem disabled className="text-sm text-muted-foreground">
                  {t("noTeamsAvailable")}
                </DropdownMenuItem>
              ) : (
                teams.map((tm) => {
                  const isSelected = tm.id === assignedTeamId;
                  return (
                    <DropdownMenuItem
                      key={tm.id}
                      onClick={() => handleTeamChange(tm.id)}
                      className={cn(
                        "text-sm",
                        isSelected ? "text-primary" : "text-popover-foreground"
                      )}
                    >
                      <span
                        className="mr-2 h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tm.color }}
                      />
                      <span className="flex-1 truncate">{tm.name}</span>
                      {isSelected && <Check className="ml-2 h-3 w-3" />}
                    </DropdownMenuItem>
                  );
                })
              )}
              {assignedTeamId && (
                <>
                  <DropdownMenuSeparator className="bg-border" />
                  <DropdownMenuItem
                    onClick={() => handleTeamChange(null)}
                    className="text-sm text-muted-foreground"
                  >
                    {t("unassignTeam")}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Labels dropdown — conversation-level topic labels (billing,
              refund, urgent, ...), independent of the contact's own tags.
              Multi-select, same OR-filterable palette as the inbox
              sidebar's Labels filter. */}
          {allTags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                disabled={!canManageConv}
                title={convHint}
                className={cn(
                  "inline-flex items-center justify-center h-7 gap-1 px-2 text-xs rounded-md hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50",
                  activeLabels.length > 0 ? "text-primary" : "text-muted-foreground"
                )}
              >
                <TagIcon className="h-3 w-3" />
                <span className="hidden sm:inline">{t("labels")}</span>
                {activeLabels.length > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {activeLabels.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="max-h-64 w-56 border-border bg-popover"
              >
                {allTags.map((tag) => (
                  <DropdownMenuCheckboxItem
                    key={tag.id}
                    checked={activeLabels.some((l) => l.id === tag.id)}
                    onCheckedChange={() => handleToggleLabel(tag)}
                    className="text-sm text-popover-foreground"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: tag.color }}
                      />
                      <span className="truncate">{tag.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <WidgetDuplicateBar
        identity={widgetIdentity}
        onResolved={() => {
          void reloadWidgetIdentity();
          onRefresh?.();
        }}
      />

      {/* Messages Area. The closure form cards in it share ONE status fetch
          (CardStatusProvider; migration 185). */}
      <CardStatusProvider conversationId={conversation.id} cardCount={countLinkCards(visibleMessages)}>
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12">
            <p className="text-sm text-muted-foreground">{t("noMessagesYet")}</p>
            <p className="text-xs text-muted-foreground">
              {t("sendTemplateHint")}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {messageGroups.map((group) => (
              <div key={group.date}>
                {/* Date separator — the date sits centered ON a rule so
                    a new day is easy to spot while scrolling. */}
                <div className="mb-4 flex items-center gap-3" role="separator">
                  <div className="h-px flex-1 bg-border" />
                  <span className="rounded-full border border-border bg-card px-3 py-1 text-[11px] font-medium text-muted-foreground">
                    {formatDateSeparator(group.date, t)}
                  </span>
                  <div className="h-px flex-1 bg-border" />
                </div>
                {/* Messages */}
                <div className="space-y-2">
                  {group.messages.map((msg, idx) => {
                    if (isMarkerId(msg.id)) {
                      const event = sessionMarkersById.get(markerEventId(msg.id));
                      if (!event) return null;
                      return (
                        <SessionEventMarker
                          key={msg.id}
                          event={event}
                          actorName={
                            event.actor_user_id
                              ? (profiles.find((p) => p.user_id === event.actor_user_id)?.full_name ??
                                t("agentLabel"))
                              : null
                          }
                          targetName={
                            event.metadata?.agent_id
                              ? (profiles.find((p) => p.user_id === event.metadata.agent_id)?.full_name ?? null)
                              : null
                          }
                        />
                      );
                    }
                    const parent = msg.reply_to_message_id
                      ? messagesById.get(msg.reply_to_message_id)
                      : null;
                    const reply = parent
                      ? {
                          authorLabel:
                            parent.sender_type === "agent" || parent.sender_type === "bot"
                              ? t("me")
                              : contact?.name || contact?.phone || contact?.wallet_id || t("unknown"),
                          preview: buildReplyPreview(parent, tQuote),
                        }
                      : null;
                    // Only the first bubble of a same-sender run gets a
                    // name label, so it reads as a group header rather
                    // than repeating on every message. A comment (or any
                    // sender change, including one agent handing off to
                    // another) always breaks the run.
                    const prevMsg = idx > 0 ? group.messages[idx - 1] : null;
                    const sameSenderAsPrev =
                      !!prevMsg &&
                      !prevMsg.is_internal &&
                      prevMsg.sender_type === msg.sender_type &&
                      (msg.sender_type !== "agent" || prevMsg.sender_id === msg.sender_id);
                    const senderLabel = sameSenderAsPrev
                      ? undefined
                      : msg.sender_type === "customer"
                        ? contact?.name || contact?.phone || contact?.wallet_id || t("unknown")
                        : msg.sender_type === "bot"
                          ? t("botLabel")
                          : msg.sender_id === user?.id
                            ? t("meLabel")
                            : (profiles.find((p) => p.user_id === msg.sender_id)?.full_name ??
                              t("agentLabel"));
                    const msgReactions = reactionsByMessageId.get(msg.id);
                    // Toggle is computed at the call site — `msgReactions`
                    // and `user?.id` are already in scope, no extra hook.
                    const handlePillToggle = (emoji: string) => {
                      const own = msgReactions?.find(
                        (r) =>
                          r.actor_type === "agent" &&
                          r.actor_id === user?.id,
                      );
                      const next = own?.emoji === emoji ? "" : emoji;
                      void postReaction(msg.id, next);
                    };
                    // Internal comments render full-width — the isAgent-
                    // aligned, 75%-capped wrapper MessageActions applies
                    // is built for two-sided chat bubbles, and reply/react
                    // don't map cleanly onto a comment (there's no Meta
                    // wamid to quote or react to). Skip the wrapper.
                    if (msg.is_internal) {
                      return (
                        <MessageBubble
                          key={msg.id}
                          message={msg}
                          authorLabel={
                            msg.sender_id === user?.id
                              ? t("meLabel")
                              : profiles.find((p) => p.user_id === msg.sender_id)?.full_name
                          }
                        />
                      );
                    }
                    return (
                      <MessageActions
                        key={msg.id}
                        message={msg}
                        onReply={() => handleStartReply(msg)}
                        onReact={(emoji) => {
                          if (emoji) void postReaction(msg.id, emoji);
                        }}
                        onTrash={() => void handleMoveToTrash(msg.id)}
                        onAddToKnowledge={
                          canAddKnowledge && msg.content_type !== "link_card"
                            ? () => openKnowledgeDialog(seedFromMessage(msg))
                            : undefined
                        }
                        wide={!!msg.content_html}
                      >
                        <MessageBubble
                          message={msg}
                          reply={reply}
                          reactions={msgReactions}
                          currentUserId={user?.id}
                          onToggleReaction={handlePillToggle}
                          onOpenMedia={handleMediaChange}
                          senderLabel={senderLabel}
                          isLatestEmail={msg.id === latestEmailMessageId}
                          onResend={
                            // a closure form card is resent from the card (Send again) or the case: the generic route refuses it
                            msg.status === "failed" && !msg.id.startsWith("temp-") && msg.content_type !== "link_card"
                              ? () => void handleResend(msg)
                              : undefined
                          }
                          onDeleteFailed={
                            msg.status === "failed" ? () => void handleDiscardFailed(msg) : undefined
                          }
                          resending={resendingIds.has(msg.id)}
                        />
                      </MessageActions>
                    );
                  })}
                </div>
              </div>
            ))}
            {/* Vircle Chat: "typing..." while the user is writing. Keyed by conversation so
                switching threads starts clean (and drops the old subscription). */}
            {isVircleChat && (
              <VircleTypingIndicator
                key={conversation.id}
                conversationId={conversation.id}
                lastCustomerMessageId={
                  [...messages].reverse().find((m) => m.sender_type === "customer")?.id ?? null
                }
              />
            )}
          </div>
        )}
      </div>
      </CardStatusProvider>

      {/* AI auto-reply banner — take over an active bot, or resume it
          after a handoff. Renders nothing unless the account has
          auto-reply configured. */}
      <AiThreadBanner
        conversationId={conversation.id}
        disabled={conversation.ai_autoreply_disabled ?? false}
        handoffSummary={conversation.ai_handoff_summary}
        assignedAgentId={assignedAgentId}
        currentUserId={user?.id}
        onChange={(patch) => {
          if ("assigned_agent_id" in patch) {
            onAssignChange(conversation.id, patch.assigned_agent_id ?? null);
          }
        }}
      />

      {/* AI Copilot suggestion panel — proactively drafts a reply after the
          agent opens the conversation. Hides itself when dismissed or when
          AI is not configured. */}
      <AiCopilotPanel
        conversationId={conversation.id}
        hasCustomerMessages={messages.some((m) => m.sender_type === "customer")}
        onUseDraft={(text) => setCopilotDraft(text)}
      />

      {/* Collision detection: also-viewing bar */}
      {viewers.length > 0 && (
        <div className="flex items-center gap-2 border-t border-border bg-muted/30 px-4 py-1.5">
          <span className="text-xs text-muted-foreground">Also viewing:</span>
          <div className="flex -space-x-1">
            {viewers.slice(0, 5).map((v) => (
              <div
                key={v.user_id}
                title={v.full_name}
                className="relative inline-flex h-5 w-5 items-center justify-center overflow-hidden rounded-full border-2 border-background bg-primary/20 text-[9px] font-bold uppercase text-primary"
              >
                {v.avatar_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={v.avatar_url} alt={v.full_name} className="h-full w-full object-cover" />
                ) : (
                  v.full_name.charAt(0)
                )}
              </div>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">
            {viewers
              .slice(0, 2)
              .map((v) => v.full_name.split(" ")[0])
              .join(", ")}
            {viewers.length > 2 && ` and ${viewers.length - 2} others`}
          </span>
        </div>
      )}

      {/* Composer */}
      <MessageComposer
        conversationId={conversation.id}
        channelType={composer.initial ?? conversation.last_channel_type}
        availableChannels={availableChannels}
        inboxOffChannels={mailInbox.offChannels}
        sessionExpired={sessionInfo.expired}
        onSend={handleSend}
        onSendMedia={handleSendMedia}
        onSendInteractive={handleSendInteractive}
        onSendComment={handleSendComment}
        mentionCandidates={profiles}
        onOpenTemplates={handleOpenTemplates}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        knowledgeQuery={knowledgeQuery}
        contactLanguage={contact?.language ?? null}
        onAddToKnowledge={openKnowledgeDialog}
        copilotDraft={copilotDraft}
        onCopilotDraftConsumed={() => setCopilotDraft(null)}
      />

      {kbSeed && (
        <ArticleDialog
          key={kbSeed.key}
          open
          onOpenChange={(o) => {
            if (!o) setKbSeed(null);
          }}
          article={null}
          seed={kbSeed.seed}
          categories={[]}
          onSaved={() => {}}
        />
      )}

      <TemplatePicker
        open={templateModalOpen}
        onOpenChange={setTemplateModalOpen}
        onSelect={handleSendTemplate}
      />

      <HandoffNoteDialog
        open={pendingHandoffAgent !== null}
        onOpenChange={(open) => {
          if (!open) setPendingHandoffAgent(null);
        }}
        agentName={pendingHandoffAgent?.full_name ?? ""}
        onConfirm={handleConfirmHandoff}
        busy={handoffBusy}
      />

      <CloseConversationDialog
        open={closeDialogOpen}
        onOpenChange={setCloseDialogOpen}
        onConfirm={handleConfirmClose}
        busy={closeBusy}
        conversationId={conversation?.id ?? null}
      />

      <CreateTicketDialog
        open={raiseTicketOpen}
        onOpenChange={setRaiseTicketOpen}
        contactId={conversation.contact_id}
        conversationId={conversation.id}
      />

      {/* Full-size viewer for the thread's images/videos. Renders nothing
          until a bubble opens it. */}
      <MediaLightbox
        items={mediaGallery}
        activeId={mediaMessageId}
        onActiveIdChange={handleMediaChange}
        contactLabel={contactDisplayName}
      />
    </div>
  );
}
