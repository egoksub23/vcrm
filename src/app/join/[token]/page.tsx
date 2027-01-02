'use client';

// ============================================================
// /join/[token] — invitation redemption landing page.
//
// Five UI states driven by:
//   - the peek result (server-validated invite payload), and
//   - whether the visitor is currently authenticated.
//
//   ┌──────────────────────┬───────────────┬──────────────────────────────┐
//   │ peek                 │ auth          │ render                        │
//   ├──────────────────────┼───────────────┼──────────────────────────────┤
//   │ loading              │ —             │ spinner                       │
//   │ ok:false (any reason)│ —             │ friendly error + signup       │
//   │ ok:true              │ signed out    │ SSO buttons + "sign in" link  │
//   │ ok:true              │ signed in     │ "Accept" button → redeem      │
//   └──────────────────────┴───────────────┴──────────────────────────────┘
//
// We deliberately do NOT redeem automatically on page load — the
// invitee should confirm what account/role they're accepting.
// ============================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { signIn } from 'next-auth/react';
import {
  AlertTriangle,
  CheckCircle,
  Loader2,
  MailX,
  ShieldCheck,
  UsersRound,
} from 'lucide-react';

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

import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useSession, signOut as nextAuthSignOut } from 'next-auth/react';
import { dropPushSubscription } from '@/hooks/use-push-subscription';

interface PeekOk {
  ok: true;
  account_name: string;
  role: 'admin' | 'agent' | 'viewer';
  expires_at: string;
  /** Migration 108. Set only for an email-targeted invite. */
  email: string | null;
  /** Migration 242. Controls which login methods are shown. */
  auth_policy: 'any' | 'sso_only' | 'microsoft_only' | 'google_only';
}
interface PeekFail {
  ok: false;
  reason: 'not_found' | 'used' | 'expired' | 'server_error';
}
type PeekResult = PeekOk | PeekFail;

// Message keys per peek failure reason — resolved through `t` inside
// the component (hooks can't run at module level). Snake_case reasons
// come from the API; the catalogue uses camelCase leaves.
const FAIL_KEY: Record<PeekFail['reason'], 'notFound' | 'used' | 'expired' | 'serverError'> = {
  not_found: 'notFound',
  used: 'used',
  expired: 'expired',
  server_error: 'serverError',
};

