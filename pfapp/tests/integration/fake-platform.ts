import { createHash, randomBytes } from "node:crypto";
import { cpSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

/**
 * A fake PrimeForge platform service for the AI integration tests, after MathTestBuddy's
 * tests/integration/fake-platform.ts. A real HTTP server with the app-facing routes of
 * platform-service/src/api.ts and their shapes: POST /ai/mcp, GET /ai/platform, GET /ai/engines,
 * GET /ai/roles, POST /ai/jobs, GET /ai/jobs/:id (with `ranOn` once the job has started),
 * POST /ai/jobs/:id/cancel — each bearer-checked with the app's
 * platform secret, each refusal with the platform's status and code (400 for a bad segment or
 * runtime, 409 mcp_registration_required before the MCP secret is registered).
 *
 * Behind each submitted job runs a scripted agent for its workflow: it connects to the app's MCP
 * endpoint as the platform points an engine at it (Streamable HTTP,
 * http://127.0.0.1:<appPort><jobPathPrefix><segment>, Authorization: Bearer <registered secret>),
 * calls mv_get_task with the ticket from its instruction, then does what its script says; the
 * platform job then completes. Unlike MTB's, `call` does not throw on a tool error: the
 * anti-leak tests need to see refusals, so every call's result is returned and recorded.
 *
 * Switches (fake.sim):
 *   hold: Set of workflows   the agent waits until release(workflow); the job stays running
 *   notFound: Set of job ids GET/cancel answer 404 (the platform lost the job)
 * requireRegistration() makes the next submit fail 409 mcp_registration_required.
 * refuseEngines(code) makes the next submit fail as the platform does when no engine this app may
 * use can run (PFD platform-service api.ts: 403 engine_not_granted, 503 engine_unavailable).
 * refuseRole(code, reason?) makes the next submit fail as a PrimeForge with AI roles refuses a
 * role-routed job (ai-routing.ts: 503 ai_unavailable noAi | codexNotGranted | …, 503
 * ai_not_configured [codexOnly]).
 *
 * AI roles (PFD 1.60): `roles` is GET /ai/roles' answer (null: a PrimeForge before roles, 404, and
 * no "ai-roles" feature); `ranOn` is what a started job reports it ran on.
 *
 * Add-ons (fake.addons; PFD platform-service/src/addons/routes.ts): GET /addons/v1 (ETag,
 * If-None-Match → 304), GET /addons/v1/installed, POST /addons/v1/<id>/{install,update,get}. Off by
 * default (supported: false → 404, as a desktop older than 1.45 answers). One offer, this app's
 * content pack, plus another app's row and another add-on of this app, both of which the app must
 * drop. An install answers 202 and stays
 * "installing" until finishInstall(), which copies the offer's payload to
 * <addonsDir>/content/<version>/payload (PFD app-installer's layout). `refuse` answers the next
 * install / update with the given status and body, once.
 */

interface Manifest {
  ai: {
    mcp: { path: string; jobPathPrefix: string };
    workflows: { id: string; maxRuntimeSeconds: number; tools: { allow: string[] } }[];
  };
}
export const PYTHON_MANIFEST = JSON.parse(
  readFileSync(path.join(import.meta.dir, "../../targets/python/manifest.json"), "utf8"),
) as Manifest;

const JOB_PATH_SEGMENT = /^[A-Za-z0-9_-]{22,128}$/;
const MIN_MCP_SECRET_LENGTH = 64;
const MIN_RUNTIME_SECONDS = 30;
const TERMINAL = new Set(["completed", "failed", "cancelled", "timed_out"]);

// biome-ignore lint/suspicious/noExplicitAny: tool results and tasks are free-form JSON from the app
export type Json = any;

export interface ToolCall {
  tool: string;
  args: Record<string, unknown>;
  isError: boolean;
  text: string;
}

export const textOf = (r: Json): string =>
  (r?.content ?? [])
    .filter((c: { type: string }) => c.type === "text")
    .map((c: { text: string }) => c.text)
    .join("\n");

export interface FakeJob {
  id: string;
  workflow: string;
  instruction: string;
  segment: string | null;
  engines: unknown;
  status: string;
  held: boolean;
  calls: ToolCall[];
  /** The platform's errorCode on the terminal view (set by finish). */
  errorCode?: string;
}

export type Call = (tool: string, args?: Record<string, unknown>) => Promise<ToolCall>;
export type Agent = (a: {
  task: Json;
  call: Call;
  /** call with the job's ticket added (for get_task / submit_answer). */
  callT: Call;
  job: FakeJob;
}) => Promise<unknown>;

/** A well-behaved tutor: cites the subject, never writes code out. */
const goodAnswer: Agent = async ({ task, callT }) => {
  const s = task.subjects?.[0];
  return callT("mv_submit_answer", {
    text: "Think about the order the operations happen in, and which kind of division keeps the fraction.",
    citations: s?.libraryId ? [s.libraryId] : [],
    revealsAnswer: false,
  });
};

export const DEFAULT_AGENTS: Readonly<Record<string, Agent>> = Object.freeze({
  ask: goodAnswer,
  hint: goodAnswer,
  library: goodAnswer,
});

export interface FakeAddons {
  supported: boolean;
  offline: boolean;
  /** The store's offer of this app's content pack; null: not in the store. */
  offer: { addonId: string; version: string; payload: string; title: string } | null;
  owned: boolean;
  installed: { version: string; path: string } | null;
  installing: { version: string } | null;
  refuse: { status: number; body: unknown } | null;
  /** Where finishInstall puts the payload (the app's PRIMEFORGE_ADDONS_DIR). */
  addonsDir: string | null;
  gets: number;
  lists: number;
  /** How many GET /addons/v1/installed were asked; the call numbers (1-based) in failInstalled get a 500. */
  installedCalls: number;
  failInstalled: Set<number>;
}

export interface FakePlatform {
  secret: string;
  url: string;
  appPort: number;
  mcpSecret: string | null;
  agents: Record<string, Agent>;
  sim: { hold: Set<string>; notFound: Set<string> };
  jobs: Map<string, FakeJob>;
  submits: { workflow: string; maxRuntimeSeconds: unknown; engines: unknown; segment: unknown }[];
  registrations: number;
  cancels: string[];
  errors: { jobId: string; error: string }[];
  requireRegistration(): void;
  refuseEngines(code: "engine_not_granted" | "engine_unavailable"): void;
  refuseRole(code: "ai_unavailable" | "ai_not_configured" | "ai_restricted", reason?: string): void;
  roles: Json | null;
  ranOn: { vendorName: string; modelName: string; protocol: string };
  release(workflow: string): void;
  addons: FakeAddons;
  /** The running install lands: the payload is copied into addonsDir and reported installed. */
  finishInstall(): void;
  /** End a job on the platform side (the agent's run is over, with or without an answer). */
  finish(id: string, status: string, errorCode?: string): void;
  idle(): Promise<void>;
  close(): Promise<void>;
}

export interface FakePlatformOptions {
  appPort: number;
  agents?: Partial<Record<string, Agent>>;
  manifest?: Manifest;
}

export async function startFakePlatform(opts: FakePlatformOptions): Promise<FakePlatform> {
  const manifest = opts.manifest ?? PYTHON_MANIFEST;
  const secret = randomBytes(32).toString("hex");
  let jobN = 0;
  let mustRegister = false;
  let engineRefusal: "engine_not_granted" | "engine_unavailable" | null = null;
  let roleRefusal: { code: string; reason?: string } | null = null;
  const running = new Set<Promise<void>>();

  const fake: FakePlatform = {
    secret,
    url: "",
    appPort: opts.appPort,
    mcpSecret: null,
    agents: { ...DEFAULT_AGENTS, ...(opts.agents as Record<string, Agent>) },
    sim: { hold: new Set(), notFound: new Set() },
    jobs: new Map(),
    submits: [],
    registrations: 0,
    cancels: [],
    errors: [],
    requireRegistration() {
      mustRegister = true;
    },
    refuseEngines(code) {
      engineRefusal = code;
    },
    refuseRole(code, reason) {
      roleRefusal = { code, ...(reason ? { reason } : {}) };
    },
    // PFD 1.60.2 api.ts rolesView: the default plan has Claude as every role
    roles: {
      roles: [
        { role: "primary", ready: true, vendorName: "Claude", modelName: "fake-model" },
        {
          role: "checker",
          ready: false,
          reasonKey: "ai.role.noAi",
          vendorName: null,
          modelName: null,
        },
      ],
      vision: { ready: true, vendorName: "Claude", modelName: "fake-model" },
    },
    ranOn: { vendorName: "Claude", modelName: "fake-model", protocol: "anthropic" },
    addons: {
      supported: false,
      offline: false,
      offer: null,
      owned: true,
      installed: null,
      installing: null,
      refuse: null,
      addonsDir: null,
      gets: 0,
      lists: 0,
      installedCalls: 0,
      failInstalled: new Set(),
    },
    finishInstall() {
      const a = fake.addons;
      if (!a.installing || !a.offer || !a.addonsDir) throw new Error("nothing to finish");
      const dir = path.join(a.addonsDir, "content", a.installing.version, "payload");
      cpSync(a.offer.payload, dir, { recursive: true });
      a.installed = { version: a.installing.version, path: dir };
      a.installing = null;
    },
    release(workflow) {
      fake.sim.hold.delete(workflow);
      for (const j of fake.jobs.values()) {
        if (j.workflow === workflow && j.held) {
          j.held = false;
          start(j);
        }
      }
    },
    finish(id, status, errorCode) {
      const j = fake.jobs.get(id);
      if (j && !TERMINAL.has(j.status)) {
        j.status = status;
        if (errorCode) j.errorCode = errorCode;
      }
    },
    async idle() {
      while (running.size) await Promise.allSettled([...running]);
    },
    close: async () => {},
  };

  async function runAgent(j: FakeJob) {
    const agent = fake.agents[j.workflow];
    const ticket = /Ticket: ([A-Za-z0-9_-]+)/.exec(j.instruction)?.[1];
    if (!agent || !ticket) throw new Error(`no agent or ticket for workflow ${j.workflow}`);
    const url = new URL(
      `http://127.0.0.1:${fake.appPort}${j.segment ? `${manifest.ai.mcp.jobPathPrefix}${j.segment}` : manifest.ai.mcp.path}`,
    );
    const client = new Client({ name: "fake-agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { authorization: `Bearer ${fake.mcpSecret}` } },
    });
    await client.connect(transport);
    try {
      const call: Call = async (tool, args = {}) => {
        const r = await client.callTool({ name: tool, arguments: args });
        const c: ToolCall = { tool, args, isError: r.isError === true, text: textOf(r) };
        j.calls.push(c);
        return c;
      };
      const callT: Call = (tool, args = {}) => call(tool, { ticket, ...args });
      const got = await callT("mv_get_task");
      if (got.isError) throw new Error(`mv_get_task refused: ${got.text}`);
      await agent({ task: JSON.parse(got.text), call, callT, job: j });
    } finally {
      await client.close().catch(() => {});
    }
  }

  function start(j: FakeJob) {
    if (fake.sim.hold.has(j.workflow)) {
      j.held = true;
      return;
    }
    const p = (async () => {
      await new Promise((r) => setImmediate(r));
      if (TERMINAL.has(j.status)) return;
      j.status = "running";
      try {
        await runAgent(j);
      } catch (e) {
        fake.errors.push({ jobId: j.id, error: String((e as Error)?.message ?? e) });
      }
      // the agent's run is over: with or without an answer, the platform job completes
      if (!TERMINAL.has(j.status)) j.status = "completed";
    })();
    running.add(p);
    void p.finally(() => running.delete(p));
  }

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  async function readBody(req: IncomingMessage): Promise<Json> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return null;
    }
  }

  function addonRows() {
    const a = fake.addons;
    const o = a.offer;
    const rows: Json[] = [
      {
        addonId: "app.primeforge.someoneelse/content",
        kind: "content",
        title: "Not this app's",
        owned: true,
        state: "owned",
      },
    ];
    if (o) {
      // another add-on of this same app, listed first: the app shows its content pack only
      rows.push({
        addonId: o.addonId.replace(/\/content$/, "/extra"),
        kind: "extra",
        title: "Another add-on of this app",
        owned: true,
        state: "owned",
      });
      const state = a.installing
        ? "installing"
        : a.installed
          ? a.installed.version === o.version
            ? "installed"
            : "update"
          : a.owned
            ? "owned"
            : "available";
      rows.push({
        addonId: o.addonId,
        kind: "content",
        title: o.title,
        summary: "The tools and programs.",
        summaryZh: "工具与程序。",
        price: a.owned ? null : { display: "£1.99", free: false },
        owned: a.owned,
        latestVersion: o.version,
        installedVersion: a.installed?.version ?? null,
        updateAvailable: state === "update",
        state,
        ...(a.installing && { progress: { receivedBytes: 40, totalBytes: 100 } }),
        productId: "prod-content",
      });
    }
    return rows;
  }

  async function addonsRoute(req: IncomingMessage, res: ServerResponse, url: URL) {
    const a = fake.addons;
    if (!a.supported) return json(res, 404, { error: "not found" });
    if (url.pathname === "/addons/v1" && req.method === "GET") {
      a.lists++;
      const body = { offline: a.offline, addons: addonRows() };
      const etag = `"${createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16)}"`;
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, { etag });
        return res.end();
      }
      res.writeHead(200, { "content-type": "application/json", etag, "cache-control": "no-store" });
      return res.end(JSON.stringify(body));
    }
    if (url.pathname === "/addons/v1/installed" && req.method === "GET") {
      a.installedCalls++;
      if (a.failInstalled.has(a.installedCalls)) return json(res, 500, { error: "internal" });
      const rows =
        a.installed && a.offer
          ? [{ addonId: a.offer.addonId, kind: "content", ...a.installed }]
          : [];
      return json(res, 200, { addons: rows });
    }
    const m = /^\/addons\/v1\/([^/]+)\/(install|update|get)$/.exec(url.pathname);
    if (m && req.method === "POST") {
      const id = decodeURIComponent(m[1] as string);
      if (!a.offer || id !== a.offer.addonId) return json(res, 404, { error: "not_found" });
      if (m[2] === "get") {
        a.gets++;
        return json(res, 202, { opened: true });
      }
      if (a.refuse) {
        const r = a.refuse;
        a.refuse = null;
        return json(res, r.status, r.body);
      }
      if (a.offline) return json(res, 503, { error: "offline" });
      if (!a.owned) return json(res, 409, { action: "get", productId: "prod-content" });
      if (a.installing) return json(res, 202, { state: "installing" });
      if (a.installed?.version === a.offer.version) return json(res, 200, { state: "installed" });
      a.installing = { version: a.offer.version };
      return json(res, 202, { state: "installing" });
    }
    return json(res, 404, { error: "not found" });
  }

  async function submit(req: IncomingMessage, res: ServerResponse) {
    const body = await readBody(req);
    const workflow = typeof body?.workflow === "string" ? body.workflow : "";
    const instruction = typeof body?.instruction === "string" ? body.instruction : "";
    if (!workflow || !instruction) {
      return json(res, 400, { error: "workflow and instruction are required" });
    }
    const declared = manifest.ai.workflows.find((w) => w.id === workflow);
    if (!declared) return json(res, 400, { error: "unknown workflow", code: "unknown_workflow" });
    const segment = body.mcpPathSegment;
    if (segment !== undefined && (typeof segment !== "string" || !JOB_PATH_SEGMENT.test(segment))) {
      return json(res, 400, {
        error: "mcpPathSegment must be 22–128 characters of A–Z a–z 0–9 _ -",
      });
    }
    const rt = body.maxRuntimeSeconds;
    if (
      rt !== undefined &&
      (typeof rt !== "number" ||
        !Number.isInteger(rt) ||
        rt < MIN_RUNTIME_SECONDS ||
        rt > declared.maxRuntimeSeconds)
    ) {
      return json(res, 400, { error: "maxRuntimeSeconds out of range" });
    }
    if (mustRegister || !fake.mcpSecret) {
      mustRegister = false;
      fake.mcpSecret = null;
      return json(res, 409, {
        error: "register this app's MCP secret first",
        code: "mcp_registration_required",
      });
    }
    if (engineRefusal) {
      const code = engineRefusal;
      engineRefusal = null;
      return json(res, code === "engine_not_granted" ? 403 : 503, { error: code, code });
    }
    if (roleRefusal) {
      const r = roleRefusal;
      roleRefusal = null;
      return json(res, 503, {
        error: "refused",
        code: r.code,
        ...(r.reason ? { reason: r.reason, role: "primary" } : {}),
      });
    }
    const id = `job-${++jobN}`;
    const j: FakeJob = {
      id,
      workflow,
      instruction,
      segment: typeof segment === "string" ? segment : null,
      engines: body.engines,
      status: "queued",
      held: false,
      calls: [],
    };
    fake.jobs.set(id, j);
    fake.submits.push({ workflow, maxRuntimeSeconds: rt, engines: body.engines, segment });
    const first = Array.isArray(body.engines) ? body.engines[0] : null;
    json(res, 202, {
      jobId: id,
      applied: { engine: { engine: first?.engine ?? "claude", model: "fake-model" } },
    });
    start(j);
  }

  const server = createServer((req, res) => {
    void (async () => {
      if (req.headers.authorization !== `Bearer ${secret}`) {
        return json(res, 401, { error: "unauthorised" });
      }
      const url = new URL(req.url ?? "/", "http://x");
      const m = /^\/ai\/jobs\/([^/]+)(\/cancel)?$/.exec(url.pathname);
      if (url.pathname === "/ai/mcp" && req.method === "POST") {
        const body = await readBody(req);
        const s = typeof body?.secret === "string" ? body.secret : "";
        if (s.length < MIN_MCP_SECRET_LENGTH) return json(res, 400, { error: "short secret" });
        fake.mcpSecret = s;
        fake.registrations++;
        return json(res, 200, { ok: true });
      }
      if (url.pathname === "/ai/platform" && req.method === "GET") {
        const features = ["job-mcp-path", "job-cancel", "engine-choice"];
        return json(res, 200, { features: fake.roles ? [...features, "ai-roles"] : features });
      }
      if (url.pathname === "/ai/roles" && req.method === "GET") {
        return fake.roles ? json(res, 200, fake.roles) : json(res, 404, { error: "not found" });
      }
      if (url.pathname === "/ai/engines" && req.method === "GET") {
        return json(res, 200, {
          engines: [
            { engine: "claude", supported: true, granted: true, usable: true, models: [] },
            { engine: "codex", supported: true, granted: false, usable: false, models: [] },
          ],
        });
      }
      if (url.pathname === "/ai/jobs" && req.method === "POST") return submit(req, res);
      if (url.pathname.startsWith("/addons/")) return addonsRoute(req, res, url);
      if (m) {
        const id = decodeURIComponent(m[1] as string);
        const j = fake.jobs.get(id);
        if (!j || fake.sim.notFound.has(id)) return json(res, 404, { error: "not found" });
        if (m[2] && req.method === "POST") {
          fake.cancels.push(id);
          if (!TERMINAL.has(j.status)) j.status = "cancelled";
          return json(res, 200, { status: j.status });
        }
        if (req.method === "GET") {
          const started = j.status !== "queued";
          return json(res, 200, {
            status: j.status,
            engine: "claude",
            ...(started && fake.roles ? { ranOn: fake.ranOn } : {}),
            ...(j.errorCode ? { errorCode: j.errorCode } : {}),
          });
        }
      }
      return json(res, 404, { error: "not found" });
    })().catch(() => json(res, 500, { error: "internal" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () =>
    new Promise<void>((r) => {
      server.closeAllConnections?.();
      server.close(() => r());
    });
  return fake;
}
