import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { readMigration } from "@/lib/testing/read-migration";

// ============================================================
// Every live-update subscription is scoped.
//
// A change reaches a browser in three steps, and each keeps it inside one workspace:
//   1. The database triggers (migration 207) publish it on that workspace's channel, or on one person's.
//   2. /api/realtime listens to the signed-in person's own two channels (app/api/realtime/route.test.ts).
//   3. The browser opens that stream, with no say in what it carries, through useAccountSse.
//
// This file reads the source for 1 and 3, so it catches the careless case: a change published to
// everybody, or a component that opens a stream of its own.
// ============================================================

const SRC = path.join(process.cwd(), "src");

function* files(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) yield full;
  }
}

const sources = [...files(SRC)].map((file) => ({
  file: path.relative(process.cwd(), file).split(path.sep).join("/"),
  text: fs.readFileSync(file, "utf8"),
}));

/** The only places that may open an event stream, and the address each opens. */
const STREAMS: Record<string, string> = {
  "src/hooks/use-account-sse.ts": '"/api/realtime"',
  // "The customer is typing" for the conversation on screen; the route needs messages.send.
  "src/components/inbox/vircle-typing-indicator.tsx": "/api/vircle-chat/typing-stream",
};

describe("realtime subscriptions", () => {
  const tables = sources.flatMap(({ file, text }) =>
    [...text.matchAll(/useAccountSse\(\s*["'](\w+)["']/g)].map((m) => ({ file, table: m[1] })),
  );

  it("finds the subscriptions (guards against the scan silently matching nothing)", () => {
    expect(tables.length).toBeGreaterThan(15);
    expect(tables.some((t) => t.table === "messages")).toBe(true);
  });

  it("nothing subscribes to the database directly from the browser", () => {
    const direct = sources
      .filter(({ text }) => /["']postgres_changes["']|\.channel\(\s*["'`]/.test(text))
      .map(({ file }) => file);
    expect(direct, "Use useAccountSse, whose stream the server scopes to the caller's workspace:").toEqual([]);
  });

  it("only the reviewed places open an event stream, each at its own address", () => {
    const opened = sources.filter(({ text }) => text.includes("new EventSource("));
    expect(opened.map(({ file }) => file).sort()).toEqual(Object.keys(STREAMS).sort());
    for (const { file, text } of opened) {
      for (const m of text.matchAll(/new EventSource\(([^;]*);/g)) expect(m[1], file).toContain(STREAMS[file]);
    }
  });

  it("every table subscribed to has a trigger that publishes its changes", () => {
    const sql = fs
      .readdirSync(path.join(process.cwd(), "supabase", "migrations"))
      .map((f) => readMigration(f))
      .filter((text) => text.includes("halo_acct_") || text.includes("_notify"))
      .join("\n");
    const silent = [...new Set(tables.map((t) => t.table))].filter((t) => !new RegExp(`\\b${t}\\b`).test(sql));
    expect(silent).toEqual([]);
  });

  it("the triggers publish only to one workspace's channel or one person's", () => {
    const channels = [...readMigration("207_realtime_notify_triggers.sql").matchAll(/pg_notify\(\s*([^,]+),/g)].map((m) =>
      m[1].trim(),
    );
    expect(channels.length).toBeGreaterThan(0);
    expect(channels.filter((c) => !/^'halo_(acct_' \|\| acct_id|user_' \|\| uid)$/.test(c))).toEqual([]);
  });
});
