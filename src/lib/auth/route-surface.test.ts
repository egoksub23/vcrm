import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// ============================================================
// The HTTP surface, as an inventory.
//
// Two rules that stop a new route from quietly becoming an open door:
//
//  1. Every API route authenticates the caller in a way this file recognises
//     (session + capability, API key, operator, cron secret, a webhook signature,
//     a visitor token). A route with none of them must be listed in PUBLIC_ROUTES
//     with the reason it is safe, so a new one fails here until someone has looked.
//
//  2. A route that uses the service-role client (it bypasses row level security)
//     must refer to an account somewhere, otherwise nothing scopes what it
//     touches to one workspace. System-wide jobs and provider webhooks are the
//     reviewed exceptions in SYSTEM_ROUTES.
//
// Heuristic by design (it reads source, it does not run anything), so it
// catches the careless case, not a determined mistake. The database-side
// guarantees live in supabase/ci/verify-*.sql.
// ============================================================

const API_ROOT = path.join(process.cwd(), 'src', 'app', 'api')

const AUTH_MARKER = new RegExp(
  [
    'requireCapability', 'requireAnyCapability', 'requireRole\\(', 'requireApiKey', 'requirePlatformAdmin',
    'getCurrentAccount', 'requireAdmin', 'auth\\.getUser', 'getUser\\(', 'cronRoute',
    'checkCronSecret', 'Signature', 'verifyVisitorJwt', 'requireUser', 'requireSession',
    // Next.js Auth session check (auth() from @/auth — returns null when signed out)
    '\\bauth\\(',
    // Doc Sign's staff() wrapper (lib/sign/http.ts): requireCapability, then a rate limit
    'staff\\(',
    // KYC review's wrapper (lib/kyc/http.ts): requireCapability('menu.kyc'), a rate limit, the caller's workspace
    'kycStaff\\(',
    // Compliance requests' wrapper (lib/compliance/http.ts): requireCapability('menu.compliance'), a rate limit, the caller's workspace
    'complianceStaff\\(',
    // Compliance requests' raise wrapper (lib/compliance/http.ts): requireCapability('compliance.raise'), a rate limit, the caller's own session
    'complianceRaiser\\(',
    // Compliance requests' closure form link wrapper (lib/compliance/http.ts): requireAnyCapability(raise, review, approve), a rate limit, the caller's workspace
    'complianceLinkActor\\(',
    // Sembang agents (lib/sembang/agent-access.ts): requireCapability('menu.sembang') and membership of the channel
    'agentChannelAccess\\(',
  ].join('|'),
)
const ADMIN_CLIENT = /supabaseAdmin|createAdminClient|createAdminPgDb|SUPABASE_SERVICE_ROLE_KEY|admin-client|supabase\/admin/
const ACCOUNT_REFERENCE = new RegExp(
  [
    'accountId', 'account_id', 'requireApiKey', 'requirePlatformAdmin', 'getCurrentAccount',
    'requireCapability', 'requireAnyCapability', 'requireAdmin', 'requireRole\\(',
  ].join('|'),
)

