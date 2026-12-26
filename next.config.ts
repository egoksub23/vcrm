import { execSync } from "node:child_process";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Baked into the client bundle at build time so the VersionWatcher component
// can detect when the server has a newer build and prompt the user to refresh.
const BUILD_ID = (() => {
  try { return execSync("git rev-parse --short HEAD").toString().trim(); }
  catch { return Date.now().toString(36); }
})();

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

/**
 * The Content-Security-Policy, with the extra addresses a route may reach. Only Doc Sign's public registration
 * pages (/r/<slug> and /c/<slug>) pass any: it may load Cloudflare Turnstile (its script, its frame and its check) when the
 * operator has set the Turnstile keys; every other route gets the plain policy.
 */
function buildCsp(extra: { script?: string; frame?: string; connect?: string } = {}): string {
  const list = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(" ");
  return [
    "default-src 'self'",
    // Next.js needs 'unsafe-inline' for its inline hydration script
    // and 'unsafe-eval' in dev + some production optimisations.
    // Nonce-based CSP is a later project.
    list("script-src 'self' 'unsafe-inline' 'unsafe-eval'", extra.script),
    // Tailwind + inline style attributes on lots of components.
    "style-src 'self' 'unsafe-inline'",
    // Contact avatars (arbitrary https URLs paste-able from the UI),
    // OG images, data URLs for tiny inline assets.
    "img-src 'self' data: blob: https:",
    // Outbound media previews (blob: from MediaRecorder + file picker)
    // and self-hosted audio/video the inbox renders.
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    // All Meta API calls happen server-side, so graph.facebook.com
    // does not belong here.
    list("connect-src 'self'", extra.connect),
    // The PDF viewer of Doc Sign (pdfjs) runs its parser in a worker from this site.
    "worker-src 'self' blob:",
    // Frames fall back to default-src ('self') unless a route names its own.
    ...(extra.frame ? [list("frame-src", extra.frame)] : []),
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/**
 * The origin of the Vircle Back Office page, for the Inbox's optional embedded view (BACK_OFFICE_EMBED): the one address the policy lets the
 * Inbox frame. Headers are computed when `next build` runs and stored with the build, so this follows BACK_OFFICE_USER_URL AS IT WAS AT BUILD TIME
 * (the variable itself is read at runtime everywhere else). Unset or not an https URL: no frame-src is added and the policy is exactly as before.
 * The policy is Report-Only today, so a missing origin is reported in the console, not blocked.
 */
function backOfficeFrameOrigin(): string | undefined {
  try {
    const url = new URL((process.env.BACK_OFFICE_USER_URL ?? "").trim());
    // 'self' stays: naming frame-src replaces the fallback to default-src ('self').
    return url.protocol === "https:" && !url.username && !url.password ? `'self' ${url.origin}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Baseline security headers applied to every response.
 *
 * CSP ships as `Content-Security-Policy-Report-Only` so the browser
 * surfaces violations in the console without blocking anything — once
 * we have confidence nothing legit trips it (two deploys, a pass on
 * every route), flip the key to `Content-Security-Policy` to enforce.
 *
 * The rest of the headers are straight blocks, safe to enforce today:
 *   - HSTS: only meaningful on HTTPS (no-op on http://localhost).
 *   - X-Content-Type-Options / X-Frame-Options / Referrer-Policy:
 *     baseline OWASP hardening, no behavioural cost.
 *   - Permissions-Policy: we don't use camera / microphone / etc, so
 *     deny them. A supply-chain compromise or a forgotten plugin
 *     can't silently opt back in.
 */
const SECURITY_HEADERS = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    // Microphone is allowed for same-origin (`self`) so the inbox
    // composer can record voice notes via MediaRecorder. Everything
    // else stays denied — a compromised dependency can't silently grab
    // the camera / geolocation / etc.
    key: "Permissions-Policy",
    value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()",
  },
  {
    key: "Content-Security-Policy-Report-Only",
    value: buildCsp({ frame: backOfficeFrameOrigin() }),
  },
] as const;

const nextConfig: NextConfig = {
  env: {
    NEXT_PUBLIC_BUILD_ID: BUILD_ID,
  },

  // Emit a self-contained server bundle (.next/standalone) so the
  // Docker image can run without node_modules or the Next CLI.
  // Harmless outside Docker: `next start` keeps working as before.
  output: "standalone",

  // The middleware.ts session refresh runs on every request. Next.js clones the body so
  // both middleware and the route handler can read it; that clone is capped at 10 MB by
  // default. Share uploads can be up to 25 MB, so we raise the cap to 30 MB.
  experimental: {
    proxyClientMaxBodySize: "30mb",
  },
  // The Docker image build skips Next's own type check (SKIP_TYPECHECK=1 in the Dockerfile): it needs more memory than a small server has
  // (the build was killed at ~2 GB), and `npx tsc --noEmit` already runs in CI and before every release.
  typescript: { ignoreBuildErrors: process.env.SKIP_TYPECHECK === "1" },

  // Knowledge-base file import reads .docx (mammoth) and PDF (unpdf) on the
  // server. Both are plain Node packages that are loaded lazily; keeping them
  // out of the bundle avoids bundler trouble with their internal requires.
  serverExternalPackages: ["mammoth", "unpdf", "minio", "otplib", "bcryptjs"],

  // The in-CRM User Guide (/help) reads Markdown from content/help at request
  // time, and checks public/help/img for screenshots. Neither is imported, so
  // the standalone tracer cannot see them: list them so they are copied into
  // .next/standalone. (The Dockerfile also copies content/ explicitly.)
  outputFileTracingIncludes: {
    "/help": ["./content/help/**/*", "./public/help/**/*"],
    "/help/[...slug]": ["./content/help/**/*", "./public/help/**/*"],
    "/help/search-index.json": ["./content/help/**/*"],
    // Doc Sign's PDF engine reads its fonts from disk (src/lib/sign/pdf/assets) when it stamps and seals.
    "/api/sign/**/*": ["./src/lib/sign/pdf/assets/**/*", "./src/lib/sign/addons/**/*"],
    "/api/v1/sign/**/*": ["./src/lib/sign/pdf/assets/**/*"],
    // The filed incident report (PDF) reuses the same fonts.
    "/api/incidents/**/*": ["./src/lib/sign/pdf/assets/**/*"],
  },

  /**
   * Cross-origin dev access (Next.js 16).
   *
   * Next 16 blocks requests to dev-only resources (`/_next/*` internals,
   * the HMR websocket, the dev overlay) unless the browser's Origin is
   * the host the dev server booted on — `localhost` by default. Tunnels
   * like ngrok serve the app from a public HTTPS host, so without
   * allow-listing that host those dev requests come back 403: HMR stops
   * working and the dev session degrades over the tunnel (issue #365).
   *
   * Wildcards match subdomains only (Next's CSRF matcher), so the
   * randomised tunnel subdomain is covered. Add any other host via
   * `ALLOWED_DEV_ORIGINS` (comma-separated). This key is dev-only and
   * has no effect on a production build.
   */
  allowedDevOrigins: [
    "*.ngrok-free.app",
    "*.ngrok.app",
    "*.ngrok.io",
    "*.trycloudflare.com",
    "*.loca.lt",
    ...(process.env.ALLOWED_DEV_ORIGINS
      ? process.env.ALLOWED_DEV_ORIGINS.split(",")
          .map((origin) => origin.trim())
          .filter(Boolean)
      : []),
  ],

  /**
   * Cache-Control policy.
   *
   * Why this exists:
   *   Hostinger's CDN was applying `s-maxage=31536000` (1 year) to
   *   prerendered HTML pages by default. When a new deploy shipped
   *   fresh Turbopack chunk hashes, the edge kept serving year-old
   *   HTML referencing chunk filenames that no longer existed on
   *   disk — result: HTML 200, every /_next/static/*.js and .css
   *   came back 404, the page rendered unstyled. Private/incognito
   *   did nothing because the cache is server-side.
   *
   * Strategy:
   *   - /_next/static/* — leave to Next. Turbopack dev chunks can go
   *     stale if we force immutable caching here; Next already emits
   *     the correct production headers for hashed assets.
   *   - /api/*          — no-store. API responses are per-user and
   *     must never be shared across requests at the edge.
   *   - Everything else — public, brief s-maxage + generous
   *     stale-while-revalidate. The edge serves instantly from cache
   *     for the first 5 min, then returns cached content while
   *     refreshing in the background for up to 24 h. A deploy's
   *     chunk-hash drift self-heals within ~5 min with no user-
   *     visible latency.
   *
   *   Note: dynamic dashboard routes (/inbox, /contacts, /pipelines,
   *   /broadcasts, etc.) are server-rendered per request — Next.js
   *   and Auth.js already prevent them from being served from a
   *   shared cache. The s-maxage here is a ceiling; the proxy still
   *   sets `private` / `no-store` for per-user responses.
   *
   * Security headers are appended via a separate catch-all rule
   * below — Next.js merges headers from every matching rule, so
   * they apply to every response regardless of which cache rule
   * matched.
   */
  async headers() {
    return [
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "no-store" }],
      },
      {
        source: "/:path((?!_next/static|_next/image|api).*)",
        headers: [
          {
            key: "Cache-Control",
            value:
              "public, max-age=0, s-maxage=300, stale-while-revalidate=86400",
          },
        ],
      },
      {
        // Security headers on every response, including /_next/static
        // assets (nosniff matters there) and /api/* (HSTS + referrer-
        // policy don't hurt).
        // Not /report/*: the coach's report page is opened inside the coach portal's frame or a phone web view, so it gets its own set below
        // (no X-Frame-Options, which cannot name an allowed site; the proxy sets frame-ancestors from the link instead).
        source: "/:path((?!report/).*)",
        headers: [...SECURITY_HEADERS],
      },
      {
        source: "/report/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          // The camera is for the page itself (a coach photographing damage); a framing page must also allow it with allow="camera".
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
      {
        // Doc Sign registration pages (/r/<slug>). Listed last on purpose: for the same header key the last matching
        // rule wins. Each visit is drawn with its own signed form token, so the page must never be shared from a
        // cache; and it may load Cloudflare Turnstile (an optional check the operator switches on with two keys).
        source: "/r/:slug*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          {
            key: "Content-Security-Policy-Report-Only",
            value: buildCsp({ script: TURNSTILE_ORIGIN, frame: TURNSTILE_ORIGIN, connect: TURNSTILE_ORIGIN }),
          },
        ],
      },
      {
        // Compliance requests, the parent forms (/c/<slug>): the same treatment as the registration pages. Each visit is drawn with its own signed form
        // token and session, so the page must never be shared from a cache; and it may load Cloudflare Turnstile (optional, switched on per form).
        source: "/c/:slug*",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          {
            key: "Content-Security-Policy-Report-Only",
            value: buildCsp({ script: TURNSTILE_ORIGIN, frame: TURNSTILE_ORIGIN, connect: TURNSTILE_ORIGIN }),
          },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
