"use client";

import { LogOut, User } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";

export default function MobileMePage() {
  const { user, profile, signOut } = useAuth();

  const displayName = profile?.full_name ?? user?.email ?? "—";
  const email = user?.email ?? "";
  const initials = displayName
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <header className="flex items-center h-14 px-4 border-b border-border flex-shrink-0">
        <h1 className="text-base font-semibold">Me</h1>
      </header>

      <div className="flex flex-col items-center gap-3 pt-10 pb-6 px-4">
        {profile?.avatar_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={profile.avatar_url}
            alt={displayName}
            className="h-20 w-20 rounded-full object-cover"
          />
        ) : (
          <div className="h-20 w-20 rounded-full bg-primary/15 flex items-center justify-center">
            <span className="text-2xl font-semibold text-primary">{initials || <User className="h-8 w-8" />}</span>
          </div>
        )}
        <div className="text-center">
          <p className="text-base font-semibold">{displayName}</p>
          {email && <p className="text-sm text-muted-foreground">{email}</p>}
        </div>
      </div>

      <div className="flex-1 px-4 pb-6">
        <button
          onClick={() => void signOut()}
          className="w-full flex items-center justify-center gap-2 rounded-lg border border-destructive/40 text-destructive px-4 py-3 text-sm font-medium hover:bg-destructive/5 transition-colors"
        >
          <LogOut className="h-4 w-4" />
          Sign out
        </button>
      </div>
    </div>
  );
}
