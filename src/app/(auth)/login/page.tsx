"use client";

import { LoginShowcase } from "@/components/auth/login-showcase";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { signIn } from "next-auth/react";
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
import { Loader2, ChevronDown } from "lucide-react";

// Google / Microsoft SVG logos (inline — no external asset dependency)
function GoogleLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="h-5 w-5 shrink-0">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
    </svg>
  );
}

function MicrosoftLogo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="h-5 w-5 shrink-0">
      <path fill="#f25022" d="M1 1h10v10H1z"/>
      <path fill="#00a4ef" d="M13 1h10v10H13z"/>
      <path fill="#7fba00" d="M1 13h10v10H1z"/>
      <path fill="#ffb900" d="M13 13h10v10H13z"/>
    </svg>
  );
}

type OAuthProvider = "google" | "azure";

const NEXTAUTH_PROVIDER: Record<OAuthProvider, string> = {
  google: "google",
  azure: "microsoft-entra-id",
};

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}

function LoginPageInner() {
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("invite");
  // From the link mailed at sign-up: signing in with it confirms the email.
  const confirmToken = searchParams.get("confirm");
  const t = useTranslations("LoginPage");
  const tOAuth = useTranslations("AuthOAuth");

  const [email, setEmail] = useState(searchParams.get("email") ?? "");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(
    searchParams.get("error") === "oauth_failed"
      ? tOAuth("callbackFailed")
      : searchParams.get("error") === "link_expired"
        ? t("linkExpired")
        : searchParams.get("error") === "use_google"
          ? tOAuth("useGoogle")
          : searchParams.get("error") === "use_microsoft"
            ? tOAuth("useMicrosoft")
            : null,
  );
  const [loading, setLoading] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<OAuthProvider | null>(null);
  const [showPasswordForm, setShowPasswordForm] = useState(true);

  const oauthNext = inviteToken ? `/join/${encodeURIComponent(inviteToken)}` : "/dashboard";

  const handleOAuth = async (provider: OAuthProvider) => {
    setError(null);
    setOauthLoading(provider);
    try {
      await signIn(NEXTAUTH_PROVIDER[provider], { callbackUrl: oauthNext });
    } catch {
      setError(tOAuth("callbackFailed"));
      setOauthLoading(null);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const result = await signIn("credentials", {
      email,
      password,
      ...(confirmToken ? { confirmToken } : {}),
      redirect: false,
    });

    if (result?.error) {
      setError(confirmToken ? t("confirmFailed") : t("invalidCredentials"));
      setLoading(false);
      return;
    }

    window.location.href = oauthNext;
  };

  const anyBusy = loading || oauthLoading !== null;

  return (
    <LoginShowcase>
      <Card className="mx-auto w-full max-w-md gap-5 rounded-[2rem] border-border bg-card px-2 py-7 shadow-[0_12px_40px_rgb(18_36_96/0.10)]">
        <CardHeader className="items-center text-center">
          <CardTitle style={{ fontFamily: "inherit" }} className="text-2xl font-bold text-foreground">
            {inviteToken ? t("titleAccept") : t("titleWelcome")}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {inviteToken ? t("descAccept") : t("descWelcome")}
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          {error && (
            <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {confirmToken && !error && (
            <div role="status" className="rounded-lg border border-border bg-muted px-4 py-3 text-sm text-foreground">
              {t("confirmNotice")}
            </div>
          )}

          {/* ── SSO buttons — prominent, at the top ───────────────── */}
          <Button
            type="button"
            variant="outline"
            disabled={anyBusy}
            onClick={() => handleOAuth("google")}
            className="relative h-11 w-full border-border text-foreground hover:bg-muted disabled:opacity-50"
          >
            {oauthLoading === "google" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <GoogleLogo />
            )}
            <span className="ml-2">{tOAuth("continueWithGoogle")}</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            disabled={anyBusy}
            onClick={() => handleOAuth("azure")}
            className="relative h-11 w-full border-border text-foreground hover:bg-muted disabled:opacity-50"
          >
            {oauthLoading === "azure" ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <MicrosoftLogo />
            )}
            <span className="ml-2">{tOAuth("continueWithMicrosoft")}</span>
          </Button>

          {/* ── Password form — collapsed by default ──────────────── */}
          <div className="mt-1">
            <button
              type="button"
              onClick={() => setShowPasswordForm((v) => !v)}
              className="flex w-full items-center justify-center gap-1.5 py-1 text-sm text-muted-foreground hover:text-foreground"
            >
              {t("signInWithPassword")}
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-200 ${showPasswordForm ? "rotate-180" : ""}`}
              />
            </button>

            {showPasswordForm && (
              <form onSubmit={handleLogin} className="mt-3 flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="email" className="text-muted-foreground">
                    {t("emailLabel")}
                  </Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder={t("emailPlaceholder")}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password" className="text-muted-foreground">
                      {t("passwordLabel")}
                    </Label>
                    <Link
                      href="/forgot-password"
                      className="text-sm text-primary hover:text-primary/80"
                    >
                      {t("forgotPassword")}
                    </Link>
                  </div>
                  <Input
                    id="password"
                    type="password"
                    placeholder={t("passwordPlaceholder")}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    className="border-border bg-muted text-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-primary/20"
                  />
                </div>

                <Button
                  type="submit"
                  disabled={anyBusy}
                  className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {loading ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      {t("signingIn")}
                    </>
                  ) : (
                    t("signIn")
                  )}
                </Button>
              </form>
            )}
          </div>

          <p className="mt-2 text-center text-sm text-muted-foreground">
            {t("noAccount")}{" "}
            <Link
              href={
                inviteToken
                  ? `/signup?invite=${encodeURIComponent(inviteToken)}`
                  : "/signup"
              }
              className="text-primary hover:text-primary/80"
            >
              {t("createAccount")}
            </Link>
          </p>
        </CardContent>
      </Card>
    </LoginShowcase>
  );
}
