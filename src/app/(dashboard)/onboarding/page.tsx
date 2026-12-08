"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  CheckCircle2,
  ChevronRight,
  Loader2,
  MessageSquare,
  Settings,
  Users,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";

interface Step {
  id: string;
  title: string;
  description: string;
  icon: React.ReactNode;
  href: string;
  cta: string;
}

const STEPS: Step[] = [
  {
    id: "channel",
    title: "Connect a channel",
    description:
      "Link WhatsApp, Instagram, a web chat widget, or another messaging channel so customers can reach you.",
    icon: <MessageSquare className="h-5 w-5" />,
    href: "/settings?tab=channels",
    cta: "Go to Channels",
  },
  {
    id: "team",
    title: "Invite your team",
    description:
      "Add agents and assign them roles. They'll start receiving and handling conversations right away.",
    icon: <Users className="h-5 w-5" />,
    href: "/settings?tab=members",
    cta: "Invite teammates",
  },
  {
    id: "automation",
    title: "Set up auto-routing",
    description:
      "Create routing rules, canned responses, and SLA targets so conversations land with the right person.",
    icon: <Zap className="h-5 w-5" />,
    href: "/automations",
    cta: "Open Automations",
  },
  {
    id: "settings",
    title: "Review workspace settings",
    description:
      "Set your business hours, configure AI, and customise notifications to match how your team works.",
    icon: <Settings className="h-5 w-5" />,
    href: "/settings",
    cta: "Open Settings",
  },
];

export default function OnboardingPage() {
  const router = useRouter();
  const [done, setDone] = useState<Set<string>>(new Set());
  const [finishing, setFinishing] = useState(false);

  function markDone(id: string) {
    setDone((prev) => new Set([...prev, id]));
  }

  async function handleFinish() {
    setFinishing(true);
    try {
      await fetch("/api/account/onboarding", { method: "POST" });
    } catch {
      // best-effort — if the RPC fails the banner just reappears next time
    }
    router.push("/dashboard");
  }

  const allDone = done.size >= STEPS.length;

  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      {/* Header */}
      <div className="mb-8">
        <h1 className="text-2xl font-semibold text-foreground">
          Welcome to Halo 👋
        </h1>
        <p className="mt-2 text-muted-foreground">
          Follow these steps to get your workspace ready for your team and customers.
          You can skip any step — come back to it later from Settings.
        </p>
      </div>

      {/* Steps */}
      <div className="flex flex-col gap-3">
        {STEPS.map((step, idx) => {
          const isDone = done.has(step.id);
          return (
            <div
              key={step.id}
              className={`rounded-xl border bg-card px-5 py-4 transition-opacity ${
                isDone ? "opacity-60" : ""
              }`}
            >
              <div className="flex items-start gap-4">
                {/* Step number / check */}
                <div
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-sm font-semibold transition-colors ${
                    isDone
                      ? "border-green-500 bg-green-500/10 text-green-500"
                      : "border-primary/30 bg-primary/5 text-primary"
                  }`}
                >
                  {isDone ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : (
                    <span>{idx + 1}</span>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">{step.icon}</span>
                    <h2 className="text-sm font-semibold text-foreground">
                      {step.title}
                    </h2>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {step.description}
                  </p>
                </div>

                {/* CTA */}
                <div className="ml-2 shrink-0">
                  {isDone ? (
                    <span className="text-xs text-green-500">Done</span>
                  ) : (
                    <Link
                      href={step.href}
                      onClick={() => markDone(step.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                    >
                      {step.cta}
                      <ChevronRight className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer actions */}
      <div className="mt-8 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={handleFinish}
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          Skip for now
        </button>

        <Button
          onClick={handleFinish}
          disabled={finishing}
          className={allDone ? "bg-green-600 hover:bg-green-700" : ""}
        >
          {finishing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {allDone ? "🎉 Finish setup" : "Go to Dashboard"}
        </Button>
      </div>
    </div>
  );
}
