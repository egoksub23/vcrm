"use client";

import { AuthBrand } from "@/components/auth/auth-brand";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

// Opened from the link mailed to a new sign-in email. Opening it changes nothing: the signed-in person presses the button.
export default function ConfirmEmailPage() {
  return (
    <Suspense fallback={null}>
      <ConfirmEmail />
    </Suspense>
  );
}

function ConfirmEmail() {
  const t = useTranslations("ConfirmEmailPage");
  const token = useSearchParams().get("token");
  const [busy, setBusy] = useState(false);
  const [newEmail, setNewEmail] = useState<string | null>(null);
  const [problem, setProblem] = useState<"linkInvalid" | "signInFirst" | "failed" | null>(token ? null : "linkInvalid");

  const confirm = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch("/api/account/me/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (res.ok) setNewEmail(((await res.json()) as { email: string }).email);
      else setProblem(res.status === 400 ? "linkInvalid" : res.status === 401 ? "signInFirst" : "failed");
    } catch {
      setProblem("failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <AuthBrand />
          <CardTitle className="text-xl text-foreground">{t("title")}</CardTitle>
          {!newEmail && <CardDescription className="text-muted-foreground">{t("description")}</CardDescription>}
        </CardHeader>
        <CardContent className="space-y-4">
          {problem && (
            <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              {t(problem)}
            </div>
          )}
          {newEmail ? (
            <>
              <p role="status" className="break-words text-center text-sm text-foreground">{t("done", { email: newEmail })}</p>
              {/* A full page load, so that the app reads the new address. */}
              <a href="/settings" className={buttonVariants({ className: "w-full" })}>{t("continue")}</a>
            </>
          ) : problem === "signInFirst" ? (
            <a href="/login" className={buttonVariants({ className: "w-full" })}>{t("signIn")}</a>
          ) : problem !== "linkInvalid" ? (
            <Button className="w-full" onClick={confirm} disabled={busy}>
              {busy ? t("confirming") : t("confirm")}
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
