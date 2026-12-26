"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { Building2, ChevronRight, Loader2 } from "lucide-react";
import type { AccountSummary } from "@/types/next-auth";

export default function SelectAccountPage() {
  return (
    <Suspense fallback={null}>
      <SelectAccountInner />
    </Suspense>
  );
}

function SelectAccountInner() {
  const { data: session, update } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get("next") ?? "/dashboard";
  const [selecting, setSelecting] = useState<string | null>(null);

  const accounts = (session?.user as { accounts?: AccountSummary[] } | undefined)
    ?.accounts ?? [];

  async function selectAccount(accountId: string) {
    setSelecting(accountId);
    try {
      await update({ active_account_id: accountId });
      window.location.assign(next);
    } catch {
      setSelecting(null);
    }
  }

  if (!session) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-md">
        {/* Header */}
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <Building2 className="h-6 w-6 text-primary" />
          </div>
          <h1 className="text-xl font-semibold text-foreground">
            Choose a workspace
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Your account has access to multiple workspaces. Pick one to continue.
          </p>
        </div>

        {/* Account list */}
        <div className="flex flex-col gap-2">
          {accounts.length === 0 && (
            <div className="rounded-xl border border-border bg-card px-4 py-8 text-center text-sm text-muted-foreground">
              No workspaces found.{" "}
              <button
                type="button"
                onClick={() => router.push("/login")}
                className="text-primary hover:underline"
              >
                Sign in again
              </button>
            </div>
          )}

          {accounts.map((acct) => {
            const busy = selecting === acct.id;
            return (
              <button
                key={acct.id}
                type="button"
                disabled={selecting !== null}
                onClick={() => selectAccount(acct.id)}
                className="flex items-center gap-4 rounded-xl border border-border bg-card px-5 py-4 text-left transition-colors hover:border-primary/50 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
              >
                {/* Avatar */}
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-sm font-semibold text-primary">
                  {acct.name ? acct.name[0].toUpperCase() : "?"}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">
                    {acct.name || "Unnamed workspace"}
                  </div>
                  <div className="mt-0.5 text-xs capitalize text-muted-foreground">
                    {acct.role}
                  </div>
                </div>
                {busy ? (
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                )}
              </button>
            );
          })}
        </div>

        <p className="mt-6 text-center text-xs text-muted-foreground">
          Signed in as{" "}
          <span className="font-medium text-foreground">
            {session.user?.email ?? "unknown"}
          </span>
        </p>
      </div>
    </div>
  );
}
