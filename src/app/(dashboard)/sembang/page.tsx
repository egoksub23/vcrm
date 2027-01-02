"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Hash, MessageSquareText, PenLine, Search as SearchIcon, Star, Users2 } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ChannelList } from "@/components/sembang/channel-list";
import { ChannelThread } from "@/components/sembang/channel-thread";
import { MentionsColumn } from "@/components/sembang/mentions-column";
import { MyTasksColumn } from "@/components/sembang/my-tasks-column";
import { CreateChannelDialog } from "@/components/sembang/create-channel-dialog";
import { NewDmDialog } from "@/components/sembang/new-dm-dialog";
import { ArchivedChannelsDialog } from "@/components/sembang/archived-channels-dialog";
import { StarredPanel } from "@/components/sembang/starred-panel";
import { DraftsPanel } from "@/components/sembang/drafts-panel";
import { SearchDialog } from "@/components/sembang/search-dialog";
import { ThreadsPanel } from "@/components/sembang/threads-panel";
import { MemberDirectoryDialog } from "@/components/sembang/member-directory-dialog";
import { BrowseChannelsDialog } from "@/components/sembang/browse-channels-dialog";
import { useSembangSidebarRealtime } from "@/hooks/use-sembang-realtime";
import { useAuth } from "@/hooks/use-auth";
import { hasMinRole } from "@/lib/auth/roles";
import { NotifyToggle } from "@/components/notifications/notify-toggle";
import { AlertsToggle } from "@/components/sembang/alerts-toggle";
import type { SembangChannelSummary, SembangMyTaskItem } from "@/types";

// `useSearchParams` (the `?c=<id>` deep link from the notifications page)
// requires a Suspense boundary or the production build bails to CSR and
// errors out — same wrapper shape as the Inbox page.
export default function SembangPage() {
  return (
    <Suspense fallback={null}>
      <SembangPageInner />
    </Suspense>
  );
}

