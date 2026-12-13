import { afterEach, describe, expect, test } from "bun:test";
import { GET as getJob } from "../../app/src/app/api/jobs/[id]/route";
import { POST as postThread } from "../../app/src/app/api/threads/route";
import type { PlatformClient } from "../../app/src/lib/agent/platform/client";
import { clearPreviews, type SseFrame } from "../../app/src/lib/ai/job-stream";
import { migrationsDir } from "../../app/src/lib/db/open";
import { CSRF_HEADER } from "../../app/src/lib/http/guard";
import { type AppContext, createAppContext, setAppContext } from "../../app/src/lib/server/context";
import { tmp } from "../helpers/content-fixtures";

/**
 * Job streaming through the app's own routes: POST /api/threads submits a library job (no content
 * pack needed), GET /api/jobs/:id carries the preview while the stub platform's stream is held
 * open. The stub is a PlatformClient with scripted frames; the real fake platform is for the
 * agent tests (threads.test.ts), where the polling stays exactly as it was.
 */

const MIGRATIONS = migrationsDir(`${import.meta.dir}/../..`);
let ctx: AppContext | null = null;
afterEach(() => {
  setAppContext(null);
  ctx?.close();
  ctx = null;
  clearPreviews();
});

interface Stub {
  platform: PlatformClient;
  opened: () => number;
  release: () => void;
  platformReads: () => number;
}

function stub({ stream }: { stream: boolean }): Stub {
  let opened = 0;
  let reads = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const frames: SseFrame[] = [
    { event: "status", data: { status: "running" } },
    {
      event: "tool",
      data: { call: "c0", tool: "mv_get_task", state: "started", input: { ticket: "T-SECRET" } },
    },
    {
      event: "input",
      data: {
        call: "c1",
        tool: "mv_submit_answer",
        json: '{"ticket":"T-SECRET","text":"Fourier series add',
      },
    },
  ];
  const platform: PlatformClient = {
    async registerMcp() {
      return {};
    },
    async submitJob() {
      return { jobId: "plat-1", platformJobId: "plat-1", engine: "claude", model: "m" };
    },
    async getJob() {
      reads++;
      return { status: "running" };
    },
    async cancelJob() {
      return {};
    },
    async platform() {
      return stream ? { features: ["job-stream", "roles"] } : { features: ["roles"] };
    },
    streamJob() {
      opened++;
      return (async function* () {
        yield* frames;
        await gate;
        yield { event: "end", data: { status: "completed" } };
      })();
    },
  };
  return { platform, opened: () => opened, release: () => release(), platformReads: () => reads };
}

async function start(target: "math" | "python", platform: PlatformClient) {
  ctx = await createAppContext(
    { PRIMEFORGE_DATA_DIR: tmp("stream-data"), MATHVIZ_TARGET: target, PRIMEFORGE_PORT: "26999" },
    { migrationsDir: MIGRATIONS, platform, log: () => {} },
  );
  setAppContext(ctx);
}

function req(method: string, path: string, body?: unknown) {
  const c = ctx as AppContext;
  const headers: Record<string, string> = {
    host: `127.0.0.1:${c.port}`,
    "sec-fetch-site": "same-origin",
  };
  if (method !== "GET") headers[CSRF_HEADER] = c.csrfToken;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request(`http://127.0.0.1:${c.port}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const json = async (r: Response) => JSON.parse(await r.text());
const ask = async () => {
  const r = await postThread(
    req("POST", "/api/threads", {
      subjects: [{ type: "library", id: "all" }],
      message: "why?",
      workflow: "library",
    }),
  );
  const body = await json(r);
  return body;
};
const read = async (id: string) =>
  json(await getJob(req("GET", `/api/jobs/${id}`), { params: Promise.resolve({ id }) }));
async function until<T>(f: () => Promise<T>, ok: (v: T) => boolean) {
  let v = await f();
  for (let i = 0; i < 100 && !ok(v); i++) {
    await Bun.sleep(10);
    v = await f();
  }
  return v;
}

describe("job streaming through the routes", () => {
  test("math library: the answer is previewed, nothing else of the call is; gone after the end", async () => {
    const s = stub({ stream: true });
    await start("math", s.platform);
    const a = await ask();
    expect(a.streaming).toBe(true);
    const live = await until(
      () => read(a.jobId),
      (j) => !!j.preview?.answer,
    );
    expect(live.status).toBe("running");
    expect(live.preview.answer).toBe("Fourier series add");
    expect(live.preview.step).toEqual({ tool: "mv_get_task", state: "started" });
    expect(JSON.stringify(live)).not.toContain("T-SECRET");
    // N page polls inside 1.5 s cause exactly one platform read
    const before = s.platformReads();
    for (let i = 0; i < 10; i++) await read(a.jobId);
    expect(s.platformReads() - before).toBeLessThanOrEqual(1);
    expect(s.platformReads()).toBe(1);
    s.release();
    await Bun.sleep(50);
    // the stream ended but the job still reads open: the last preview stays (no flash)
    expect((await read(a.jobId)).preview?.answer).toBe("Fourier series add");
  });

  test("python library: step only, no answer text (leakCheck can refuse it)", async () => {
    const s = stub({ stream: true });
    await start("python", s.platform);
    const a = await ask();
    expect(a.streaming).toBe(true);
    const live = await until(
      () => read(a.jobId),
      (j) => !!j.preview?.step,
    );
    expect(live.preview.answer).toBeUndefined();
    expect(JSON.stringify(live)).not.toContain("Fourier");
    expect(JSON.stringify(live)).not.toContain("T-SECRET");
    s.release();
  });

  test("no job-stream feature: no stream opened, no streaming flag, no preview, polling as before", async () => {
    const s = stub({ stream: false });
    await start("math", s.platform);
    const a = await ask();
    expect(a.streaming).toBeUndefined();
    const j = await read(a.jobId);
    expect(j.preview).toBeUndefined();
    expect(j.status).toBe("running");
    expect(s.opened()).toBe(0);
    expect(s.platformReads()).toBeGreaterThan(0);
  });
});
