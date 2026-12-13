import { describe, expect, test } from "bun:test";
import { createPlatformClient } from "../../app/src/lib/agent/platform/client";
import {
  applyFrame,
  clearPreviews,
  dropPreview,
  followJob,
  parseSse,
  partialJsonString,
  peekPreview,
  previewKindFor,
  type SseFrame,
  shouldPollPlatform,
  startPreview,
  supportsStream,
} from "../../app/src/lib/ai/job-stream";
import { loadTarget } from "../../app/src/lib/target";

/** PrimeForge 1.96 job streaming: the SSE parser, partialJsonString, the preview and its follower. */

async function* chunks(...parts: string[]) {
  for (const p of parts) yield p;
}
const collect = async (it: AsyncIterable<SseFrame>) => {
  const out: SseFrame[] = [];
  for await (const f of it) out.push(f);
  return out;
};

describe("partialJsonString", () => {
  const cases: [string, string, string | null][] = [
    ['{"ticket":"t","answer":"Hel', "answer", "Hel"],
    ['{"answer":"a\\nb', "answer", "a\nb"],
    ['{"answer":"caf\\u00e9', "answer", "café"],
    ['{"answer":"x\\u00', "answer", "x"],
    ['{"answer":"x\\', "answer", "x"],
    ['{"note":"\\"answer\\": \\"no\\"","answer":"yes"}', "answer", "yes"],
    ['{"meta":{"answer":"no"},"answer":"ye', "answer", "ye"],
    ['{"ticket":"t"', "answer", null],
    ['{"answer":12', "answer", null],
    ["", "answer", null],
    ['{"answer":"\\ud83d\\ude00!', "answer", "😀!"],
    ['{"answer":"\\ud83d', "answer", ""],
    ['{"list":["a","answer"],"answer":"z', "answer", "z"],
    ['{"n":12,"ok":true,"answer":"q', "answer", "q"],
    ['{"ans', "answer", null],
  ];
  for (const [json, field, want] of cases) {
    test(JSON.stringify(json), () => expect(partialJsonString(json, field)).toBe(want));
  }
});

describe("parseSse", () => {
  test("a recorded sequence: comment, ids, multi-line data, split chunks, CRLF", async () => {
    const wire =
      ': keep-alive\n\nevent: status\ndata: {"status":"running"}\n\n' +
      'id: 1.1\nevent: input\ndata: {"call":"c0",\ndata: "tool":"mv_submit_answer","json":"{}"}\n\n' +
      'event: end\r\ndata: {"status":"completed"}\r\n\r\n';
    const cut = [wire.slice(0, 40), wire.slice(40, 130), wire.slice(130)];
    const frames = await collect(parseSse(chunks(...cut)));
    expect(frames).toEqual([
      { event: "status", data: { status: "running" } },
      {
        event: "input",
        id: "1.1",
        data: { call: "c0", tool: "mv_submit_answer", json: "{}" },
      },
      { event: "end", data: { status: "completed" } },
    ]);
  });

  test("bytes decode across a multi-byte split", async () => {
    const bytes = new TextEncoder().encode('event: text\ndata: {"text":"数学"}\n\n');
    const frames = await collect(
      parseSse(
        (async function* () {
          yield bytes.slice(0, 30);
          yield bytes.slice(30);
        })(),
      ),
    );
    expect(frames[0]?.data).toEqual({ text: "数学" });
  });
});

const frame = (event: string, data: unknown, id?: string): SseFrame => ({
  event,
  data,
  ...(id ? { id } : {}),
});
const entry = () => ({ preview: {}, calls: new Map<string, string>() }) as never;

