"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MessageSquare, Hash, Ticket, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { useMobileUnread } from "./mobile-unread-context";

const TABS = [
  { href: "/m/inbox",   label: "Inbox",   Icon: MessageSquare, badgeKey: "inbox" as const },
  { href: "/m/sembang", label: "Sembang", Icon: Hash,          badgeKey: "sembang" as const },
  { href: "/m/tickets", label: "Tickets", Icon: Ticket,        badgeKey: null },
  { href: "/m/me",      label: "Me",      Icon: User,          badgeKey: null },
] as const;

export function BottomNav() {
  const pathname = usePathname();
  const unread = useMobileUnread();

  return (
    <nav
      className="fixed bottom-0 inset-x-0 z-50 bg-background border-t border-border"
      style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
    >
      <div className="flex h-14">
        {TABS.map(({ href, label, Icon, badgeKey }) => {
          const active = pathname.startsWith(href);
          const count = badgeKey ? unread[badgeKey] : 0;
          return (
            <Link
              key={href}
              href={href}
              className={cn(
                "flex-1 flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors",
                active ? "text-primary" : "text-muted-foreground",
              )}
            >
              <div className="relative">
                <Icon className={cn("h-5 w-5", active && "stroke-[2.25]")} />
                {count > 0 && (
                  <span className="absolute -top-1 -right-1.5 min-w-[14px] h-3.5 rounded-full bg-primary text-primary-foreground text-[9px] font-bold flex items-center justify-center px-0.5 leading-none">
                    {count > 99 ? "99+" : count}
                  </span>
                )}
              </div>
              <span>{label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
