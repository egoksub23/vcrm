"use client";

// RoomsList — shows all data rooms for the workspace.
// Renders in the Data Rooms tab of /share.

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, FolderOpen, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface RoomRow {
  id: string;
  title: string;
  description: string | null;
  token: string;
  status: "active" | "revoked";
  gate_type: string;
  download_enabled: boolean;
  view_count: number;
  first_opened_at: string | null;
  created_at: string;
}

interface RoomsListProps {
  onCreateRoom: () => void;
  canSend: boolean;
}

export function RoomsList({ onCreateRoom, canSend }: RoomsListProps) {
  const [rooms, setRooms] = useState<RoomRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/rooms");
      if (!res.ok) { toast.error("Could not load data rooms."); return; }
      const d = await res.json();
      setRooms((d.rooms ?? []) as RoomRow[]);
    } catch {
      toast.error("Could not load data rooms.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function copyLink(room: RoomRow) {
    const url = `${origin}/rooms/${room.token}`;
    await navigator.clipboard.writeText(url).catch(() => {});
    setCopied(room.id);
    setTimeout(() => setCopied((c) => (c === room.id ? null : c)), 2000);
  }

  async function revokeRoom(id: string) {
    const res = await fetch(`/api/rooms/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "revoked" }),
    });
    if (!res.ok) { toast.error("Could not revoke room."); return; }
    setRooms((prev) => prev.map((r) => r.id === id ? { ...r, status: "revoked" } : r));
    toast.success("Room revoked.");
  }

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (rooms.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <FolderOpen className="size-10 text-muted-foreground/40" />
        <p className="text-sm text-muted-foreground">No data rooms yet.</p>
        {canSend && (
          <Button size="sm" variant="outline" onClick={onCreateRoom}>
            Create your first data room
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border bg-muted/40">
            <th className="px-4 py-2.5 text-left font-medium text-muted-foreground">Room</th>
            <th className="px-4 py-2.5 text-left font-medium text-muted-foreground hidden sm:table-cell">Gate</th>
            <th className="px-4 py-2.5 text-right font-medium text-muted-foreground">Views</th>
            <th className="px-4 py-2.5 text-right font-medium text-muted-foreground hidden md:table-cell">Created</th>
            <th className="px-4 py-2.5 text-right font-medium text-muted-foreground">Status</th>
            <th className="px-4 py-2.5" />
          </tr>
        </thead>
        <tbody>
          {rooms.map((room, i) => (
            <tr
              key={room.id}
              className={`border-b border-border last:border-0 ${room.status === "revoked" ? "opacity-50" : ""} ${i % 2 === 0 ? "" : "bg-muted/10"}`}
            >
              <td className="px-4 py-3">
                <div className="flex items-center gap-2">
                  <FolderOpen className="size-4 text-muted-foreground shrink-0" />
                  <div className="min-w-0">
                    <p className="font-medium text-foreground truncate max-w-[200px] md:max-w-[300px]">{room.title}</p>
                    {room.description && (
                      <p className="text-xs text-muted-foreground truncate max-w-[200px] md:max-w-[300px]">{room.description}</p>
                    )}
                  </div>
                </div>
              </td>
              <td className="px-4 py-3 hidden sm:table-cell">
                <span className="capitalize text-xs text-muted-foreground">
                  {room.gate_type === "none" ? "Open" : room.gate_type}
                </span>
              </td>
              <td className="px-4 py-3 text-right">
                <span className="font-medium">{room.view_count}</span>
                {room.first_opened_at && (
                  <p className="text-[11px] text-muted-foreground">first {new Date(room.first_opened_at).toLocaleDateString()}</p>
                )}
              </td>
              <td className="px-4 py-3 text-right text-xs text-muted-foreground hidden md:table-cell">
                {new Date(room.created_at).toLocaleDateString()}
              </td>
              <td className="px-4 py-3 text-right">
                {room.status === "active" ? (
                  <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px]">Active</Badge>
                ) : (
                  <Badge variant="outline" className="text-[10px] text-muted-foreground">Revoked</Badge>
                )}
              </td>
              <td className="px-4 py-3 text-right">
                <div className="flex items-center justify-end gap-1">
                  {room.status === "active" && canSend && (
                    <>
                      <button
                        onClick={() => void copyLink(room)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                      >
                        {copied === room.id ? <Check className="size-3 text-primary" /> : <Copy className="size-3" />}
                        Copy
                      </button>
                      <button
                        onClick={() => void revokeRoom(room.id)}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:text-red-500 hover:bg-muted transition-colors"
                      >
                        Revoke
                      </button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
