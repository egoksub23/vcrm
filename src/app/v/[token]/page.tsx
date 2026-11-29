// ============================================================
// /v/[token]: the page a person reaches from a Secure Share link.
// No login required. Server component: looks up the share and builds
// the view; the PDF viewer is the client component ShareViewer.
// ============================================================

import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { HtmlViewer } from "@/components/share/viewer/html-viewer";
import { ShareGate } from "@/components/share/viewer/share-gate";
import { ShareViewer } from "@/components/share/viewer/share-viewer";
import { UrlViewer } from "@/components/share/viewer/url-viewer";
import { loadShare } from "./load";

interface PageProps {
  params: Promise<{ token: string }>;
}

const productName = () => process.env.NEXT_PUBLIC_APP_NAME?.trim() || "Halo";

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { token } = await params;
  const loaded = await loadShare(token);
  return loaded.kind === "ok" ? { title: loaded.share.title } : {};
}

export default async function ShareViewPage({ params }: PageProps) {
  const { token } = await params;
  const loaded = await loadShare(token);

  if (loaded.kind === "invalid") notFound();
  if (loaded.kind === "busy") {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground text-sm">
        Too many requests. Please try again in a moment.
      </div>
    );
  }

  const product = productName();
  const { share } = loaded;

  if (!share.gateCleared && share.gateType !== "none") {
    return (
      <ShareGate
        token={token}
        title={share.title}
        gateType={share.gateType as "email" | "otp"}
        product={product}
        branding={share.branding}
      />
    );
  }

  if (share.kind === "url" && share.redirectUrl) {
    return (
      <UrlViewer
        token={token}
        title={share.title}
        redirectUrl={share.redirectUrl}
        product={product}
        branding={share.branding}
      />
    );
  }

  if (share.contentType === "text/html") {
    return (
      <HtmlViewer
        token={token}
        share={share}
        product={product}
        branding={share.branding}
      />
    );
  }

  const isOfficeFile =
    share.contentType === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
    share.contentType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  if (isOfficeFile) {
    const ext = share.contentType.includes("presentationml") ? "PPTX" : "XLSX";
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-6 p-8 text-center">
        <div className="flex flex-col items-center gap-3">
          <div className="rounded-2xl bg-muted p-5">
            <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-muted-foreground">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
            </svg>
          </div>
          <h1 className="text-xl font-semibold">{share.title}</h1>
          <p className="text-sm text-muted-foreground max-w-xs">
            {ext} files cannot be previewed in the browser. Download the file to open it in Microsoft Office or a compatible app.
          </p>
        </div>
        {share.downloadEnabled && (
          <a
            href={`/api/share/public/${token}/file?download=1`}
            className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            Download {ext}
          </a>
        )}
        <p className="text-xs text-muted-foreground">{product}</p>
      </div>
    );
  }

  return (
    <ShareViewer
      token={token}
      initialShare={share}
      product={product}
      branding={share.branding}
    />
  );
}
