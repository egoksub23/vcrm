"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { AuthProvider, useAuth } from "@/hooks/use-auth";
import { BottomNav } from "./bottom-nav";
import { MobileUnreadProvider } from "./mobile-unread-context";

function MobileShellInner({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !user) router.push("/login");
  }, [user, loading, router]);

  if (loading || !user) {
    return (
      <div className="h-dvh flex items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  return (
    <div
      className="flex flex-col bg-background overflow-hidden"
      style={{ height: "100dvh" }}
    >
      <main
        className="flex-1 overflow-hidden"
        style={{ paddingBottom: "calc(3.5rem + env(safe-area-inset-bottom, 0px))" }}
      >
        {children}
      </main>
      <BottomNav />
    </div>
  );
}

export function MobileShell({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <MobileUnreadProvider>
        <MobileShellInner>{children}</MobileShellInner>
      </MobileUnreadProvider>
    </AuthProvider>
  );
}