function SembangPageInner() {
  const t = useTranslations("Sembang.page");
  const searchParams = useSearchParams();
  const deepLinkChannelId = searchParams.get("c");
  const { accountRole } = useAuth();
  // Anyone with menu.sembang access CAN create a channel (no extra gate),
  // but the empty state nudges admins/owners toward doing so and points
  // everyone else at asking one instead — see create-channel-dialog.tsx.
  const canCreateHint = hasMinRole(accountRole ?? "viewer", "admin");

  const [channels, setChannels] = useState<SembangChannelSummary[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);
  // P4 — the sidebar's persistent "Mentions" entry (replaces the old
  // header-icon Sheet). Mutually exclusive with `activeChannelId`:
  // selecting one always clears the other.
  const [mentionsViewActive, setMentionsViewActive] = useState(false);
  // "My Tasks" — same mutual-exclusivity treatment as Mentions above.
  const [myTasksViewActive, setMyTasksViewActive] = useState(false);
  const [openMyTasksCount, setOpenMyTasksCount] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);

  // ---- Migration 100: DMs, archive, search, starred ----------------------
  const [newDmOpen, setNewDmOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [starredOpen, setStarredOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  // ---- Migration 101: global threads, member directory, browse channels --
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);

  // ---- P4: global Drafts (client-only, no migration) ---------------------
  const [draftsOpen, setDraftsOpen] = useState(false);

  const autoSelectedForDeepLinkRef = useRef<string | null>(null);

  const fetchChannels = useCallback(async () => {
    try {
      const res = await fetch("/api/sembang/channels", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setChannels((data.channels as SembangChannelSummary[]) ?? []);
      setLoadError(false);
    } catch (err) {
      console.error("Failed to load Sembang channels:", err);
      setLoadError(true);
    }
  }, []);

  useEffect(() => {
    void fetchChannels();
  }, [fetchChannels]);

  // Badge count for the sidebar's "My Tasks" entry — fetched once on
  // mount and again whenever MyTasksColumn reports a change (toggle/
  // delete). Not a live realtime subscription (see my-tasks-column.tsx's
  // own "known, accepted simplifications" note): someone else assigning
  // you a task elsewhere won't bump this until you revisit the page.
  const fetchMyTasksCount = useCallback(async () => {
    try {
      const res = await fetch("/api/sembang/my-tasks", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const results = (data.results as SembangMyTaskItem[]) ?? [];
      setOpenMyTasksCount(results.filter((r) => r.task.status === "open").length);
    } catch (err) {
      console.error("Failed to load My Tasks count:", err);
    }
  }, []);

  useEffect(() => {
    void fetchMyTasksCount();
  }, [fetchMyTasksCount]);

  // Coalesce bursts of realtime events (several messages, a batch add of
  // members) into a single refetch instead of hammering the list route.
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefetch = useCallback(() => {
    if (refetchTimerRef.current) return;
    refetchTimerRef.current = setTimeout(() => {
      refetchTimerRef.current = null;
      void fetchChannels();
    }, 400);
  }, [fetchChannels]);
  useEffect(() => {
    return () => {
      if (refetchTimerRef.current) clearTimeout(refetchTimerRef.current);
    };
  }, []);

  useSembangSidebarRealtime({
    onChannelEvent: scheduleRefetch,
    onMemberEvent: scheduleRefetch,
    onMessageEvent: scheduleRefetch,
  });

  // `?c=<channelId>` deep link — the notifications page links here as
  // `/sembang?c=<channelId>`. Fires once per URL value via the ref, same
  // idea as the Inbox page's deep-link handling.
  useEffect(() => {
    if (!deepLinkChannelId) return;
    if (autoSelectedForDeepLinkRef.current === deepLinkChannelId) return;
    autoSelectedForDeepLinkRef.current = deepLinkChannelId;
    setMentionsViewActive(false);
    setMyTasksViewActive(false);
    setActiveChannelId(deepLinkChannelId);
  }, [deepLinkChannelId]);

  const handleSelect = useCallback((channel: SembangChannelSummary) => {
    setMentionsViewActive(false);
    setMyTasksViewActive(false);
    setActiveChannelId(channel.id);
    // Optimistic — ChannelThread calls the mark-read route itself and
    // reports back via onChannelRead; this just clears the badge
    // immediately so the click feels instant.
    setChannels((prev) =>
      prev?.map((c) => (c.id === channel.id && c.unreadCount > 0 ? { ...c, unreadCount: 0 } : c)) ?? prev,
    );
  }, []);

  // Clicking a browser alert while Sembang is already open (see public/sw.js).
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const open = (event: MessageEvent) => {
      if (event.data?.type !== "sembang:open") return;
      setMentionsViewActive(false);
      setMyTasksViewActive(false);
      setActiveChannelId(event.data.channelId as string);
    };
    navigator.serviceWorker.addEventListener("message", open);
    navigator.serviceWorker.startMessages();
    return () => navigator.serviceWorker.removeEventListener("message", open);
  }, []);

  const handleSelectMentions = useCallback(() => {
    setActiveChannelId(null);
    setMyTasksViewActive(false);
    setMentionsViewActive(true);
  }, []);

  const handleSelectMyTasks = useCallback(() => {
    setActiveChannelId(null);
    setMentionsViewActive(false);
    setMyTasksViewActive(true);
  }, []);

  // Drafts panel only knows the channel id (it reads channel names off
  // its own `channels` prop for display, not a full summary row) — looks
  // it up and delegates to handleSelect above; falls back to setting the
  // id directly if the channel has since dropped out of the loaded list.
  const handleSelectChannelId = useCallback(
    (channelId: string) => {
      const channel = channels?.find((c) => c.id === channelId);
      if (channel) handleSelect(channel);
      else setActiveChannelId(channelId);
    },
    [channels, handleSelect],
  );

  const handleChannelRead = useCallback((channelId: string) => {
    setChannels((prev) =>
      prev?.map((c) => (c.id === channelId && c.unreadCount > 0 ? { ...c, unreadCount: 0 } : c)) ?? prev,
    );
  }, []);

  // Mobile "back" — deselect the channel so the list pane comes back.
  const handleBack = useCallback(() => {
    setMentionsViewActive(false);
    setMyTasksViewActive(false);
    setActiveChannelId(null);
  }, []);

  const handleChannelCreated = useCallback((channel: SembangChannelSummary) => {
    setChannels((prev) => [channel, ...(prev ?? []).filter((c) => c.id !== channel.id)]);
    setActiveChannelId(channel.id);
    setCreateOpen(false);
  }, []);

  // POST /api/sembang/dms only returns a `SembangChannel` (no
  // `dmParticipantNames`/`unreadCount`/etc. — those are summary-row-only
  // fields from the list RPC), so unlike handleChannelCreated above this
  // can't build a summary row locally; it selects the DM right away and
  // refetches the sidebar list to pick up its real summary row.
  const handleDmCreated = useCallback(
    (channelId: string) => {
      setActiveChannelId(channelId);
      setNewDmOpen(false);
      void fetchChannels();
    },
    [fetchChannels],
  );

  const handleChannelArchived = useCallback((channelId: string) => {
    setChannels((prev) => prev?.filter((c) => c.id !== channelId) ?? prev);
    setActiveChannelId((prev) => (prev === channelId ? null : prev));
  }, []);

  // The sidebar's "X" on a DM row (migration 106) — hides that DM from
  // the caller's own sidebar until a new message arrives or they re-open
  // it. Also closes it if it's the one currently open: leaving it open
  // would otherwise immediately re-mark-read (message-list-growth effect
  // in channel-thread.tsx) and undo the hide right away.
  const handleHideDm = useCallback(
    async (channelId: string) => {
      setChannels((prev) => prev?.filter((c) => c.id !== channelId) ?? prev);
      setActiveChannelId((prev) => (prev === channelId ? null : prev));
      try {
        const res = await fetch(`/api/sembang/channels/${channelId}/hide`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hidden: true }),
        });
        if (!res.ok) throw new Error("failed");
      } catch {
        toast.error(t("hideDmFailed"));
        void fetchChannels();
      }
    },
    [fetchChannels, t],
  );

  const handleChannelUnarchived = useCallback(() => {
    void fetchChannels();
  }, [fetchChannels]);

  // Migration 101 — BrowseChannelsDialog just joined a public channel:
  // select it and refetch the sidebar list so it appears there (the
  // dialog itself already dropped it from its own local list).
  const handleChannelJoined = useCallback(
    (channelId: string) => {
      setActiveChannelId(channelId);
      setBrowseOpen(false);
      void fetchChannels();
    },
    [fetchChannels],
  );

  const hasActiveChannel = !!activeChannelId;
  // Mentions/My Tasks views collapse the sidebar on mobile the same way
  // a real channel selection does — they occupy the same "detail pane" slot.
  const hasActiveDetail = hasActiveChannel || mentionsViewActive || myTasksViewActive;
  const hasChannels = (channels?.length ?? 0) > 0;
  const totalUnreadMentions = (channels ?? []).reduce((sum, c) => sum + c.unreadMentionCount, 0);

  return (
    <div className="-m-4 flex h-[calc(100vh-3.5rem)] flex-col overflow-hidden sm:-m-6">
      {/* Migration 100 — global entry points that span every channel/DM at
          once, so they live above the two-pane layout rather than inside
          either pane. */}
      <div className="flex shrink-0 items-center justify-end gap-1 border-b border-border bg-card px-3 py-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("searchAriaLabel")}
          title={t("searchAriaLabel")}
          onClick={() => setSearchOpen(true)}
        >
          <SearchIcon className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("starredAriaLabel")}
          title={t("starredAriaLabel")}
          onClick={() => setStarredOpen(true)}
        >
          <Star className="h-4 w-4" />
        </Button>
        {/* Migration 101 — global "Threads you're in" and member directory,
            same header-bar pattern as the P2 Search/Starred buttons. */}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("threadsAriaLabel")}
          title={t("threadsAriaLabel")}
          onClick={() => setThreadsOpen(true)}
        >
          <MessageSquareText className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("directoryAriaLabel")}
          title={t("directoryAriaLabel")}
          onClick={() => setDirectoryOpen(true)}
        >
          <Users2 className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("draftsAriaLabel")}
          title={t("draftsAriaLabel")}
          onClick={() => setDraftsOpen(true)}
        >
          <PenLine className="h-4 w-4" />
        </Button>
        <NotifyToggle />
        <AlertsToggle />
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* Left panel: channel list. Hidden on mobile when a channel is
            selected so the thread can occupy the full width, same
            hasActiveConv-style collapse the Inbox page uses. */}
        <div
          className={cn(
            "flex h-full flex-1 lg:flex-none",
            hasActiveDetail ? "hidden lg:flex" : "flex",
          )}
        >
          <ChannelList
            channels={channels}
            activeChannelId={activeChannelId}
            onSelect={handleSelect}
            onCreateClick={() => setCreateOpen(true)}
            onNewDmClick={() => setNewDmOpen(true)}
            onArchivedClick={() => setArchivedOpen(true)}
            onBrowseClick={() => setBrowseOpen(true)}
            loadError={loadError}
            mentionsActive={mentionsViewActive}
            unreadMentionsTotal={totalUnreadMentions}
            onSelectMentions={handleSelectMentions}
            myTasksActive={myTasksViewActive}
            openMyTasksTotal={openMyTasksCount}
            onSelectMyTasks={handleSelectMyTasks}
            onHideDm={handleHideDm}
          />
        </div>

        {/* Right panel: mentions view, My Tasks view, channel thread, or
            an empty state when nothing is selected yet / the account
            has no channels at all. */}
        <div
          className={cn(
            "flex h-full min-w-0 flex-1 lg:flex",
            hasActiveDetail ? "flex" : "hidden lg:flex",
          )}
        >
          {mentionsViewActive ? (
            <MentionsColumn onCleared={fetchChannels} />
          ) : myTasksViewActive ? (
            <MyTasksColumn onChanged={fetchMyTasksCount} />
          ) : channels !== null && !hasChannels && !activeChannelId ? (
            <div className="flex flex-1 flex-col items-center justify-center bg-background">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
                <Hash className="h-8 w-8 text-muted-foreground" />
              </div>
              <h3 className="mt-4 text-sm font-medium text-muted-foreground">{t("emptyTitle")}</h3>
              <p className="mt-1 max-w-xs text-center text-xs text-muted-foreground">
                {canCreateHint ? t("emptyHintCreate") : t("emptyHintAskAdmin")}
              </p>
            </div>
          ) : (
            <ChannelThread
              channelId={activeChannelId}
              onBack={handleBack}
              onChannelRead={handleChannelRead}
              onChannelArchived={handleChannelArchived}
            />
          )}
        </div>
      </div>

      <CreateChannelDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={handleChannelCreated} />
      <NewDmDialog open={newDmOpen} onOpenChange={setNewDmOpen} onCreated={handleDmCreated} />
      <ArchivedChannelsDialog
        open={archivedOpen}
        onOpenChange={setArchivedOpen}
        onUnarchived={handleChannelUnarchived}
      />
      <StarredPanel open={starredOpen} onOpenChange={setStarredOpen} />
      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} channels={channels ?? []} />
      <ThreadsPanel open={threadsOpen} onOpenChange={setThreadsOpen} />
      <MemberDirectoryDialog open={directoryOpen} onOpenChange={setDirectoryOpen} />
      <BrowseChannelsDialog open={browseOpen} onOpenChange={setBrowseOpen} onJoined={handleChannelJoined} />
      <DraftsPanel open={draftsOpen} onOpenChange={setDraftsOpen} channels={channels} onSelectChannel={handleSelectChannelId} />
    </div>
  );
}