/** Reachable without a session or key. Why each is safe. */
const PUBLIC_ROUTES: Record<string, string> = {
  'public/incident-intake/launch': "called by the coach portal's server; authenticated by a school key (ik_live_ / ik_test_) checked by SHA-256 hash in the route; the school comes from the key, never the body; rate-limited per key",
  'public/clearances': "read by the coach portal with the same school key (clearances.read scope); returns only that school's Return to Play dates for the student ids asked; rate-limited per key",
  'public/incident-report': "the coach's phone page posts here; authenticated by the signed one-time report token (HMAC, expires in 2 hours, one report per link); rate-limited",
  'public/incident-report/photo': 'photos added to a report just sent; the same signed report token, accepted for 30 minutes after sending; images and PDF only, 10 MB each, five at most',
  'public/incident-ack': 'the one-tap acknowledge link in a notice; authenticated by an HMAC-signed token for one message; it can only mark that one message acknowledged',
  'public/incident-email-in/[token]': "turns an email into an incident; authenticated by the school's long random address (the token, looked up in incident_channel_settings, only while email-in is switched on); only senders the school listed are accepted, the same message id files once, an unknown or switched-off address answers 404; rate-limited per caller address",
  'auth/[...nextauth]':'Auth.js session and OAuth handler; this IS the authentication endpoint — it creates and validates sessions',
  'auth/forgot-password': 'public password-reset request; sends a recovery email with a one-time link; rate-limited per caller; never reveals whether an address is registered',
  'auth/reset-password': 'password reset; guarded by the pw_reset recovery cookie (a signed JWT from /auth/confirm, one-time, short-lived); the cookie is the proof of identity',
  'auth/signup': 'account sign-up; open only when the platform has open_signup on (off by default — invitation-only); hashed password, rate-limited per caller',
  'account/channels/email/oauth/callback': 'OAuth redirect; signed one-time state ties it to the workspace and user that started it',
  'account/channels/gmail/oauth/callback': 'OAuth redirect; one-time state bound to the signed-in person who started it',
  'account/channels/instagram/oauth/callback': 'OAuth redirect; one-time state bound to the signed-in person who started it',
  'account/channels/messenger/oauth/callback': 'OAuth redirect; one-time state bound to the signed-in person who started it',
  'account/channels/tiktok/oauth/callback': 'OAuth redirect; one-time state row bound to the signed-in person who started it',
  'email/webhook': 'Microsoft Graph notification; per-mailbox client state compared before anything is read',
  'gmail/webhook': 'Pub/Sub push; per-mailbox token compared in constant time',
  'invitations/[token]/peek': 'invite preview by secret token; rate limited per caller address',
  'whatsapp/webhook': 'Meta delivery; HMAC signature bound to the workspace (lib/whatsapp/webhook-signature.ts)',
  'widget/media-url': 'web chat visitor; visitor JWT; signs only a file named by a message of the visitor\'s own conversation, inside the workspace folder',
  'widget/message': 'web chat visitor; bearer visitor JWT verified in lib/widget/visitor-auth.ts, same-account checks',
  'widget/receipt': 'web chat visitor; visitor JWT',
  'widget/upload-url': 'web chat visitor; visitor JWT',
  'sign/public/[token]': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404',
  'sign/public/[token]/code': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404; sends a code to the address the document went to, five an hour',
  'sign/public/[token]/code/verify': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404; every try counted in the database, five tries per code, signed session cookie on success',
  'sign/public/[token]/consent': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404',
  'sign/public/[token]/answers': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404',
  'sign/public/[token]/complete': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404',
  'sign/public/[token]/decline': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404',
  'sign/public/[token]/file': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404; shows only the document as sent, or the sealed copy once complete (and, with ?part=certificate or ?part=zip, its certificate or everything of the signer\'s own documents in one zip), and only after the code when one is required; a delegate is given none of it',
  'sign/public/[token]/upload': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404; a signer\'s own file for a field of their own part only: the kind is decided from the bytes, the field\'s limits and 50 MB per document apply, the code is required when the document asks for one, and the storage path never leaves the server',
  'sign/public/[token]/review': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404; read only: the answers as they will be printed, after the code when one is required, and only once the signer\'s own parts are complete',
  'sign/public/[token]/forward': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address and per signer position (six an hour, shared), a workspace with Secure Sign off answers 404; hands the signer\'s own turn, or one part of their own form, to a name and an email only when the sender switched forwarding on for the document: at most two per position, never to the forwarder\'s own address or to someone already on the document for the role, a delegate cannot pass a part on, the new person gets a link of their own (the old one dies at once) and agrees for themselves, every forward is an audit event with a masked address and never a link, and the code is required when the document asks for one',
  'sign/public/[token]/envelope/finish': 'the link a signer is sent: a random token whose SHA-256 is looked up (publicLink in lib/sign/http.ts), a rate limit per caller address, a workspace with Secure Sign off answers 404; only for an envelope link, and only the documents of the person whose link it is (their own rows, found through the link, never another document or person), completed in order through the same rules as a document alone, the code required when the documents ask for one',
  'sign/register/[slug]': 'a public registration page (/r/<slug>): the slug is a random, unguessable identifier and an unknown, switched-off or Secure Sign-off form all answer the same 404; limits per address and per form (shared, address kept as a keyed hash), a hidden field, a signed form token that must be genuine, unexpired and at least three seconds old, optional Turnstile, strict validation, a daily cap per form, and one open document per email per form per day; it creates or fills a contact (by email only, never overwriting) and sends the document only to the email typed, never returning a link, and every outcome is a sign_registrations row',
  'compliance/public/[slug]/code': 'a public parent form (/c/<slug>, Compliance requests): the slug is a random, unguessable identifier and an unknown, switched-off or Compliance-off form all answer the same 404; sends a six-digit code to the address typed and to nobody else (through the workspace\'s own sender), valid 15 minutes; limits per caller address, per form and per address (three codes an hour per address, shared across servers, address and caller kept only as keyed hashes), a hidden field, the optional Turnstile check, nothing is stored but hashes, and the answer never says whether the address is known to the workspace',
  'compliance/public/[slug]/verify': 'a public parent form (/c/<slug>, Compliance requests): unknown, switched-off and Compliance-off forms all answer the same 404; five tries per code, every try counted in the database before it is judged, a code is used once, a code for another address or form means nothing (it is a keyed hash of the form, the address and the digits); a right code gives an HttpOnly, SameSite=Lax session cookie for that form for an hour that carries a hash of the address, never the address; the answer for a missing, foreign or used code is the same',
  'compliance/form-link/submit': 'the personal closure form at /c/link/<token> (Compliance requests, migration 185): the link is a 256-bit random token made for ONE case, found by its id and compared in constant time against a keyed hash (the token itself is never stored), single-use (the claim and the update of the case are one database step, so a double submit applies once), expiring in 14 days and withdrawable; an unknown, used, withdrawn, replaced or expired link and a workspace with Compliance off all answer the same 404; needs the page\'s signed form token (genuine, for this link, 3 seconds to 2 hours old), the hidden field empty, strict validation (the same as the public closure form: acknowledgements and declaration required, an authorization letter required when the bank holder name differs), the email typed (validated, not proved), a limit per caller address and per link (shared, the address kept as a keyed hash), files checked by their first bytes and size (PDF, JPEG, PNG, 10 MB) before they go to the private bucket; UPDATES the existing case (never makes one, never creates a contact), the identity check stays not done, and never answers with a stored value, a link or which reason made a link not work',
  'compliance/public/[slug]/submit': 'a public parent form (/c/<slug>, Compliance requests): unknown, switched-off and Compliance-off forms all answer the same 404; needs the page\'s signed form token (genuine, for this form, 8 seconds to 2 hours old) AND the session of the verified address AND the same address typed again, the hidden field empty, strict validation (a closure is refused without its acknowledgements and declaration, an authorization letter is required when the bank holder name differs), files checked by their first bytes and size (PDF, JPEG, PNG, 10 MB) before they are stored in the private bucket, limits per address, form and address (shared); makes the case through createComplianceRequest (source form, bank answers encrypted), links a contact only on one exact match inside the workspace, never creates a contact, one open request per type per address (a repeat gets the same confirmation and creates nothing), and never answers with a stored value or whether a request exists',
  'share/public/[token]': 'a trackable share link: a random token whose SHA-256 is looked up; rate limited per caller address; a workspace with Secure Share off or an unknown/revoked share answers 404; records a view event on the first load of each session',
  'share/public/[token]/burn': 'a trackable share link: rate limited per caller address; records a burn (download) event; a revoked or unknown share answers 404',
  'share/public/[token]/file': 'a trackable share link: rate limited per caller address; streams the share\'s PDF from private storage; a revoked or unknown share answers 404',
  'share/public/[token]/gate': 'a trackable share link: rate limited per caller address; handles the OTP or email gate for gated shares; a revoked or unknown share answers 404',
  'share/public/[token]/ping': 'a trackable share link: rate limited per caller address; records a page-view heartbeat event; a revoked or unknown share answers 404',
  'rooms/public/[token]': 'a data room link: a random token whose SHA-256 is looked up; rate limited per caller address; a workspace with Secure Share off or an unknown, inactive or expired room answers 404; what the room holds is given only once its gate is cleared',
  'rooms/public/[token]/gate': 'a data room link: the same token check as the room itself; rate limited per caller address; handles the email or one-time code gate and sets a signed session for that room only',
  'rooms/public/[token]/view': 'a data room link: the same token check as the room itself; rate limited per caller address; records a view of an active room and always answers the same',
  'public/incident-intake/submit': "called by a school's own system; the same school key as public/incident-intake/launch (directSubmit in lib/incidents/intake/service.ts); the school comes from the key, never the body",
  'public/incident-approval': 'the approve or decline link in a notice; authenticated by a signed token for one approval row; rate limited per caller address',
  'public/incident-share': 'a shared incident summary; authenticated by a signed token that names the incident and expires; public-safe fields only; rate limited per caller address',
  'public/incident-share/[token]': 'a shared incident summary; authenticated by a signed token that names the incident and expires; public-safe fields only; rate limited per caller address',
  'account/channels/telegram/webhook': "Telegram delivery; the secret token header is compared with each connected bot's own secret, and the workspace comes from the match",
  'sembang/webhook/[token]': 'incoming message webhook of one Sembang channel; the token names the channel it may post to, and a switched-off webhook is refused',
  'widget/messages': 'web chat visitor; visitor JWT (authenticateVisitorRequest in lib/widget/visitor-auth.ts); only a conversation the visitor owns',
  'widget/upload': 'web chat visitor; visitor JWT; only into a conversation the visitor owns, with the file size and type limited',
  'csat': 'the satisfaction survey answered by a customer after a chat closes; the conversation must belong to the workspace named and the survey must be on; one answer per conversation; rate limited per caller address',
  'sembang/agent/mcp': 'an outside AI agent of one private Sembang channel: a 256-bit key checked by SHA-256 hash (sembang_agent_session, which also refuses removed, expired, archived, public, owner-gone and suspended), the channel comes from the key, never the request; no cookies; failed keys limited per caller address, calls and posts per agent',
  'signup-open': 'tells the sign-in page whether open sign-up is on; a yes or no and nothing else',
  'version': 'the build id of the running app; no data',
}

/** Use the service-role client with no account in scope: jobs over every workspace, provider webhooks, and public links whose token names one row. */
const SYSTEM_ROUTES: Record<string, { why: string; mustContain: string }> = {
  'incidents/escalation-cron': { why: 'system-wide job', mustContain: 'cronRoute' },
  'messages/sweep-cron': { why: 'system-wide job', mustContain: 'cronRoute' },
  'usage/snapshot-cron': { why: 'system-wide job', mustContain: 'cronRoute' },
  'platform/deletion-cron': { why: 'system-wide job', mustContain: 'cronRoute' },
  'platform/backup-cron': { why: 'system-wide job (emails the platform operators about a failed or missing backup of the whole server)', mustContain: 'cronRoute' },
  'sla/tickets-cron': { why: 'system-wide job', mustContain: 'cronRoute' },
  'compliance/clock-cron': { why: 'system-wide job (clock alerts of Compliance requests across workspaces; the database function reads only workspaces with the flag on)', mustContain: 'cronRoute' },
  'sign/jobs-cron': { why: 'system-wide job (seal, expire, remind, across workspaces)', mustContain: 'cronRoute' },
  'tiktok/webhook': { why: 'provider webhook, matched to a workspace by the connected account id', mustContain: 'verifyTikTokSignature' },
  'invitations/[token]/peek': { why: 'public link: the hashed token names one invitation', mustContain: 'hashInviteToken(token)' },
  'rooms/public/[token]/view': { why: 'public link: the hashed token names one room', mustContain: 'hashToken(token)' },
  'share/public/[token]/burn': { why: 'public link: the hashed token names one share', mustContain: 'hashToken(token)' },
  'share/public/[token]/ping': { why: 'public link: the hashed token names one share', mustContain: 'hashToken(token)' },
  'signup-open': { why: 'reads one platform-wide switch', mustContain: 'signup_is_open' },
}

function routeFiles(dir: string = API_ROOT): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...routeFiles(full))
    else if (entry.name === 'route.ts') {
      out.push({
        id: path.relative(API_ROOT, path.dirname(full)).split(path.sep).join('/'),
        text: fs.readFileSync(full, 'utf8'),
      })
    }
  }
  return out
}