describe("the preview over a recorded sequence", () => {
  test("input pieces grow the answer; ticket and citations never appear", () => {
    const e = entry();
    const pieces = [
      '{"tick',
      'et":"SECRET-TICKET","text":"Hel',
      "lo\\n",
      'there","citations":["tool:x"]}',
    ];
    const seen: (string | undefined)[] = [];
    for (const json of pieces) {
      applyFrame(e, "answer", frame("input", { call: "c0", tool: "mv_submit_answer", json }));
      seen.push((e as { preview: { answer?: string } }).preview.answer);
    }
    expect(seen).toEqual([undefined, "Hel", "Hello\n", "Hello\nthere"]);
    expect(JSON.stringify((e as { preview: unknown }).preview)).not.toContain("SECRET-TICKET");
    expect(JSON.stringify((e as { preview: unknown }).preview)).not.toContain("tool:x");
  });

  test("tool started with input replaces the answer; other arguments stay out", () => {
    const e = entry();
    applyFrame(
      e,
      "answer",
      frame("input", { call: "c0", tool: "mv_submit_answer", json: '{"text":"par' }),
    );
    applyFrame(
      e,
      "answer",
      frame("tool", {
        call: "c0",
        tool: "mv_submit_answer",
        state: "started",
        input: { ticket: "SECRET-TICKET", text: "The whole answer.", citations: ["a"] },
      }),
    );
    const p = (e as { preview: { answer?: string; step?: unknown } }).preview;
    expect(p.answer).toBe("The whole answer.");
    expect(p.step).toEqual({ tool: "mv_submit_answer", state: "started" });
    expect(JSON.stringify(p)).not.toContain("SECRET-TICKET");
  });

  test("another tool's frames (tool: null) and text, message, status frames change nothing", () => {
    const e = entry();
    applyFrame(e, "answer", frame("tool", { call: "c1", tool: null, state: "started" }));
    applyFrame(e, "answer", frame("input", { call: "c1", tool: null, json: '{"text":"nope"}' }));
    applyFrame(e, "answer", frame("text", { message: 0, text: "I will read the task" }));
    applyFrame(e, "answer", frame("message", { message: 0, text: "I will read the task." }));
    applyFrame(e, "answer", frame("status", { status: "running" }));
    expect((e as { preview: unknown }).preview).toEqual({});
  });

  test("own read tools show a step", () => {
    const e = entry();
    applyFrame(e, "answer", frame("tool", { call: "c0", tool: "mv_read_item", state: "started" }));
    expect((e as { preview: unknown }).preview).toEqual({
      step: { tool: "mv_read_item", state: "started" },
    });
  });

  test("a step-only workflow never has an answer", () => {
    const e = entry();
    applyFrame(
      e,
      "step",
      frame("input", { call: "c0", tool: "mv_submit_answer", json: '{"text":"leak' }),
    );
    applyFrame(
      e,
      "step",
      frame("tool", {
        call: "c0",
        tool: "mv_submit_answer",
        state: "started",
        input: { text: "leak" },
      }),
    );
    expect((e as { preview: unknown }).preview).toEqual({
      step: { tool: "mv_submit_answer", state: "started" },
    });
  });
});

describe("the check rule, per target and workflow", () => {
  test("python (programs and blanks: leakCheck can refuse): step only, every workflow", () => {
    const py = loadTarget("python");
    for (const w of ["ask", "hint", "library"] as const) expect(previewKindFor(py, w)).toBe("step");
  });
  test("math, chess, crypto (no hidden code): ask and library show the answer", () => {
    for (const id of ["math", "chess", "crypto"] as const) {
      const t = loadTarget(id);
      expect(previewKindFor(t, "ask")).toBe("answer");
      expect(previewKindFor(t, "library")).toBe("answer");
    }
  });
});

const FEATURES = { features: ["job-stream"] };
function fakePlatform(
  streams: ((last?: string) => AsyncGenerator<SseFrame>)[],
  features: unknown = FEATURES,
) {
  const lastIds: (string | undefined)[] = [];
  let opened = 0;
  return {
    lastIds,
    get opened() {
      return opened;
    },
    async platform() {
      return features;
    },
    streamJob(_id: string, o: { lastEventId?: string }) {
      lastIds.push(o.lastEventId);
      const make = streams[Math.min(opened, streams.length - 1)] as (
        l?: string,
      ) => AsyncGenerator<SseFrame>;
      opened++;
      return make(o.lastEventId);
    },
  };
}