export default function JoinPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token;
  const searchParams = useSearchParams();
  const autoAccept = searchParams.get('accept') === '1';
  const t = useTranslations('JoinPage');
  // Role labels are shared with Settings → Members so the invite page
  // and the member list always agree on what a role is called.
  const tRoles = useTranslations('Settings.roles');

  const [peek, setPeek] = useState<PeekResult | null>(null);
  // Auth state from NextAuth — AuthProvider lives inside the (dashboard)
  // route group and doesn't reach this page; useSession() works standalone.
  // undefined = still loading; null = signed out; string = authenticated user id
  const { data: session, status: sessionStatus } = useSession();
  const authedUserId = sessionStatus === 'loading' ? undefined : (session?.user?.id ?? null);
  // Only meaningful once authedUserId is a real id — used to pre-empt an
  // email-targeted invite's mismatch error with a clear message instead
  // of letting the visitor find out only after clicking Accept.
  const authedEmail = session?.user?.email ?? null;
  const [accepting, setAccepting] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<'google' | 'azure' | null>(null);
  // `redeem_invitation` returns 409 when the caller's current account
  // has domain data, or they're already a member of a shared account.
  // A transient toast wasn't enough — the user has no actionable next
  // step. Surface a blocking modal that walks them through it.
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const autoAcceptFired = useRef(false);

  // Extracted so the "Try again" button on the server_error card
  // can re-run the same logic without remounting the component.
  const loadPeekAndAuth = useCallback(async () => {
    if (!token) return;
    setPeek(null);
    try {
      const peekRes = await fetch(`/api/invitations/${encodeURIComponent(token)}/peek`, {
        cache: 'no-store',
      });
      const peekBody = (await peekRes.json()) as PeekResult;
      setPeek(peekBody);
    } catch (err) {
      console.error('[join] peek error:', err);
      setPeek({ ok: false, reason: 'server_error' });
    }
  }, [token]);

  // Fetch peek on mount. Rate-limited per-IP (30/min) so double-mounting
  // in React 19 strict mode dev is harmless. Auth state comes from
  // useSession() above. `cancelled` flag drops setState if unmounted mid-fetch.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    (async () => {
      try {
        const peekRes = await fetch(`/api/invitations/${encodeURIComponent(token)}/peek`, {
          cache: 'no-store',
        });
        const peekBody = (await peekRes.json()) as PeekResult;
        if (cancelled) return;
        setPeek(peekBody);
      } catch (err) {
        console.error('[join] peek error:', err);
        if (cancelled) return;
        setPeek({ ok: false, reason: 'server_error' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleAccept = useCallback(async () => {
    if (!token) return;
    setAccepting(true);
    try {
      const res = await fetch(
        `/api/invitations/${encodeURIComponent(token)}/redeem`,
        { method: 'POST' },
      );
      if (!res.ok) {
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        // 409 = caller already has data / is in another shared
        // account. The redeem RPC's error message is descriptive
        // enough to show directly; we open a modal so the user has
        // a clear next-action (sign out → use different email)
        // rather than a 3-second toast.
        if (res.status === 409) {
          setConflictMessage(payload.error || t('conflictDefault'));
        } else {
          toast.error(payload.error || t('acceptFailed'));
        }
        setAccepting(false);
        return;
      }
      toast.success(t('welcome'));
      // Full reload (not router.push) so AuthProvider re-fetches
      // the profile with the new account_id and account_role.
      window.location.href = '/dashboard';
    } catch (err) {
      console.error('[join] redeem error:', err);
      toast.error(t('serverUnreachable'));
      setAccepting(false);
    }
  }, [token, t]);

  // Migration 108 — an email-targeted invite can only be redeemed by
  // that exact email; check it here too so the visitor sees a clear
  // explanation instead of only finding out after clicking Accept.
  const emailMismatch = Boolean(
    peek?.ok && peek.email && authedEmail && peek.email.toLowerCase() !== authedEmail.toLowerCase(),
  );

  // Auto-accept when the user arrives back from an SSO flow (?accept=1 in URL).
  // The ref prevents double-firing in React strict mode.
  useEffect(() => {
    if (
      autoAccept &&
      !autoAcceptFired.current &&
      authedUserId &&
      peek?.ok &&
      !emailMismatch &&
      !accepting
    ) {
      autoAcceptFired.current = true;
      handleAccept();
    }
  }, [autoAccept, authedUserId, peek, emailMismatch, accepting, handleAccept]);

  // A new Google / Microsoft invitee is joined as the login is created, so
  // the invitation is already used by the time they land back here.
  const joinedAtSignIn = Boolean(autoAccept && authedUserId && peek && !peek.ok && peek.reason === 'used');
  useEffect(() => {
    if (joinedAtSignIn) window.location.href = '/dashboard';
  }, [joinedAtSignIn]);

  const handleSignOutAndRetry = useCallback(async () => {
    setSigningOut(true);
    try {
      // Same as signing out elsewhere: this browser stops receiving the old person's alerts.
      await dropPushSubscription().catch(() => {});
      await nextAuthSignOut({ redirect: false });
      // Hard reload so the new auth state propagates everywhere
      // (middleware, AuthProvider). Preserves the invite token in
      // the URL so the rebuilt page renders the signed-out CTA path.
      window.location.reload();
    } catch (err) {
      console.error('[join] sign-out error:', err);
      toast.error(t('signOutFailed'));
      setSigningOut(false);
    }
  }, [t]);

  // ----- Loading state (peek pending OR auth not yet resolved) -----
  if (peek === null || authedUserId === undefined || joinedAtSignIn) {
    return (
      <Card className="w-full max-w-md border-border bg-card">
        <CardContent className="flex flex-col items-center gap-3 py-12">
          <Loader2 className="size-6 animate-spin text-primary" />
          <p className="text-sm text-muted-foreground">{t('verifying')}</p>
        </CardContent>
      </Card>
    );
  }

  // ----- Peek failed -----
  if (!peek.ok) {
    const failKey = FAIL_KEY[peek.reason];
    return (
      <Card className="w-full max-w-md border-border bg-card">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-red-500/10">
            <MailX className="h-6 w-6 text-red-400" />
          </div>
          <CardTitle className="text-xl text-foreground">
            {t(`fail.${failKey}Title`)}
          </CardTitle>
          <CardDescription className="text-muted-foreground">
            {t(`fail.${failKey}Body`)}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {/* For server_error the failure is transient — the network
              flapped or the peek endpoint hiccupped. Try-again is
              the right primary action; the "create account" /
              "sign in" links stay as secondary options. Other
              failure reasons (not_found / used / expired) are
              terminal for this token, so no retry — just the
              signup/sign-in escape hatches. */}
          {peek.reason === 'server_error' ? (
            <>
              <Button
                onClick={loadPeekAndAuth}
                className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {t('tryAgain')}
              </Button>
              <Link href="/signup">
                <Button
                  variant="outline"
                  className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {t('createNewAccount')}
                </Button>
              </Link>
            </>
          ) : (
            <>
              <Link href="/signup">
                <Button className="w-full bg-primary text-primary-foreground hover:bg-primary/90">
                  {t('createNewAccount')}
                </Button>
              </Link>
              <Link href="/login">
                <Button
                  variant="outline"
                  className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {t('signIn')}
                </Button>
              </Link>
            </>
          )}
        </CardContent>
      </Card>
    );
  }

  // ----- Peek OK -----
  const inviteHeader = (
    <CardHeader className="items-center text-center">
      <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
        <UsersRound className="h-6 w-6 text-primary" />
      </div>
      <CardTitle className="text-xl text-foreground">
        {t.rich('invitedTo', {
          name: peek.account_name,
          account: (chunks) => <span className="text-primary">{chunks}</span>,
        })}
      </CardTitle>
      <CardDescription className="text-muted-foreground">
        {t.rich('joinAs', {
          role: tRoles(peek.role),
          date: new Date(peek.expires_at).toLocaleDateString(undefined, {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
          }),
          badge: (chunks) => (
            <span className="inline-flex items-center gap-1 text-foreground">
              <ShieldCheck className="size-3.5 text-primary" />
              {chunks}
            </span>
          ),
        })}
      </CardDescription>
      {peek.email && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t.rich('targetedEmail', {
            email: peek.email,
            bold: (chunks) => <span className="text-foreground">{chunks}</span>,
          })}
        </p>
      )}
    </CardHeader>
  );

  // ----- Authed: show Accept button (or the email-mismatch notice) -----
  if (authedUserId) {
    return (
      <>
        <Card className="w-full max-w-md border-border bg-card">
          {inviteHeader}
          <CardContent className="flex flex-col gap-3">
            {/* Email mismatch: show a warning but do NOT block — the
                redeem RPC validates on the server; the client check is
                informational only. Blocking here caused an unbreakable
                loop when the user's SSO email differed from the invite. */}
            {emailMismatch && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                {t('emailMismatch', { invited: peek.email!, current: authedEmail! })}
              </div>
            )}
            <Button
              onClick={handleAccept}
              disabled={accepting}
              className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {accepting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  {t('accepting')}
                </>
              ) : (
                <>
                  <CheckCircle className="size-4" />
                  {t('acceptInvitation')}
                </>
              )}
            </Button>
            {emailMismatch ? (
              <Button
                variant="outline"
                onClick={handleSignOutAndRetry}
                disabled={signingOut}
                className="w-full border-border text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {signingOut ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t('signingOut')}
                  </>
                ) : (
                  t('signOutSwitch')
                )}
              </Button>
            ) : (
              <p className="text-center text-xs text-muted-foreground">
                {t('acceptNote', { name: peek.account_name })}
              </p>
            )}
          </CardContent>
        </Card>

        {/* Conflict modal — opens when the redeem endpoint returns 409
            (caller already in a shared account or has domain data).
            Blocks the flow until the user picks a recovery action so
            they aren't stuck retrying an inevitable failure. */}
        <Dialog
          open={conflictMessage !== null}
          onOpenChange={(open) => {
            if (!open) setConflictMessage(null);
          }}
        >
          <DialogContent className="bg-popover border-border sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 text-popover-foreground">
                <AlertTriangle className="size-4 text-amber-400" />
                {t('conflictTitle', { name: peek.account_name })}
              </DialogTitle>
              <DialogDescription className="text-muted-foreground">
                {conflictMessage}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-2 text-xs text-muted-foreground">
              <p>
                {t.rich('conflictBody', {
                  name: peek.account_name,
                  account: (chunks) => (
                    <span className="text-popover-foreground">{chunks}</span>
                  ),
                })}
              </p>
            </div>
            <DialogFooter className="bg-popover border-border">
              <Button
                variant="outline"
                onClick={() => setConflictMessage(null)}
                className="border-border text-popover-foreground hover:bg-muted"
              >
                {t('staySignedIn')}
              </Button>
              <Button
                onClick={handleSignOutAndRetry}
                disabled={signingOut}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {signingOut ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    {t('signingOut')}
                  </>
                ) : (
                  t('signOutSwitch')
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  // ----- Not authed: SSO buttons + fallback links -----
  // ?accept=1 tells the page to auto-redeem once the OAuth callback lands.
  const callbackUrl = `/join/${encodeURIComponent(token!)}?accept=1`;
  const emailParam = peek.email ? `&email=${encodeURIComponent(peek.email)}` : '';
  const policy = peek.auth_policy ?? 'any';

  const showGoogle    = policy === 'any' || policy === 'sso_only' || policy === 'google_only';
  const showMicrosoft = policy === 'any' || policy === 'sso_only' || policy === 'microsoft_only';
  const showPassword  = policy === 'any';

  const handleOAuth = async (provider: 'google' | 'azure') => {
    setOauthLoading(provider);
    await signIn(provider === 'google' ? 'google' : 'microsoft-entra-id', { callbackUrl });
  };

  return (
    <Card className="w-full max-w-md border-border bg-card">
      {inviteHeader}
      <CardContent className="flex flex-col gap-3">
        {/* SSO buttons — shown according to workspace auth policy */}
        {showGoogle && (
          <Button
            type="button"
            variant="outline"
            disabled={oauthLoading !== null}
            onClick={() => handleOAuth('google')}
            className="relative h-11 w-full border-border text-foreground hover:bg-muted disabled:opacity-50"
          >
            {oauthLoading === 'google' ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleLogo />}
            <span className="ml-2">{t('continueWithGoogle')}</span>
          </Button>
        )}

        {showMicrosoft && (
          <Button
            type="button"
            variant="outline"
            disabled={oauthLoading !== null}
            onClick={() => handleOAuth('azure')}
            className="relative h-11 w-full border-border text-foreground hover:bg-muted disabled:opacity-50"
          >
            {oauthLoading === 'azure' ? <Loader2 className="h-4 w-4 animate-spin" /> : <MicrosoftLogo />}
            <span className="ml-2">{t('continueWithMicrosoft')}</span>
          </Button>
        )}

        {/* Password fallback — only when policy allows it */}
        {showPassword && (
          <>
            <div className="relative my-1">
              <div className="absolute inset-0 flex items-center">
                <span className="w-full border-t border-border" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-card px-2 text-muted-foreground">{t('or')}</span>
              </div>
            </div>
            <Link href={`/login?invite=${encodeURIComponent(token!)}${emailParam}`}>
              <Button
                variant="ghost"
                className="w-full text-muted-foreground hover:text-foreground"
              >
                {t('haveAccount')}
              </Button>
            </Link>
          </>
        )}
      </CardContent>
    </Card>
  );
}
