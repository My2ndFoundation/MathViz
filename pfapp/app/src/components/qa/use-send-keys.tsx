"use client";
import { type KeyboardEvent, useSyncExternalStore } from "react";
import type { Locale } from "@/lib/i18n/locale";
import { MESSAGES } from "@/lib/i18n/locale";
import { isMacPlatform, type PlatformNavigator, sendsMessage } from "./send-key";

const noSubscribe = () => () => {};
const macHere = () => isMacPlatform(navigator as Navigator & PlatformNavigator);

/** This computer is a Mac, read once in the browser; null on the server (the hint waits for it). */
function useMac(): boolean | null {
  return useSyncExternalStore(noSubscribe, macHere, () => null);
}

/**
 * Every box that sends a question to the tutor: `onKeyDown` calls `send` on ⌘+Enter (a Mac) or
 * Ctrl+Enter (elsewhere) and leaves Enter as a new line; `hint` is the sentence under the box.
 * `send` is the box's own button action: the caller passes `canSend` (what keeps the button
 * enabled), so the key does exactly what the button does, only when the button could be pressed.
 */
export function useSendKeys(
  locale: Locale,
  send: () => void,
  canSend: boolean,
): {
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  hint: string | null;
} {
  const t = MESSAGES[locale].qa;
  const mac = useMac();
  return {
    onKeyDown: (e) => {
      const n = e.nativeEvent;
      const press = {
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        isComposing: n.isComposing,
        keyCode: n.keyCode,
      };
      if (!sendsMessage(press, mac ?? macHere())) return;
      e.preventDefault();
      if (canSend) send();
    },
    hint: mac === null ? null : mac ? t.sendKeyMac : t.sendKeyOther,
  };
}

/** The hint under a box: "⌘+Enter to send" on a Mac, "Ctrl+Enter to send" elsewhere. */
export function SendHint({ hint }: { hint: string | null }) {
  return hint ? (
    <p className="ask-hint" data-testid="send-hint">
      {hint}
    </p>
  ) : null;
}
