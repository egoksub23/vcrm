"use client";

import { useSyncExternalStore } from "react";

import { ENTER_CHOICE_EVENT, readEnterAddsNewline, writeEnterAddsNewline } from "@/lib/sembang/enter-to-send";

const TOUCH_QUERY = "(pointer: coarse)";

function subscribeChoice(onChange: () => void) {
  window.addEventListener(ENTER_CHOICE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(ENTER_CHOICE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function subscribeTouch(onChange: () => void) {
  const query = window.matchMedia(TOUCH_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** The remembered "Enter adds a new line" tick, and whether this is a touch screen. */
export function useEnterKeyChoice() {
  const addsNewline = useSyncExternalStore(subscribeChoice, readEnterAddsNewline, () => false);
  const touch = useSyncExternalStore(
    subscribeTouch,
    () => window.matchMedia(TOUCH_QUERY).matches,
    () => false,
  );
  return { addsNewline, setAddsNewline: writeEnterAddsNewline, touch };
}
