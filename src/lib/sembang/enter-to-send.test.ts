import { afterEach, describe, expect, it, vi } from "vitest";

import { enterSends, readEnterAddsNewline, writeEnterAddsNewline, type EnterPress } from "./enter-to-send";

const press = (over: Partial<EnterPress> = {}): EnterPress => ({
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  isComposing: false,
  textBeforeCaret: "hello",
  ...over,
});

describe("enterSends, with Enter set to send", () => {
  it("sends on a plain Enter", () => {
    expect(enterSends(press(), true)).toBe(true);
  });

  it("leaves Shift+Enter and Alt+Enter as a new line", () => {
    expect(enterSends(press({ shiftKey: true }), true)).toBe(false);
    expect(enterSends(press({ altKey: true }), true)).toBe(false);
  });

  it("does not send while an input method is still composing a word", () => {
    expect(enterSends(press({ isComposing: true }), true)).toBe(false);
  });

  it("adds a line inside a code block that is still open", () => {
    expect(enterSends(press({ textBeforeCaret: "```\nconst a = 1;" }), true)).toBe(false);
  });

  it("sends again once the code block is closed", () => {
    expect(enterSends(press({ textBeforeCaret: "```\nconst a = 1;\n```" }), true)).toBe(true);
  });
});

describe("enterSends, with Enter set to add a new line", () => {
  it("does not send on a plain Enter", () => {
    expect(enterSends(press(), false)).toBe(false);
  });

  it("still sends on Ctrl+Enter and Cmd+Enter", () => {
    expect(enterSends(press({ ctrlKey: true }), false)).toBe(true);
    expect(enterSends(press({ metaKey: true }), false)).toBe(true);
  });
});

describe("the remembered choice", () => {
  afterEach(() => vi.unstubAllGlobals());

  const stubStorage = (store: Map<string, string>) =>
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
      dispatchEvent: () => true,
    });

  it("is off, so Enter sends, until someone ticks it", () => {
    stubStorage(new Map());
    expect(readEnterAddsNewline()).toBe(false);
  });

  it("is kept after ticking and cleared after unticking", () => {
    const store = new Map<string, string>();
    stubStorage(store);
    writeEnterAddsNewline(true);
    expect(readEnterAddsNewline()).toBe(true);
    writeEnterAddsNewline(false);
    expect(readEnterAddsNewline()).toBe(false);
    expect(store.size).toBe(0);
  });

  it("still works for the session when the browser blocks storage", () => {
    const blocked = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("window", {
      localStorage: { getItem: blocked, setItem: blocked, removeItem: blocked },
      dispatchEvent: () => true,
    });
    writeEnterAddsNewline(true);
    expect(readEnterAddsNewline()).toBe(true);
    writeEnterAddsNewline(false);
    expect(readEnterAddsNewline()).toBe(false);
  });
});
