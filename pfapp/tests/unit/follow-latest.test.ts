import { describe, expect, test } from "bun:test";
import type { Thread } from "../../app/src/components/qa/api";
import {
  FOLLOW_WITHIN_PX,
  followDecision,
  isNearEnd,
  keyChanges,
  nearEndOnScroll,
  nearestScrollParent,
  type ScrollNode,
  threadFollowKeys,
} from "../../app/src/components/qa/follow-latest";

// The tutor's conversations follow new messages (Nick, 2026-12-14). No DOM here: the hook
// (components/qa/use-follow-latest) only wires these pure decisions to refs, effects and scroll
// events, so the decisions are what is tested, with sizes and positions set by hand.

interface FakeNode extends ScrollNode {
  overflowY: string;
  parentElement: FakeNode | null;
}

/** A fake element chain: each node's overflow-y and sizes, child first. */
function chain(...nodes: { overflowY: string; scrollHeight: number; clientHeight: number }[]) {
  const made: FakeNode[] = nodes.map((n) => ({ ...n, parentElement: null }));
  made.forEach((n, i) => {
    n.parentElement = made[i + 1] ?? null;
  });
  const leaf: FakeNode = {
    overflowY: "visible",
    scrollHeight: 0,
    clientHeight: 0,
    parentElement: made[0] ?? null,
  };
  return { leaf, nodes: made, styleOf: (n: FakeNode) => ({ overflowY: n.overflowY }) };
}

const decide = (o: Partial<Parameters<typeof followDecision>[0]>) =>
  followDecision({
    sentChanged: false,
    contentChanged: false,
    nearEnd: false,
    reducedMotion: false,
    ...o,
  });

describe("followDecision", () => {
  test("scrolls to the end when the person sends, always and smoothly", () => {
    expect(decide({ sentChanged: true, contentChanged: true, nearEnd: false })).toBe("smooth");
    expect(decide({ sentChanged: true, nearEnd: true })).toBe("smooth");
  });

  test("follows streamed text while near the end, instantly", () => {
    expect(decide({ contentChanged: true, nearEnd: true })).toBe("instant");
  });

  test("does not pull down a person who scrolled up", () => {
    expect(decide({ contentChanged: true, nearEnd: false })).toBe("none");
  });

  test("nothing changed: nothing happens", () => {
    expect(decide({ nearEnd: true })).toBe("none");
  });

  test("reduced motion: never smooth", () => {
    expect(decide({ sentChanged: true, reducedMotion: true })).toBe("instant");
  });
});

describe("isNearEnd (measured to the end element, not the scroller's bottom)", () => {
  const view = { viewportTop: 100, viewportBottom: 700 };

  test("the end in view, or up to 120 px below the visible bottom", () => {
    expect(isNearEnd({ ...view, targetBottom: 650 })).toBe(true);
    expect(isNearEnd({ ...view, targetBottom: 700 + FOLLOW_WITHIN_PX })).toBe(true);
  });

  test("further below: she scrolled up to read", () => {
    expect(isNearEnd({ ...view, targetBottom: 700 + FOLLOW_WITHIN_PX + 1 })).toBe(false);
  });

  test("scrolled past the conversation (its end above the visible top): not near", () => {
    expect(isNearEnd({ ...view, targetBottom: 99 })).toBe(false);
  });
});

describe("nearEndOnScroll", () => {
  test("a smooth send scroll read mid-animation keeps following sticky", () => {
    expect(
      nearEndOnScroll({ wasNear: true, nearNow: false, movedUp: false, ownScrollActive: true }),
    ).toBe(true);
  });

  test("scrolling up during it is hers", () => {
    expect(
      nearEndOnScroll({ wasNear: true, nearNow: false, movedUp: true, ownScrollActive: true }),
    ).toBe(false);
  });

  test("otherwise each scroll is measured", () => {
    expect(
      nearEndOnScroll({ wasNear: true, nearNow: false, movedUp: false, ownScrollActive: false }),
    ).toBe(false);
    expect(
      nearEndOnScroll({ wasNear: false, nearNow: true, movedUp: false, ownScrollActive: false }),
    ).toBe(true);
  });
});

