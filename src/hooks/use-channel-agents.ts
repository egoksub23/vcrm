"use client";

// The agents of a channel, for the @ list. Asked for only once "@" has been typed.
import { useEffect, useState } from "react";

export interface ChannelAgent {
  id: string;
  name: string;
}

const NONE: ChannelAgent[] = [];

export function useChannelAgents(channelId: string, wanted: boolean): ChannelAgent[] {
  const [found, setFound] = useState<{ channelId: string; agents: ChannelAgent[] } | null>(null);

  useEffect(() => {
    if (!wanted) return;
    let stale = false;
    // Anyone who may not see the channel's agents (or a direct message) gets a 404: no agents to offer.
    fetch(`/api/sembang/channels/${channelId}/agents`, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ isPrivate: boolean; agents: ChannelAgent[] }>) : null))
      .then((data) => {
        if (stale) return;
        const agents = data?.isPrivate ? data.agents.map((a) => ({ id: a.id, name: a.name })) : NONE;
        setFound({ channelId, agents });
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [channelId, wanted]);

  return found?.channelId === channelId ? found.agents : NONE;
}
