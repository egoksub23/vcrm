// /rooms/[token]: public data room viewer. No login required.
// Gate screen first if required, then document grid.

import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { RoomGate } from "@/components/rooms/room-gate";
import { RoomViewer } from "@/components/rooms/room-viewer";
import { loadRoom } from "./load";

interface PageProps { params: Promise<{ token: string }> }

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { token } = await params;
  const loaded = await loadRoom(token);
  return loaded.kind === "ok" ? { title: loaded.room.title } : {};
}

export default async function RoomPage({ params }: PageProps) {
  const { token } = await params;
  const loaded = await loadRoom(token);

  if (loaded.kind === "invalid") notFound();
  if (loaded.kind === "busy") {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground text-sm">
        Too many requests. Please try again in a moment.
      </div>
    );
  }

  const { room } = loaded;

  if (!room.gateCleared && room.gateType !== "none") {
    return (
      <RoomGate
        token={token}
        title={room.title}
        gateType={room.gateType as "email" | "otp"}
        branding={room.branding}
      />
    );
  }

  return <RoomViewer token={token} room={room} />;
}