describe("keyChanges", () => {
  const none = { scope: undefined, sentKey: undefined, contentKey: undefined };

  test("opening an old conversation scrolls nothing", () => {
    expect(
      keyChanges(none, { scope: "t1", sentKey: 3, contentKey: "x", awaitingReply: false }),
    ).toEqual({ sentChanged: false, contentChanged: false });
  });

  test("a conversation that appeared waiting for its first answer counts as a send", () => {
    expect(
      keyChanges(none, { scope: "t1", sentKey: 1, contentKey: "x", awaitingReply: true }),
    ).toEqual({ sentChanged: true, contentChanged: false });
  });

  test("switching to another conversation is an opening, not a send", () => {
    const a = { scope: "t1", sentKey: 1, contentKey: "a" };
    expect(keyChanges(a, { scope: "t2", sentKey: 4, contentKey: "b" })).toEqual({
      sentChanged: false,
      contentChanged: false,
    });
  });

  test("later keys of the same conversation: what differs", () => {
    const a = { scope: "t1", sentKey: 1, contentKey: "a" };
    expect(keyChanges(a, { scope: "t1", sentKey: 2, contentKey: "b" })).toEqual({
      sentChanged: true,
      contentChanged: true,
    });
    expect(keyChanges(a, { scope: "t1", sentKey: 1, contentKey: "b" })).toEqual({
      sentChanged: false,
      contentChanged: true,
    });
  });
});

describe("nearestScrollParent", () => {
  test("the nearest ancestor that scrolls and overflows", () => {
    const { leaf, nodes, styleOf } = chain(
      { overflowY: "visible", scrollHeight: 2000, clientHeight: 500 },
      { overflowY: "auto", scrollHeight: 400, clientHeight: 400 },
      { overflowY: "scroll", scrollHeight: 3000, clientHeight: 800 },
    );
    expect(nearestScrollParent(leaf, styleOf)).toBe(nodes[2] as FakeNode);
  });

  test("the window when no ancestor scrolls", () => {
    const { leaf, styleOf } = chain(
      { overflowY: "visible", scrollHeight: 2000, clientHeight: 500 },
      { overflowY: "hidden", scrollHeight: 2000, clientHeight: 500 },
    );
    expect(nearestScrollParent(leaf, styleOf)).toBeNull();
    expect(nearestScrollParent(null, styleOf)).toBeNull();
  });
});

const msg = (id: string, role: "user" | "assistant", text: string) => ({
  id,
  role,
  text,
  citations: [],
  noteId: null,
  createdAt: "2026-12-14T10:00:00Z",
});
const thread = (messages: ReturnType<typeof msg>[], id = "t1"): Thread => ({
  id,
  title: "q",
  workflow: "ask",
  subjects: [{ type: "tool", id: "pi" }],
  messages,
  job: null,
});
const q1 = msg("m1", "user", "Why is x = 2?");
const a1 = msg("m2", "assistant", "Because …");
const q2 = msg("m3", "user", "And x = 3?");

describe("threadFollowKeys (what the three boxes pass the hook)", () => {
  const keys = (o: Partial<Parameters<typeof threadFollowKeys>[0]>) =>
    threadFollowKeys({ thread: null, thinking: false, preview: null, failure: null, ...o });

  test("no conversation: no keys", () => {
    expect(keys({})).toEqual({
      scope: undefined,
      sentKey: undefined,
      contentKey: undefined,
      awaitingReply: false,
    });
  });

  test("her question changes sentKey; the tutor's answer only contentKey", () => {
    const before = keys({ thread: thread([q1, a1]) });
    const after = keys({ thread: thread([q1, a1, q2]), thinking: true });
    expect(after.sentKey).not.toBe(before.sentKey);
    const answered = keys({ thread: thread([q1, a1, q2, msg("m4", "assistant", "So …")]) });
    expect(answered.sentKey).toBe(after.sentKey);
    expect(answered.contentKey).not.toBe(after.contentKey);
  });

  test("a growing streamed answer changes contentKey", () => {
    const t = thread([q1]);
    const a = keys({ thread: t, thinking: true, preview: { answer: "Be" } });
    const b = keys({ thread: t, thinking: true, preview: { answer: "Because x" } });
    expect(b.contentKey).not.toBe(a.contentKey);
    expect(b.sentKey).toBe(a.sentKey);
  });

  test("a failure shown at the end changes contentKey", () => {
    const t = thread([q1]);
    expect(keys({ thread: t, failure: { kind: "http", text: "x" } }).contentKey).not.toBe(
      keys({ thread: t }).contentKey,
    );
  });

  test("the conversation's id is its scope; awaitingReply while the tutor answers", () => {
    const k = keys({ thread: thread([q1], "t9"), thinking: true });
    expect(k.scope).toBe("t9");
    expect(k.awaitingReply).toBe(true);
    expect(keys({ thread: thread([q1, a1]) }).awaitingReply).toBe(false);
  });
});
