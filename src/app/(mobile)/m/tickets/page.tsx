"use client";

import { Ticket } from "lucide-react";

export default function MobileTicketsPage() {
  return (
    <div className="flex flex-col h-full">
      <header className="flex items-center h-14 px-4 border-b border-border flex-shrink-0">
        <h1 className="text-base font-semibold">Tickets</h1>
      </header>
      <div className="flex-1 flex flex-col items-center justify-center gap-3 text-muted-foreground">
        <Ticket className="h-10 w-10 opacity-30" />
        <p className="text-sm">Ticket management coming soon</p>
      </div>
    </div>
  );
}
