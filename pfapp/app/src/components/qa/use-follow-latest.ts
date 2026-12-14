"use client";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import {
  type FollowKeys,
  followDecision,
  isNearEnd,
  keyChanges,
  nearEndOnScroll,
  OWN_SCROLL_MS,
  scrollerOf,
} from "./follow-latest";

type Scroller = HTMLElement | Window;

const topOf = (s: Scroller) => (s instanceof Window ? s.scrollY : s.scrollTop);

/** Whether `target`'s bottom is near the visible bottom of `s` (isNearEnd, in viewport pixels). */
function nearNow(target: HTMLElement, s: Scroller): boolean {
  let viewportTop = 0;
  let viewportBottom = window.innerHeight;
  if (!(s instanceof Window)) {
    const r = s.getBoundingClientRect();
    viewportTop = r.top + s.clientTop;
    viewportBottom = viewportTop + s.clientHeight;
  }
  return isNearEnd({
    targetBottom: target.getBoundingClientRect().bottom,
    viewportTop,
    viewportBottom,
  });
}

const reducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The tutor's conversations follow new messages (Nick, 2026-12-14; rules in follow-latest.ts).
 * `targetRef` is the end of the conversation. When `sentKey` changes (she asked) the target is
 * scrolled into view; when `contentKey` changes (an answer, streamed text grew) it is followed only
 * while she is near the end — a flag kept by the scroller's scroll events and set after every
 * scroll this hook makes. The first keys of a conversation scroll nothing unless `awaitingReply`.
 */
export function useFollowLatest(targetRef: RefObject<HTMLElement | null>, keys: FollowKeys): void {
  const { scope, sentKey, contentKey, awaitingReply } = keys;
  const last = useRef<FollowKeys>({ scope: undefined, sentKey: undefined, contentKey: undefined });
  const near = useRef(true);
  const ownUntil = useRef(0);
  const watch = useRef<{ scroller: Scroller; off: () => void } | null>(null);

  // the listener goes with the box
  useEffect(
    () => () => {
      watch.current?.off();
      watch.current = null;
    },
    [],
  );

  useLayoutEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    const scroller = scrollerOf(target);
    if (watch.current?.scroller !== scroller) {
      // first scroller (opening the box): where she is now; a new one (the thread began to
      // overflow): keep the flag she had
      if (!watch.current) near.current = nearNow(target, scroller);
      watch.current?.off();
      let top = topOf(scroller);
      const onScroll = () => {
        const t = targetRef.current;
        if (!t) return;
        const nowTop = topOf(scroller);
        near.current = nearEndOnScroll({
          wasNear: near.current,
          nearNow: nearNow(t, scroller),
          movedUp: nowTop < top,
          ownScrollActive: Date.now() < ownUntil.current,
        });
        top = nowTop;
      };
      scroller.addEventListener("scroll", onScroll, { passive: true });
      watch.current = { scroller, off: () => scroller.removeEventListener("scroll", onScroll) };
    }
    const next: FollowKeys = { scope, sentKey, contentKey, awaitingReply };
    const decision = followDecision({
      ...keyChanges(last.current, next),
      nearEnd: near.current,
      reducedMotion: reducedMotion(),
    });
    last.current = next;
    if (decision !== "none") {
      ownUntil.current = Date.now() + OWN_SCROLL_MS;
      near.current = true;
      target.scrollIntoView({ block: "end", behavior: decision });
    }
  }, [targetRef, scope, sentKey, contentKey, awaitingReply]);
}
