import type { Job, Thread } from "./api";
import type { Failure } from "./use-thread";

/**
 * The tutor's conversations follow new messages (Nick, 2026-12-14): the pure half of
 * `useFollowLatest` (use-follow-latest.ts), which only wires these to refs, effects and the
 * scroller's scroll events. Ported from MathTestBuddy's lib/client/follow-latest.ts.
 *
 * The follow target is the end of the whole conversation: an element the box places after its
 * input and buttons where they scroll with it (the library page), else at the end of the scrolling
 * thread (the ask panel and the notes page, whose input stays put below it).
 *
 * The rules:
 * 1. she sent a question → scroll the target into view, always (smoothly);
 * 2. new content (an answer, streamed text that grew, a failure) → follow it only while she is
 *    "near the end": the target's bottom within FOLLOW_WITHIN_PX of the visible bottom. That flag
 *    is measured on her scrolls and set after every scroll the hook makes, so a send makes
 *    following sticky until she scrolls up; someone who scrolled up to read stays put;
 * 3. following streamed growth is instant (smooth scrolling lags behind the text);
 * 4. prefers-reduced-motion: nothing is smooth.
 */

/** How near the end counts as "reading the latest". */
export const FOLLOW_WITHIN_PX = 120;

/** How long after the hook's own scroll a downward scroll event is taken as that scroll's. */
export const OWN_SCROLL_MS = 1000;

export type FollowScroll = "none" | "instant" | "smooth";

export function followDecision(o: {
  sentChanged: boolean;
  contentChanged: boolean;
  /** She was near the end before this change rendered (isNearEnd, kept by scroll events). */
  nearEnd: boolean;
  reducedMotion: boolean;
}): FollowScroll {
  if (o.sentChanged) return o.reducedMotion ? "instant" : "smooth";
  if (o.contentChanged && o.nearEnd) return "instant";
  return "none";
}

/**
 * Whether the follow target's bottom is near the scroller's visible bottom: no more than
 * FOLLOW_WITHIN_PX below it, and not above the visible top (scrolled past the conversation).
 * All three in the same coordinates (the viewport's).
 */
export function isNearEnd(o: {
  targetBottom: number;
  viewportTop: number;
  viewportBottom: number;
}): boolean {
  return o.targetBottom - o.viewportBottom <= FOLLOW_WITHIN_PX && o.targetBottom >= o.viewportTop;
}

/**
 * The flag after a scroll event. While the hook's own scroll is still running (a smooth send
 * scroll is read mid-animation), a downward move keeps the flag it set; moving up is hers, and
 * once the hook's scroll is over every event is measured.
 */
export function nearEndOnScroll(o: {
  wasNear: boolean;
  nearNow: boolean;
  movedUp: boolean;
  ownScrollActive: boolean;
}): boolean {
  if (o.ownScrollActive && !o.movedUp) return o.wasNear;
  return o.nearNow;
}

/** The keys a box last had (undefined: none yet). */
export interface FollowKeys {
  /** Which conversation (its id): another one is an opening, never a send. */
  scope: unknown;
  sentKey: unknown;
  contentKey: unknown;
  /** The box is waiting for an answer (only read on the first keys of a conversation). */
  awaitingReply?: boolean;
}

/**
 * What changed between two sets of keys. The first keys of a conversation (none before, or another
 * conversation's) scroll nothing — opening an old one stays where it is — unless it is waiting for
 * an answer: a conversation that appeared because she just asked its first question.
 */
export function keyChanges(
  prev: FollowKeys,
  next: FollowKeys,
): { sentChanged: boolean; contentChanged: boolean } {
  const fresh =
    prev.scope !== next.scope || (prev.sentKey === undefined && prev.contentKey === undefined);
  if (fresh) {
    const opened = next.sentKey !== undefined || next.contentKey !== undefined;
    return { sentChanged: opened && next.awaitingReply === true, contentChanged: false };
  }
  return {
    sentChanged: next.sentKey !== prev.sentKey,
    contentChanged: next.contentKey !== prev.contentKey,
  };
}

/** The part of an element the scroll-parent rule reads. */
export interface ScrollNode {
  scrollHeight: number;
  clientHeight: number;
  parentElement: ScrollNode | null;
}

/**
 * The element that scrolls `el`: its nearest ancestor whose overflow-y is auto or scroll and whose
 * content overflows it (the ask panel's thread, the notes page's body, the library page), else null
 * for the window.
 */
export function nearestScrollParent<N extends ScrollNode>(
  el: N | null,
  styleOf: (n: N) => { overflowY: string },
): N | null {
  for (let p = (el?.parentElement ?? null) as N | null; p; p = p.parentElement as N | null) {
    const o = styleOf(p).overflowY;
    if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** The element that scrolls `el`, else the window. */
export function scrollerOf(el: HTMLElement | null): HTMLElement | Window {
  return nearestScrollParent<HTMLElement>(el, (n) => getComputedStyle(n)) ?? window;
}

/**
 * A conversation's keys for useFollowLatest (what useThread gives each box): `scope` is the
 * thread's id; `sentKey` how many questions she asked; `contentKey` names the last message and its
 * length, whether the tutor is working, the streamed answer's length and whether a failure shows,
 * so anything that grows the end changes it; `awaitingReply` while the tutor answers.
 */
export function threadFollowKeys(o: {
  thread: Thread | null;
  thinking: boolean;
  preview: Job["preview"] | null;
  failure: Failure | null;
}): Required<FollowKeys> {
  const { thread } = o;
  if (!thread) {
    return { scope: undefined, sentKey: undefined, contentKey: undefined, awaitingReply: false };
  }
  const n = thread.messages.length;
  const last = thread.messages[n - 1];
  return {
    scope: thread.id,
    sentKey: thread.messages.filter((m) => m.role === "user").length,
    contentKey: [
      n,
      last?.id ?? "",
      last?.text.length ?? 0,
      o.thinking ? 1 : 0,
      o.preview?.answer?.length ?? -1,
      o.failure ? 1 : 0,
    ].join(":"),
    awaitingReply: o.thinking,
  };
}