describe("following a job", () => {
  test("no job-stream feature: no stream is opened and no preview exists", async () => {
    clearPreviews();
    for (const features of [{ features: ["roles"] }, null, {}]) {
      const p = fakePlatform([async function* () {}], features);
      expect(await startPreview(p, { id: "j1", platformJobId: "p1" }, "answer")).toBe(false);
      expect(p.opened).toBe(0);
      expect(peekPreview("j1")).toBeUndefined();
    }
    // an older client without streamJob at all
    expect(await supportsStream({ platform: async () => FEATURES })).toBe(false);
  });

  test("the preview lives while followed and survives `end` until dropped", async () => {
    clearPreviews();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const p = fakePlatform([
      async function* () {
        yield frame("status", { status: "running" }, "1.1");
        yield frame(
          "input",
          { call: "c0", tool: "mv_submit_answer", json: '{"ticket":"t","text":"Hi' },
          "1.2",
        );
        await gate;
        yield frame("end", { status: "completed" });
      },
    ]);
    expect(await startPreview(p, { id: "j2", platformJobId: "p2" }, "answer")).toBe(true);
    expect(peekPreview("j2")).toBeDefined();
    for (let i = 0; i < 50 && !peekPreview("j2")?.answer; i++) await Bun.sleep(5);
    expect(peekPreview("j2")?.answer).toBe("Hi");
    release();
    await Bun.sleep(50);
    // after `end` the last preview stays until the job reads closed (no flash back to "Thinking")
    expect(peekPreview("j2")?.answer).toBe("Hi");
    dropPreview("j2");
    expect(peekPreview("j2")).toBeUndefined();
  });

  test("a stream that drops before end is resumed once with Last-Event-ID, then left to polling", async () => {
    clearPreviews();
    const p = fakePlatform([
      async function* () {
        yield frame("input", { call: "c0", tool: "mv_submit_answer", json: '{"text":"ab' }, "1.7");
        throw new Error("connection reset");
      },
      async function* () {
        yield* [];
        throw new Error("still down");
      },
    ]);
    await followJob(p, { jobId: "j3", platformJobId: "p3", kind: "answer" });
    expect(p.lastIds).toEqual([undefined, "1.7"]);
    expect(peekPreview("j3")).toBeUndefined();
  });

  test("a break before any frame with an id replays from the start: the pieces are reset, not doubled", async () => {
    clearPreviews();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const piece = (json: string) => frame("input", { call: "c0", tool: "mv_submit_answer", json });
    const p = fakePlatform([
      async function* () {
        yield piece('{"text":"Hel');
        throw new Error("reset");
      },
      async function* () {
        yield piece('{"text":"Hel');
        yield piece("lo");
        await gate;
        yield frame("end", { status: "completed" });
      },
    ]);
    const done = followJob(p, { jobId: "jr", platformJobId: "pr", kind: "answer" });
    for (let i = 0; i < 50 && peekPreview("jr")?.answer !== "Hello"; i++) await Bun.sleep(5);
    expect(peekPreview("jr")?.answer).toBe("Hello");
    expect(p.lastIds).toEqual([undefined, undefined]);
    release();
    await done;
    clearPreviews();
  });

  test("a clean close without end is resumed once too, and a resume that reaches end finishes", async () => {
    clearPreviews();
    const p = fakePlatform([
      async function* () {
        yield frame("status", { status: "running" }, "1.1");
      },
      async function* () {
        yield frame("end", { status: "completed" });
      },
    ]);
    await followJob(p, { jobId: "j4", platformJobId: "p4", kind: "answer" });
    expect(p.lastIds).toEqual([undefined, "1.1"]);
  });
});

describe("the platform read throttle", () => {
  test("a live preview allows one platform read per 1.5 s; no preview always reads", async () => {
    clearPreviews();
    expect(shouldPollPlatform("none", 0)).toBe(true);
    expect(shouldPollPlatform("none", 1)).toBe(true);
    const p = fakePlatform([
      async function* () {
        yield* [];
        await Bun.sleep(200);
      },
    ]);
    await startPreview(p, { id: "jt", platformJobId: "pt" }, "answer");
    expect(shouldPollPlatform("jt", 1000)).toBe(true);
    expect(shouldPollPlatform("jt", 1300)).toBe(false);
    expect(shouldPollPlatform("jt", 2499)).toBe(false);
    expect(shouldPollPlatform("jt", 2500)).toBe(true);
    clearPreviews();
  });
});

describe("the platform client's streamJob", () => {
  test("sends the bearer, accept and Last-Event-ID, and parses the frames", async () => {
    let seen: { url: string; headers: Record<string, string> } | null = null;
    const body = new ReadableStream({
      start(c) {
        c.enqueue(
          new TextEncoder().encode(': keep-alive\n\nevent: end\ndata: {"status":"completed"}\n\n'),
        );
        c.close();
      },
    });
    const client = createPlatformClient({
      apiUrl: "http://127.0.0.1:1/",
      secret: "s3cret",
      fetch: async (url, init) => {
        seen = { url, headers: init.headers as Record<string, string> };
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
    });
    const frames = await collect(client.streamJob("job 1", { lastEventId: "1.4" }));
    expect(frames).toEqual([{ event: "end", data: { status: "completed" } }]);
    expect(seen as unknown).toEqual({
      url: "http://127.0.0.1:1/ai/jobs/job%201/stream",
      headers: {
        authorization: "Bearer s3cret",
        accept: "text/event-stream",
        "last-event-id": "1.4",
      },
    });
  });

  test("a refusal throws with the platform's code", async () => {
    const client = createPlatformClient({
      apiUrl: "http://127.0.0.1:1",
      secret: "s",
      fetch: async () => Response.json({ code: "too_many_streams" }, { status: 429 }),
    });
    await expect(collect(client.streamJob("j"))).rejects.toMatchObject({
      status: 429,
      code: "too_many_streams",
    });
  });
});
