"use client";

import { useRef, useState, KeyboardEvent } from "react";
import { CalendarDays, Check, Copy, ExternalLink, FileText, Lock, Mail, ShieldOff, Stamp, Upload, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface CreateShareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId?: string | null;
  onCreated?: (shareId: string, shareUrl: string) => void;
}

const MAX_FILE_BYTES = 25 * 1024 * 1024;

type GateType = "none" | "email" | "otp";
type ShareMode = "file" | "url";

const GATE_OPTIONS: { value: GateType; label: string; description: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { value: "none", label: "No gate", description: "Anyone with the link can view", Icon: ShieldOff },
  { value: "email", label: "Email capture", description: "Viewer must enter their email", Icon: Mail },
  { value: "otp", label: "Email OTP", description: "Viewer gets a one-time code", Icon: Lock },
];

const ACCEPT = ".pdf,.docx,.pptx,.xlsx,.html,.htm";

export function CreateShareDialog({ open, onOpenChange, contactId, onCreated }: CreateShareDialogProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<ShareMode>("file");
  const [file, setFile] = useState<File | null>(null);
  const [redirectUrl, setRedirectUrl] = useState("");
  const [title, setTitle] = useState("");
  const [gateType, setGateType] = useState<GateType>("none");
  const [allowedEmails, setAllowedEmails] = useState<string[]>([]);
  const [emailInput, setEmailInput] = useState("");
  const [watermarkEnabled, setWatermarkEnabled] = useState(false);
  const [downloadEnabled, setDownloadEnabled] = useState(true);
  const [expiresAt, setExpiresAt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0); // 0-100
  const [uploadPhase, setUploadPhase] = useState<"uploading" | "processing">("uploading");
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const isPdf = file?.name.toLowerCase().endsWith(".pdf") ?? false;
  const isDocx = file?.name.toLowerCase().endsWith(".docx") ?? false;

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0] ?? null;
    if (!picked) return;
    const name = picked.name.toLowerCase();
    if (!name.endsWith(".pdf") && !name.endsWith(".docx") && !name.endsWith(".pptx") && !name.endsWith(".xlsx") && !name.endsWith(".html") && !name.endsWith(".htm")) {
      toast.error("Supported files: PDF, DOCX, PPTX, XLSX, HTML.");
      return;
    }
    if (picked.size > MAX_FILE_BYTES) {
      toast.error("File is too large. Maximum size is 25 MB.");
      return;
    }
    setFile(picked);
    if (!title) setTitle(picked.name.replace(/\.(pdf|docx|pptx|xlsx|html?)$/i, ""));
    if (!name.endsWith(".pdf")) setWatermarkEnabled(false);
  }

  async function handleCreate() {
    if (mode === "url") {
      if (!redirectUrl.trim()) { toast.error("Enter a URL to share."); return; }
      try { new URL(redirectUrl.trim()); } catch { toast.error("Enter a valid URL (including https://)."); return; }
      if (!title.trim()) { toast.error("Enter a title for the share."); return; }

      setSubmitting(true);
      setUploadProgress(0);
      setUploadPhase("uploading");
      // JSON body is tiny — animate quickly to 100 while waiting
      const ticker = setInterval(() => setUploadProgress((p) => Math.min(p + 20, 90)), 80);
      try {
        const res = await fetch("/api/share", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ redirectUrl: redirectUrl.trim(), title: title.trim(), gateType, contactId, allowedEmails, downloadEnabled, expiresAt: expiresAt || undefined }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { toast.error(data?.error ?? "Could not create the share link."); return; }
        setUploadProgress(100);
        setShareUrl(data.shareUrl);
        onCreated?.(data.id, data.shareUrl);
      } catch {
        toast.error("Something went wrong. Please try again.");
      } finally {
        clearInterval(ticker);
        setSubmitting(false);
      }
      return;
    }

    if (!file) { toast.error("Choose a file to share."); return; }
    if (!title.trim()) { toast.error("Enter a title for the share."); return; }

    setSubmitting(true);
    setUploadProgress(0);
    setUploadPhase("uploading");

    await new Promise<void>((resolve) => {
      const form = new FormData();
      form.append("file", file);
      form.append("title", title.trim());
      form.append("gateType", gateType);
      form.append("downloadEnabled", String(downloadEnabled));
      if (expiresAt) form.append("expiresAt", expiresAt);
      if (contactId) form.append("contactId", contactId);
      if (watermarkEnabled) form.append("watermarkEnabled", "true");
      if (allowedEmails.length) form.append("allowedEmails", allowedEmails.join(","));

      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/share");

      xhr.upload.addEventListener("progress", (e) => {
        if (!e.lengthComputable) return;
        // upload = 0–80%; server processing gets the last 20%
        setUploadProgress(Math.round((e.loaded / e.total) * 80));
      });

      xhr.upload.addEventListener("loadend", () => {
        setUploadPhase("processing");
        setUploadProgress(80);
      });

      xhr.addEventListener("load", () => {
        setUploadProgress(100);
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 400) {
            toast.error(data?.error ?? "Could not create the share link.");
          } else {
            setShareUrl(data.shareUrl);
            onCreated?.(data.id, data.shareUrl);
          }
        } catch {
          toast.error("Could not read the server response.");
        }
        setSubmitting(false);
        resolve();
      });

      xhr.addEventListener("error", () => {
        toast.error("Something went wrong. Please try again.");
        setSubmitting(false);
        resolve();
      });

      xhr.send(form);
    });
  }

  async function copyUrl() {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      const el = document.createElement("textarea");
      el.value = shareUrl;
      document.body.appendChild(el);
      el.select();
      document.execCommand("copy");
      document.body.removeChild(el);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleClose(next: boolean) {
    if (!next) {
      setMode("file");
      setFile(null);
      setRedirectUrl("");
      setTitle("");
      setGateType("none");
      setAllowedEmails([]);
      setEmailInput("");
      setWatermarkEnabled(false);
      setDownloadEnabled(true);
      setExpiresAt("");
      setUploadProgress(0);
      setUploadPhase("uploading");
      setShareUrl(null);
      setCopied(false);
    }
    onOpenChange(next);
  }

  const VALID_EMAIL = /^[^@\s]{1,64}@[^@\s]{1,255}$/;

  function addEmail() {
    const e = emailInput.trim().toLowerCase();
    if (!VALID_EMAIL.test(e)) return;
    if (!allowedEmails.includes(e)) setAllowedEmails((prev) => [...prev, e]);
    setEmailInput("");
  }

  function handleEmailKeyDown(ev: KeyboardEvent<HTMLInputElement>) {
    if (ev.key === "Enter" || ev.key === ",") { ev.preventDefault(); addEmail(); }
  }

  function removeEmail(e: string) {
    setAllowedEmails((prev) => prev.filter((x) => x !== e));
  }

  const canSubmit = mode === "url"
    ? !!redirectUrl.trim() && !!title.trim()
    : !!file && !!title.trim();

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="bg-popover border-border text-popover-foreground sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-popover-foreground">Share a document</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Upload a file or share a URL with tracking.
          </DialogDescription>
        </DialogHeader>

        {shareUrl ? (
          <div className="space-y-3 py-2">
            <p className="text-sm text-muted-foreground">
              Your share link is ready.
            </p>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                value={shareUrl}
                className="bg-muted border-border text-foreground text-xs h-8 font-mono"
              />
              <Button size="sm" variant="outline" onClick={copyUrl} className="shrink-0">
                {copied ? <Check className="size-4 text-primary" /> : <Copy className="size-4" />}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4 py-2">
            {/* Mode toggle */}
            <div className="flex rounded-lg border border-border overflow-hidden">
              {(["file", "url"] as ShareMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`flex-1 py-1.5 text-xs font-medium transition-colors ${
                    mode === m ? "bg-primary text-primary-foreground" : "bg-muted/50 text-muted-foreground hover:bg-muted"
                  }`}
                >
                  {m === "file" ? "Upload file" : "Share a URL"}
                </button>
              ))}
            </div>

            {mode === "file" ? (
              <>
                {/* File picker */}
                <div className="space-y-1.5">
                  <Label className="text-muted-foreground text-xs">File (PDF, DOCX, PPTX, XLSX, HTML)</Label>
                  <div
                    className="flex items-center gap-3 rounded-lg border border-dashed border-border bg-muted/50 px-4 py-3 cursor-pointer hover:bg-muted transition-colors"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {file ? (
                      <>
                        <FileText className="size-5 text-primary shrink-0" />
                        <span className="text-sm text-foreground truncate flex-1">{file.name}</span>
                        <span className="text-xs text-muted-foreground shrink-0">
                          {(file.size / (1024 * 1024)).toFixed(1)} MB
                        </span>
                      </>
                    ) : (
                      <>
                        <Upload className="size-5 text-muted-foreground shrink-0" />
                        <span className="text-sm text-muted-foreground">Click to choose a file (max 25 MB)</span>
                      </>
                    )}
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={ACCEPT}
                    className="hidden"
                    onChange={handleFileChange}
                  />
                  {isDocx && (
                    <p className="text-[11px] text-muted-foreground">DOCX will be converted to HTML for viewing.</p>
                  )}
                </div>

                {/* Watermark toggle — PDF only */}
                {isPdf && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={watermarkEnabled}
                      onClick={() => setWatermarkEnabled((v) => !v)}
                      className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                        watermarkEnabled ? "bg-primary" : "bg-muted"
                      }`}
                    >
                      <span className={`pointer-events-none block size-4 rounded-full bg-white shadow transition-transform ${watermarkEnabled ? "translate-x-4" : "translate-x-0"}`} />
                    </button>
                    <label className="flex items-center gap-1 text-xs text-muted-foreground cursor-pointer select-none" onClick={() => setWatermarkEnabled((v) => !v)}>
                      <Stamp className="size-3.5" />
                      Watermark PDF
                    </label>
                  </div>
                )}
              </>
            ) : (
              /* URL mode */
              <div className="space-y-1.5">
                <Label className="text-muted-foreground text-xs">URL to share</Label>
                <div className="relative">
                  <ExternalLink className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={redirectUrl}
                    onChange={(e) => setRedirectUrl(e.target.value)}
                    placeholder="https://example.com/document"
                    className="bg-muted border-border text-foreground h-8 text-sm pl-7 placeholder:text-muted-foreground"
                  />
                </div>
              </div>
            )}

            {/* Title */}
            <div className="space-y-1.5">
              <Label className="text-muted-foreground text-xs">Title</Label>
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Document title"
                className="bg-muted border-border text-foreground h-8 text-sm placeholder:text-muted-foreground"
              />
            </div>

            {/* Gate type */}
            <div className="space-y-1.5">
              <Label className="text-muted-foreground text-xs">Access</Label>
              <div className="grid grid-cols-3 gap-1.5">
                {GATE_OPTIONS.map(({ value, label, description, Icon }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setGateType(value)}
                    className={`flex flex-col items-center gap-1 rounded-lg border px-2 py-2.5 text-center transition-colors ${
                      gateType === value
                        ? "border-primary bg-primary/5 text-foreground"
                        : "border-border bg-muted/50 text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    <Icon className={`size-4 ${gateType === value ? "text-primary" : ""}`} />
                    <span className="text-[11px] font-medium leading-tight">{label}</span>
                    <span className="text-[10px] leading-tight opacity-70">{description}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Download + Expiry */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-muted-foreground text-xs flex items-center gap-1">
                  Expiry date <span className="opacity-60">(optional)</span>
                </Label>
                <div className="relative">
                  <CalendarDays className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    type="date"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                    min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
                    className="bg-muted border-border text-foreground h-8 text-xs pl-7 placeholder:text-muted-foreground"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-muted-foreground text-xs">Download</Label>
                <div className="flex items-center gap-2 h-8">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={downloadEnabled}
                    onClick={() => setDownloadEnabled((v) => !v)}
                    className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                      downloadEnabled ? "bg-primary" : "bg-muted"
                    }`}
                  >
                    <span className={`pointer-events-none block size-4 rounded-full bg-white shadow transition-transform ${downloadEnabled ? "translate-x-4" : "translate-x-0"}`} />
                  </button>
                  <span className="text-xs text-muted-foreground">{downloadEnabled ? "Allowed" : "Blocked"}</span>
                </div>
              </div>
            </div>

            {/* Allowed emails — shown when email or OTP gate is selected */}
            {(gateType === "email" || gateType === "otp") && (
              <div className="space-y-1.5">
                <Label className="text-muted-foreground text-xs">
                  Allowed emails <span className="opacity-60">(leave empty to allow anyone)</span>
                </Label>
                {allowedEmails.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-1">
                    {allowedEmails.map((e) => (
                      <span
                        key={e}
                        className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary text-[11px] px-2 py-0.5"
                      >
                        {e}
                        <button
                          type="button"
                          onClick={() => removeEmail(e)}
                          className="ml-0.5 hover:text-destructive"
                          aria-label={`Remove ${e}`}
                        >
                          <X className="size-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex gap-1.5">
                  <Input
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    onKeyDown={handleEmailKeyDown}
                    onBlur={addEmail}
                    placeholder="name@example.com"
                    className="bg-muted border-border text-foreground h-8 text-sm placeholder:text-muted-foreground"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={addEmail}
                    className="h-8 px-2.5 shrink-0"
                  >
                    Add
                  </Button>
                </div>
                <p className="text-[10px] text-muted-foreground">Press Enter or comma to add. Only these addresses can pass the gate.</p>
              </div>
            )}
          </div>
        )}

        {submitting && (
          <div className="space-y-1 pb-1">
            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300 ease-out"
                style={{ width: `${uploadProgress}%` }}
              />
            </div>
            <p className="text-[11px] text-muted-foreground">
              {uploadPhase === "uploading"
                ? uploadProgress < 80
                  ? `Uploading… ${uploadProgress}%`
                  : "Uploading…"
                : "Processing…"}
            </p>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => handleClose(false)} disabled={submitting}>
            {shareUrl ? "Close" : "Cancel"}
          </Button>
          {!shareUrl && (
            <Button
              onClick={handleCreate}
              disabled={!canSubmit || submitting}
              className="bg-primary hover:bg-primary/90 text-primary-foreground"
            >
              {submitting ? "Creating…" : "Create share link"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
