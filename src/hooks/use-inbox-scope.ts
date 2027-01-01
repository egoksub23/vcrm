"use client";

import { useMemo } from "react";

import { useAuth } from "@/hooks/use-auth";
import { useMailInbox } from "@/hooks/use-mail-inbox";
import type { InboxTab } from "@/lib/inbox/channel-scope";

/**
 * What the Inbox leaves out for this person and workspace. The server and the database decide what they can read (migration 267); this keeps the screen
 * from offering tabs and filters that would always be empty.
 */
export function useInboxScope(): { whatsappOnly: boolean; hiddenTabs: InboxTab[] } {
  const { capabilities, capabilitiesLoading, accountRole } = useAuth();
  const { hideEmailTab } = useMailInbox();
  // Not limited until the permissions have loaded, so nobody else sees the tabs come and go.
  const whatsappOnly = !capabilitiesLoading && !!accountRole && !capabilities.has("channels.view-all");
  const hiddenTabs = useMemo<InboxTab[]>(
    () => (whatsappOnly ? ["emails", "comments"] : hideEmailTab ? ["emails"] : []),
    [whatsappOnly, hideEmailTab],
  );
  return { whatsappOnly, hiddenTabs };
}
