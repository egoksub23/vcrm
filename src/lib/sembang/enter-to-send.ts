// ============================================================
// What the Enter key does in the Sembang message box. It sends by
// default; ticking "Enter adds a new line" turns that off, and the
// choice is remembered on this browser. Ctrl/Cmd+Enter always sends.
// ============================================================

export interface EnterPress {
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  /** True while an input method (Chinese, Korean...) is still building a word. */
  isComposing: boolean;
  textBeforeCaret: string;
}

/** Whether an Enter keydown should send the message rather than add a line. */
export function enterSends(press: EnterPress, sendOnEnter: boolean): boolean {
  if (press.ctrlKey || press.metaKey) return true;
  if (!sendOnEnter || press.shiftKey || press.altKey || press.isComposing) return false;
  // An odd number of fences means the caret is inside a code block.
  return (press.textBeforeCaret.split("```").length - 1) % 2 === 0;
}

const KEY = "vircle.sembang.enterAddsNewline.v1";
export const ENTER_CHOICE_EVENT = "sembang:enter-choice";

let memoryChoice = false;

export function readEnterAddsNewline(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return memoryChoice;
  }
}

export function writeEnterAddsNewline(value: boolean): void {
  memoryChoice = value;
  try {
    if (value) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the in-memory copy still serves this session */
  }
  // The channel box and an open thread box both show the checkbox.
  window.dispatchEvent(new Event(ENTER_CHOICE_EVENT));
}
