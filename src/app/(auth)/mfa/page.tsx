"use client";

import { AuthBrand } from "@/components/auth/auth-brand";
import { Suspense, useState, useEffect, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Loader2, Shield, Smartphone, Mail } from "lucide-react";

export default function MfaPage() {
  return (
    <Suspense fallback={null}>
      <MfaPageInner />
    </Suspense>
  );
}

function MfaPageInner() {
  const { data: session, status, update } = useSession();
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = searchParams.get("next") ?? "/dashboard";

  const [code, setCode] = useState("");
  const [remember, setRemember] = useState(false);
  const [method, setMethod] = useState<"email" | "totp">("email");
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [hasTotp, setHasTotp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // If session is not MFA-pending, redirect to destination.
  useEffect(() => {
    if (status === "loading") return;
    if (!session?.user) {
      router.replace("/login");
      return;
    }
    if (!session.user.mfaPending) {
      router.replace(next);
    }
  }, [session, status, router, next]);

  // On load: check if user has TOTP and send initial email code.
  useEffect(() => {
    if (status !== "authenticated" || !session?.user?.mfaPending) return;
    checkTotpAndSendCode();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  async function checkTotpAndSendCode() {
    const res = await fetch("/api/auth/mfa/status");
    if (!res.ok) return;
    const data = await res.json() as { hasTotp: boolean; trustedDevice?: boolean };

    // Trusted device — auto-complete MFA without asking for a code.
    if (data.trustedDevice) {
      await finishSignIn();
      return;
    }

    setHasTotp(data.hasTotp);
    if (data.hasTotp) {
      setMethod("totp");
    } else {
      // No TOTP — auto-send email code.
      await doSendCode();
    }
  }

  // Refresh the session: the server unlocks it if it recorded this sign-in as passed.
  async function finishSignIn() {
    const updated = await update({});
    if (!updated?.user || updated.user.mfaPending) {
      setError("We could not finish signing you in. Please try again.");
      return;
    }
    router.replace(next);
  }

  async function doSendCode() {
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/mfa/send-code", { method: "POST" });
      if (!res.ok) {
        const d = await res.json() as { error?: string };
        setError(d.error ?? "Failed to send code");
        return;
      }
      setCodeSent(true);
      setMethod("email");
      setCountdown(60);
      inputRef.current?.focus();
    } finally {
      setSending(false);
    }
  }

  // Countdown timer for resend button
  useEffect(() => {
    if (countdown <= 0) return;
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);

  async function handleVerify(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;
    setError(null);
    setLoading(true);

    try {
      const res = await fetch("/api/auth/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim(), method, remember }),
      });

      const data = await res.json() as { success?: boolean; error?: string };

      if (!res.ok || !data.success) {
        setError(data.error ?? "Invalid code. Please try again.");
        setCode("");
        inputRef.current?.focus();
        return;
      }

      await finishSignIn();
    } finally {
      setLoading(false);
    }
  }

  if (status === "loading" || !session?.user?.mfaPending) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <AuthBrand />
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/10">
            <Shield className="h-6 w-6 text-primary" />
          </div>
          <CardTitle className="text-xl text-foreground">Two-step verification</CardTitle>
          <CardDescription className="text-muted-foreground">
            {method === "totp"
              ? "Enter the 6-digit code from your authenticator app."
              : "We sent a 6-digit code to your email address."}
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          {error && (
            <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-400">
              {error}
            </div>
          )}

          {/* Method switcher */}
          {hasTotp && (
            <div className="flex rounded-lg border border-border p-1 gap-1">
              <button
                type="button"
                onClick={() => { setMethod("email"); setCode(""); setError(null); if (!codeSent) doSendCode(); }}
                className={`flex flex-1 items-center justify-center gap-2 rounded-md py-2 text-sm font-medium transition-colors ${method === "email" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                <Mail className="h-4 w-4" /> Email code
              </button>
              <button
                type="button"
                onClick={() => { setMethod("totp"); setCode(""); setError(null); }}
                className={`flex flex-1 items-center justify-center gap-2 rounded-md py-2 text-sm font-medium transition-colors ${method === "totp" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
              >
                <Smartphone className="h-4 w-4" /> Authenticator app
              </button>
            </div>
          )}

          <form onSubmit={handleVerify} className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="code" className="text-muted-foreground">
                {method === "totp" ? "Code from app" : "Email code"}
              </Label>
              <Input
                id="code"
                ref={inputRef}
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="000000"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                autoComplete="one-time-code"
                className="border-border bg-muted text-center text-2xl font-mono tracking-[0.5em] text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
              />
            </div>

            <div className="flex items-center gap-2">
              <input
                id="remember"
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="h-4 w-4 rounded border-border accent-primary"
              />
              <Label htmlFor="remember" className="text-sm text-muted-foreground cursor-pointer">
                Remember this computer for 30 days
              </Label>
            </div>

            <Button
              type="submit"
              disabled={loading || code.length !== 6}
              className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {loading ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Verifying…</>
              ) : (
                "Verify and sign in"
              )}
            </Button>
          </form>

          {method === "email" && (
            <div className="text-center">
              <button
                type="button"
                disabled={countdown > 0 || sending}
                onClick={doSendCode}
                className="text-sm text-primary hover:text-primary/80 disabled:text-muted-foreground disabled:cursor-not-allowed"
              >
                {sending ? (
                  <span className="flex items-center gap-1 justify-center">
                    <Loader2 className="h-3 w-3 animate-spin" /> Sending…
                  </span>
                ) : countdown > 0 ? (
                  `Resend code in ${countdown}s`
                ) : (
                  "Resend code"
                )}
              </button>
            </div>
          )}

          <p className="text-center text-xs text-muted-foreground">
            Lost access?{" "}
            <a href="mailto:support@vircle.com" className="text-primary hover:text-primary/80">
              Contact support
            </a>
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
