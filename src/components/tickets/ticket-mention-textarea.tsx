"use client";

import { forwardRef, useImperativeHandle, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { Bot, Users } from "lucide-react";

import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { useEmojiShortcut } from "@/components/emoji/use-emoji-shortcut";
import { spliceText } from "@/lib/emoji/insert";
import { highlightMentions } from "@/lib/tickets/mention-highlight";
import { mentionMatches } from "@/lib/tickets/mention-matches";
import { cn } from "@/lib/utils";
import type { Profile } from "@/types";
import { PersonAvatar } from "./ticket-visuals";
import { enterSends } from "@/lib/sembang/enter-to-send";

export interface MentionTextareaHandle {
  focus: () => void;
  /**
   * Sembang P3 (rich-text-lite composer toolbar) — strictly additive, do
   * not change `focus()`'s existing behavior/signature above; Tickets
   * depends on it. Wraps the current selection in `before`/`after`
   * (e.g. bold/italic markdown-lite syntax) at the cursor. When nothing
   * is selected, inserts `before + placeholder + after` instead and
   * selects the placeholder text, mirroring how lightweight markdown
   * toolbars behave (so the person can immediately type over it).
   */
  wrapSelection: (before: string, after: string, placeholder?: string) => void;
  /**
   * Sembang P3. Prefixes the CURRENT line (the one the caret is on)
   * with `prefix` — used for the list toolbar button's `- ` prefix.
   */
  insertLinePrefix: (prefix: string) => void;
}

/** A team the @ list offers (only teams with someone in them are worth mentioning). */
export interface MentionTeam {
  id: string;
  name: string;
  memberCount: number;
}

/**
 * A textarea with a lightweight @mention autocomplete (mirrors the inbox's
 * internal-comment picker, scoped here because that one lives inline in the
 * message composer). Reports each person picked through `onMention` and each
 * team through `onMentionTeam`; the caller decides which of them still count
 * when it submits. Ctrl/Cmd+Enter calls `onSubmit` (a plain Enter too, with
 * `enterSubmits`), Escape calls `onCancel`.
 */
export const MentionTextarea = forwardRef<
  MentionTextareaHandle,
  {
    value: string;
    onValueChange: (value: string) => void;
    onMention?: (userId: string) => void;
    onMentionTeam?: (teamId: string) => void;
    members: Profile[];
    /** Teams to offer under the people; leave out for a picker of people only. */
    teams?: MentionTeam[];
    /** A channel's outside AI agents. Their name in the text is what alerts the owner, so nothing is reported on picking. */
    agents?: { id: string; name: string }[];
    placeholder?: string;
    rows?: number;
    disabled?: boolean;
    autoFocus?: boolean;
    onFocus?: () => void;
    onSubmit?: () => void;
    /** Chat boxes: a plain Enter submits and Shift+Enter adds a line. */
    enterSubmits?: boolean;
    onCancel?: () => void;
    className?: string;
    "aria-label"?: string;
  }
>(function MentionTextarea(
  {
    value,
    onValueChange,
    onMention,
    onMentionTeam,
    members,
    teams,
    agents,
    placeholder,
    rows = 3,
    disabled,
    autoFocus,
    onFocus,
    onSubmit,
    enterSubmits = false,
    onCancel,
    className,
    "aria-label": ariaLabel,
  },
  ref,
) {
  const t = useTranslations("Tickets.detail.mention");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  // Which row of the open @ list Enter / Tab will pick (arrow keys move it).
  const [activeIndex, setActiveIndex] = useState(0);
  const overlayRef = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({
    focus: () => textareaRef.current?.focus(),
    wrapSelection: (before: string, after: string, placeholder = "") => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? value.length;
      const end = el?.selectionEnd ?? start;
      const hasSelection = end > start;
      const inner = hasSelection ? value.slice(start, end) : placeholder;
      const res = spliceText(value, start, end, `${before}${inner}${after}`);
      if (!res) return;
      onValueChange(res.value);
      requestAnimationFrame(() => {
        if (!el) return;
        el.focus();
        if (hasSelection) {
          el.setSelectionRange(res.caret, res.caret);
        } else {
          // Nothing was selected — select the placeholder so typing
          // immediately replaces it, same UX as most lightweight
          // markdown toolbars.
          const selStart = start + before.length;
          el.setSelectionRange(selStart, selStart + inner.length);
        }
      });
    },
    insertLinePrefix: (prefix: string) => {
      const el = textareaRef.current;
      const caret = el?.selectionStart ?? value.length;
      const lineStart = value.lastIndexOf("\n", caret - 1) + 1;
      const res = spliceText(value, lineStart, lineStart, prefix);
      if (!res) return;
      onValueChange(res.value);
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(res.caret, res.caret);
      });
    },
  }));

  // Emoji: the smiley button and the ":" shortcut (the newest trigger wins: an
  // open @mention list and an open ":" list can never both match the same caret).
  const emoji = useEmojiShortcut({ fieldRef: textareaRef, value, onValueChange, enabled: !disabled });

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    emoji.handleChange(e);
    const next = e.target.value;
    const caret = textareaRef.current?.selectionStart ?? next.length;
    const match = next.slice(0, caret).match(/(?:^|\s)@(\w*)$/);
    setQuery(match ? match[1] : null);
    setActiveIndex(0);
  };

  const { people: matches, teams: teamMatches, agents: agentMatches } = mentionMatches(query, members, teams, agents);

  // People, then teams, then agents: the same order the list is drawn in.
  const rowCount = matches.length + teamMatches.length + agentMatches.length;
  const listOpen = query !== null && rowCount > 0;
  const active = rowCount === 0 ? 0 : Math.min(activeIndex, rowCount - 1);

  // Paints "@Name" chips behind the text (person and team colours match posted comments).
  const segments = useMemo(
    () =>
      highlightMentions(
        value,
        [...members.map((p) => p.full_name), ...(agents ?? []).map((a) => a.name)],
        (teams ?? []).map((tm) => tm.name),
      ),
    [value, members, teams, agents],
  );
  const hasChips = segments.some((seg) => seg.kind !== "text");

  const insertName = (name: string) => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? value.length;
    const before = value.slice(0, caret);
    const after = value.slice(caret);
    const at = before.lastIndexOf("@");
    if (at === -1) return false;
    onValueChange(`${before.slice(0, at)}@${name} ${after}`);
    setQuery(null);
    requestAnimationFrame(() => el?.focus());
    return true;
  };
  const insert = (person: Profile) => {
    if (insertName(person.full_name)) onMention?.(person.user_id);
  };
  const insertTeam = (team: MentionTeam) => {
    if (insertName(team.name)) onMentionTeam?.(team.id);
  };

  const pickActive = () => {
    if (active < matches.length) insert(matches[active]);
    else if (active < matches.length + teamMatches.length) insertTeam(teamMatches[active - matches.length]);
    else insertName(agentMatches[active - matches.length - teamMatches.length].name);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (listOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((active + 1) % rowCount);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((active - 1 + rowCount) % rowCount);
        return;
      }
      // Plain Enter or Tab picks the highlighted person or team. Ctrl/Cmd+Enter still posts.
      if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey) || e.key === "Tab") {
        e.preventDefault();
        pickActive();
        return;
      }
    }
    if (emoji.handleKeyDown(e)) return;
    if (
      e.key === "Enter" &&
      enterSends(
        {
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          isComposing: e.nativeEvent.isComposing,
          textBeforeCaret: value.slice(0, e.currentTarget.selectionStart),
        },
        enterSubmits,
      )
    ) {
      e.preventDefault();
      onSubmit?.();
    } else if (e.key === "Escape") {
      if (query !== null) {
        setQuery(null);
      } else {
        onCancel?.();
      }
      // Escape edits the box, it must not also close the ticket.
      e.stopPropagation();
    }
  };

  return (
    <div className="relative rounded-lg bg-card">
      {listOpen ? (
        <div role="listbox" className="absolute bottom-full left-0 z-20 mb-1 max-h-72 w-64 overflow-y-auto rounded-lg border border-border bg-popover shadow-md">
          {teamMatches.length + agentMatches.length > 0 && matches.length > 0 ? (
            <p className="px-2.5 pt-1.5 pb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{t("people")}</p>
          ) : null}
          {matches.map((p, i) => (
            <button
              key={p.user_id}
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActiveIndex(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                insert(p);
              }}
              className={cn(
                "flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm text-popover-foreground hover:bg-muted",
                i === active && "bg-muted",
              )}
            >
              <PersonAvatar name={p.full_name} avatarUrl={p.avatar_url} size="sm" />
              {p.full_name}
            </button>
          ))}
          {teamMatches.length > 0 ? (
            <p className="px-2.5 pt-1.5 pb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{t("teams")}</p>
          ) : null}
          {teamMatches.map((tm, i) => (
            <button
              key={tm.id}
              type="button"
              role="option"
              aria-selected={matches.length + i === active}
              onMouseEnter={() => setActiveIndex(matches.length + i)}
              onMouseDown={(e) => {
                e.preventDefault();
                insertTeam(tm);
              }}
              className={cn(
                "flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm text-popover-foreground hover:bg-muted",
                matches.length + i === active && "bg-muted",
              )}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <Users className="size-3.5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1 truncate">{tm.name}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">{t("memberCount", { count: tm.memberCount })}</span>
            </button>
          ))}
          {agentMatches.length > 0 ? (
            <p className="px-2.5 pt-1.5 pb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">{t("agents")}</p>
          ) : null}
          {agentMatches.map((a, i) => {
            const row = matches.length + teamMatches.length + i;
            return (
              <button
                key={a.id}
                type="button"
                role="option"
                aria-selected={row === active}
                onMouseEnter={() => setActiveIndex(row)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertName(a.name);
                }}
                className={cn(
                  "flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm text-popover-foreground hover:bg-muted",
                  row === active && "bg-muted",
                )}
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                  <Bot className="size-3.5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      {emoji.suggestions}
      {/* Chip layer: same box and font as the textarea, text made invisible so only the
          tinted "@Name" backgrounds show through the transparent textarea above it. */}
      {hasChips ? (
        <div
          ref={overlayRef}
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0 overflow-hidden rounded-lg border border-transparent px-3 py-2 pr-9 text-[13px] break-words whitespace-pre-wrap text-transparent",
            className,
          )}
        >
          {segments.map((seg, i) =>
            seg.kind === "text" ? (
              <span key={i}>{seg.text}</span>
            ) : (
              <span
                key={i}
                data-mention={seg.kind}
                className={cn(
                  "rounded-sm box-decoration-clone",
                  seg.kind === "team"
                    ? "bg-violet-500/20 shadow-[0_0_0_1px_rgba(139,92,246,0.45)]"
                    : "bg-primary/15 shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-primary)_45%,transparent)]",
                )}
              >
                {seg.text}
              </span>
            ),
          )}
        </div>
      ) : null}
      <textarea
        ref={textareaRef}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onSelect={emoji.handleSelect}
        onScroll={(e) => {
          if (overlayRef.current) overlayRef.current.scrollTop = e.currentTarget.scrollTop;
        }}
        onBlur={emoji.handleBlur}
        onFocus={onFocus}
        placeholder={placeholder}
        rows={rows}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={ariaLabel}
        className={cn(
          "relative w-full resize-y rounded-lg border border-border bg-transparent px-3 py-2 text-[13px] text-foreground placeholder-muted-foreground outline-none transition-colors focus:border-primary/50 disabled:opacity-60",
          className,
          "pr-9",
        )}
      />
      <EmojiPicker
        disabled={disabled}
        onPick={emoji.insertEmoji}
        returnFocusTo={() => textareaRef.current}
        className="absolute right-1 top-1 h-7 w-7"
      />
    </div>
  );
});