const routes = routeFiles()

describe('API route surface', () => {
  it('finds the routes (guards against the scan silently matching nothing)', () => {
    expect(routes.length).toBeGreaterThan(150)
  })

  it('every route authenticates the caller, or is a reviewed public route', () => {
    const unreviewed = routes.filter((r) => !AUTH_MARKER.test(r.text) && !(r.id in PUBLIC_ROUTES)).map((r) => r.id)
    expect(unreviewed, `Routes with no recognised authentication. If one is meant to be public, add it to PUBLIC_ROUTES with the reason; otherwise authenticate it:`).toEqual([])
  })

  it('every reviewed public route still exists and still has no other auth (so the list stays honest)', () => {
    const byId = new Map(routes.map((r) => [r.id, r]))
    const stale = Object.keys(PUBLIC_ROUTES).filter((id) => !byId.has(id) || AUTH_MARKER.test(byId.get(id)!.text))
    expect(stale, 'Remove these from PUBLIC_ROUTES: they are gone, or now authenticate and no longer need the exception').toEqual([])
  })

  it('a route using the service-role client scopes to an account, or is a reviewed system route', () => {
    const unscoped = routes
      .filter((r) => ADMIN_CLIENT.test(r.text) && !ACCOUNT_REFERENCE.test(r.text) && !(r.id in SYSTEM_ROUTES))
      .map((r) => r.id)
    expect(unscoped, 'Service-role routes that never mention an account. Scope them, or add to SYSTEM_ROUTES with the reason:').toEqual([])
  })

  it('system routes still exist, still need no account, and keep their own guard', () => {
    const byId = new Map(routes.map((r) => [r.id, r]))
    for (const [id, { mustContain }] of Object.entries(SYSTEM_ROUTES)) {
      const route = byId.get(id)
      expect(route, `${id} no longer exists: remove it from SYSTEM_ROUTES`).toBeTruthy()
      expect(route!.text, `${id} lost its guard (${mustContain})`).toContain(mustContain)
      expect(ACCOUNT_REFERENCE.test(route!.text), `${id} now refers to an account: remove it from SYSTEM_ROUTES`).toBe(false)
    }
  })
})
