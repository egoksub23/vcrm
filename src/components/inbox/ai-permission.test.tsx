import { beforeEach, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import en from "../../../messages/en.json";

const h = vi.hoisted(() => ({ ai: false }));
vi.mock("@/hooks/use-can", () => ({ useCapability: (cap: string) => cap === "ai.use" && h.ai }));
// Effects do not run here, so the panel starts in the state a refused request would leave it in.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useState: ((initial: unknown) => actual.useState(initial === "idle" ? "error" : initial)) as typeof actual.useState };
});
// The real dialog draws itself outside the tree, which static rendering leaves out.
vi.mock("@/components/ui/dialog", () => {
  const Plain = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { Dialog: Plain, DialogContent: Plain, DialogHeader: Plain, DialogTitle: Plain, DialogDescription: Plain, DialogFooter: Plain };
});

import { AiCopilotPanel } from "./ai-copilot-panel";
import { CloseConversationDialog } from "./close-conversation-dialog";

const show = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en as never} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );
const panel = <AiCopilotPanel conversationId="c1" hasCustomerMessages onUseDraft={() => undefined} />;
const dialog = <CloseConversationDialog open onOpenChange={() => undefined} onConfirm={() => undefined} busy={false} conversationId="c1" />;

beforeEach(() => {
  h.ai = false;
});

it("the suggestion panel shows only with ai.use", () => {
  expect(show(panel)).toBe("");
  h.ai = true;
  expect(show(panel)).toContain(en.Inbox.copilot.retry);
});

it("the closing note offers an AI draft only with ai.use", () => {
  expect(show(dialog)).toContain(en.Inbox.closeDialog.title);
  expect(show(dialog)).not.toContain(en.Inbox.closeDialog.aiDraft);
  h.ai = true;
  expect(show(dialog)).toContain(en.Inbox.closeDialog.aiDraft);
});
