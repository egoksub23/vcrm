import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import en from "../../../messages/en.json";
import { clearSignedUrlCache, setSignerForTests, signedMediaUrl } from "@/lib/media/signed-urls";
import type { Message } from "@/types";

vi.mock("@/hooks/use-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-auth")>()),
  useCapability: () => false,
}));

import { MessageBubble } from "./message-bubble";

const render = (over: Partial<Message>) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en as never} timeZone="UTC">
      <MessageBubble
        message={{
          id: "m1",
          conversation_id: "c1",
          sender_type: "customer",
          content_type: "text",
          channel_type: "telegram",
          status: "delivered",
          created_at: "2026-12-26T10:00:00.000Z",
          ...over,
        }}
      />
    </NextIntlClientProvider>,
  );

describe("attachments a customer sent", () => {
  afterEach(() => {
    clearSignedUrlCache();
    setSignerForTests(null);
  });

  it("shows a voice note's caption under the player", async () => {
    // A private file plays from a signed link; asking for it first means the bubble has it on its first paint.
    const stored = "/api/fs/chat-media/account-a/a.ogg";
    setSignerForTests(async (paths) => new Map(paths.map((path) => [path, `https://halo.test/signed/${path}`])));
    await signedMediaUrl(stored);

    const html = render({ content_type: "audio", content_text: "Listen to this", media_url: stored });
    expect(html).toContain('<audio src="https://halo.test/signed/account-a/a.ogg"');
    expect(html).toContain("Listen to this");
  });

  it("names a file that could not be fetched, and keeps its caption", () => {
    const html = render({ content_type: "document", content_text: "Please check invoice.pdf" });
    expect(html).toContain("Document unavailable");
    expect(html).toContain("Please check invoice.pdf");
  });

  it("shows a photo that could not be fetched with its caption", () => {
    const html = render({ content_type: "image", content_text: "My receipt" });
    expect(html).toContain("Photo unavailable");
    expect(html).toContain("My receipt");
  });
});
