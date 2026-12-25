/**
 * Next.js middleware: redirect MFA-pending sessions to the MFA page.
 * Uses Auth.js v5's auth() as the middleware callback — it reads the JWT
 * from the session cookie without a DB hit.
 */

import { auth } from "@/auth";
import { NextResponse } from "next/server";

export default auth((req) => {
  const session = req.auth;
  const { pathname } = req.nextUrl;

  // Allow through: public auth pages, API routes, static assets
  const isAuthPath = /^\/(login|signup|forgot-password|reset-password|join|mfa|auth\/)/.test(pathname);
  if (isAuthPath) return NextResponse.next();

  // No session — Next.js App Router layouts handle individual page auth;
  // we only intercept the MFA pending case here.
  if (!session?.user) return NextResponse.next();

  // MFA pending — redirect to the MFA verification page.
  if (session.user.mfaPending) {
    // Already on the MFA page — allow through.
    if (pathname.startsWith("/mfa")) return NextResponse.next();

    const url = req.nextUrl.clone();
    url.pathname = "/mfa";
    // Preserve the intended destination so the MFA page can redirect there after success.
    url.searchParams.set("next", pathname + (req.nextUrl.search ?? ""));
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
});

export const config = {
  // Run on all routes except static files and the NextAuth API handler.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|api/auth|robots.txt|images).*)",
  ],
};
