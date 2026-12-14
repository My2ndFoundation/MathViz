/**
 * The one send key of every box that sends a question to the tutor (Nick, 2026-12-14): Enter is a
 * new line and never sends; ⌘+Enter sends on a Mac and Ctrl+Enter elsewhere (the other modifier
 * does nothing); nothing sends while an input method is composing (Chinese, Japanese), so a
 * candidate confirmed with Enter is never sent half-typed. Pure; `useSendKeys` (use-send-keys.tsx)
 * reads the platform once. Ported from MathTestBuddy's lib/client/send-key.ts.
 */

export interface SendKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  /** KeyboardEvent.isComposing (React: the native event's). */
  isComposing?: boolean;
  /** 229 while an input method is composing, in browsers that do not set isComposing. */
  keyCode?: number;
}

/** Whether this key press sends the question. */
export function sendsMessage(e: SendKeyEvent, mac: boolean): boolean {
  if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return false;
  if (e.shiftKey || e.altKey) return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** The navigator fields the platform is read from. */
export interface PlatformNavigator {
  userAgentData?: { platform?: string } | undefined;
  platform?: string | undefined;
}

/** A Mac: userAgentData.platform when the browser gives it, else navigator.platform, names "Mac". */
export function isMacPlatform(nav: PlatformNavigator | undefined): boolean {
  const p = nav?.userAgentData?.platform || nav?.platform || "";
  return /mac/i.test(p);
}
