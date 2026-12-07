"use client";

import { useState } from "react";
import { LogOut, User, PlusSquare, Share, X } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useInstallPrompt } from "@/hooks/use-install-prompt";

export default function MobileMePage() {
  const { user, profile, signOut } = useAuth();
  const { state, triggerInstall } = useInstallPrompt();
  const [showIosGuide, setShowIosGuide] = useState(false);

  const displayName = profile?.full_name ?? user?.email ?? "—";
  const email = user?.email ?? "";
  const initials = displayName
    .split(" ")
    .map((w: string) => w[0])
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

      <div className="flex-1 px-4 pb-6 flex flex-col gap-3">
        {/* Add to Home Screen */}
        {state === "android" && (
          <button
            onClick={() => void triggerInstall()}
            className="w-full flex items-center gap-3 rounded-lg border border-border px-4 py-3 text-sm font-medium hover:bg-muted/50 active:bg-muted transition-colors"
          >
            <PlusSquare className="h-4 w-4 text-primary flex-shrink-0" />
            <div className="text-left">
              <p className="font-medium">Add to Home Screen</p>
              <p className="text-xs text-muted-foreground">Install Vircle Halo as an app</p>
            </div>
          </button>
        )}
        {state === "ios" && (
          <button
            onClick={() => setShowIosGuide(true)}
            className="w-full flex items-center gap-3 rounded-lg border border-border px-4 py-3 text-sm font-medium hover:bg-muted/50 active:bg-muted transition-colors"
          >
            <PlusSquare className="h-4 w-4 text-primary flex-shrink-0" />
            <div className="text-left">
              <p className="font-medium">Add to Home Screen</p>
              <p className="text-xs text-muted-foreground">Install Vircle Halo as an app</p>
            </div>
          </button>
        )}

        <button
          onClick={() => void signOut()}
          className="w-full flex items-center justify-center gap-2 rounded-lg border border-destructive/40 text-destructive px-4 py-3 text-sm font-medium hover:bg-destructive/5 transition-colors"
        >
          <LogOut className="h-4 w-4" />
          Sign out
        </button>
      </div>

      {/* iOS "Add to Home Screen" instruction sheet */}
      {showIosGuide && (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-end bg-black/40"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className="bg-background rounded-t-2xl px-6 pt-5 pb-10 flex flex-col gap-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Add to Home Screen</h2>
              <button
                onClick={() => setShowIosGuide(false)}
                className="p-1 rounded-full text-muted-foreground hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <ol className="flex flex-col gap-4">
              <li className="flex items-start gap-3">
                <span className="h-6 w-6 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">1</span>
                <div>
                  <p className="text-sm font-medium">Tap the Share button</p>
                  <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1">
                    Look for <Share className="h-3.5 w-3.5 inline-block" /> in Safari&apos;s bottom toolbar
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="h-6 w-6 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">2</span>
                <div>
                  <p className="text-sm font-medium">Scroll down and tap <strong>&ldquo;Add to Home Screen&rdquo;</strong></p>
                  <p className="text-xs text-muted-foreground mt-0.5">It may be in the second row of icons</p>
                </div>
              </li>
              <li className="flex items-start gap-3">
                <span className="h-6 w-6 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5">3</span>
                <div>
                  <p className="text-sm font-medium">Tap <strong>&ldquo;Add&rdquo;</strong> in the top-right</p>
                  <p className="text-xs text-muted-foreground mt-0.5">Vircle Halo will appear on your home screen</p>
                </div>
              </li>
            </ol>

            <button
              onClick={() => setShowIosGuide(false)}
              className="w-full rounded-xl bg-primary text-primary-foreground py-3 text-sm font-semibold"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
