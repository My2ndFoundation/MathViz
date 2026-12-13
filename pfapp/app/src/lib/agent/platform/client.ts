// Ported from MathTestBuddy trainer/src/lib/agent/platform/client.ts. Kept: PlatformError (status 0
// = no answer, code 'timeout' | 'network'; a refusal's `reason` and `role`), the bearer on every
// call, /ai/mcp registration, the one re-registration and retry when a submit is refused 409
// mcp_registration_required, getJob/cancelJob answering null on 404, /ai/engines, /ai/roles and
// /ai/platform answering null on an older platform. Dropped: the speech client (this app has no
// voice input), `checks` and supportsRoles (no workflow here is a checker), and — since AI roles —
// the engine preference: every workflow is `role: "primary"`, so the person's AI plan in
// PrimeForge picks the AI, and an `engines` list on POST /ai/jobs would bypass that plan.

/**
 * The PrimeForge platform API client: /ai/mcp, /ai/jobs (submit, read, cancel), /ai/engines,
 * /ai/roles, /ai/platform. Every call carries PRIMEFORGE_API_SECRET as a bearer. Never logs; errors
 * carry the HTTP status and the platform's `code` (and `reason`), never the secret.
 */

import { parseSse, type SseFrame } from "../../ai/job-stream";

export class PlatformError extends Error {
  override readonly name = "PlatformError";
  readonly status: number;
  readonly code: string | null;
  /**
   * A refusal's `reason`, bare (ai-roles): 503 ai_unavailable noAi | noVision | codexNotGranted |
   * webToolsUnsupported; 503 ai_not_configured codexOnly (only Codex is signed in).
   */
  readonly reason: string | null;
  /** The role a refusal names, when it does. */
  readonly role: string | null;
  constructor(
    message: string,
    {
      status,
      code,
      reason,
      role,
    }: { status?: number; code?: string | null; reason?: string | null; role?: string | null } = {},
  ) {
    super(message);
    this.status = status ?? 0;
    this.code = code ?? null;
    this.reason = reason ?? null;
    this.role = role ?? null;
  }
}

/** One role as GET /ai/roles reports it; `reason` is the platform's key without "ai.role.". */
export interface RoleState {
  ready: boolean;
  /** Why it is not ready: noAi, codexNotGranted, sameVendor, noVision, or an `ai.account.*` key. */
  reason?: string;
  vendorName: string | null;
  modelName: string | null;
}

export interface Roles {
  primary: RoleState;
  checker: RoleState;
  vision: RoleState;
}

export interface EngineChoice {
  engine: string;
  model?: string;
  effort?: string;
}

/** One entry of GET /ai/engines, as the platform reports it. */
export interface EngineInfo {
  engine?: unknown;
  granted?: unknown;
  usable?: unknown;
  [k: string]: unknown;
}

export interface SubmitSpec {
  workflow: string;
  instruction: string;
  mcpPathSegment?: string;
  maxRuntimeSeconds?: number;
  /**
   * An explicit engine preference. The app never sends one (ai-roles: a job without `engines` runs
   * on the AI the person's plan names for the workflow's role); kept for tests of the wire shape.
   */
  engines?: readonly EngineChoice[];
}

export interface SubmitReply {
  jobId: string;
  platformJobId: string;
  engine: string | null;
  model: string | null;
  applied: unknown;
}

/** What the app needs of the platform (the real client, or a test double). */
export interface PlatformClient {
  registerMcp(token: string): Promise<unknown>;
  submitJob(spec: SubmitSpec): Promise<{
    jobId?: unknown;
    platformJobId?: unknown;
    engine?: unknown;
    model?: unknown;
  }>;
  getJob(id: string): Promise<unknown>;
  cancelJob(id: string): Promise<unknown>;
  engines?(): Promise<unknown>;
  roles?(): Promise<Roles | null>;
  platform?(): Promise<unknown>;
  /** The job's frames as they are written (PrimeForge 1.96 "job-stream"); display only. */
  streamJob?(
    id: string,
    opts: { lastEventId?: string; signal?: AbortSignal },
  ): AsyncIterable<SseFrame>;
}

export interface PlatformClientConfig {
  apiUrl: string;
  secret: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  /**
   * Called (once) when a submit is refused 409 mcp_registration_required, before the one retry.
   * Default: register the last token given to registerMcp again (if any).
   */
  onReregister?: () => Promise<unknown>;
}

type Json = Record<string, unknown> | null;
const field = (j: unknown, k: string): unknown =>
  typeof j === "object" && j !== null ? (j as Record<string, unknown>)[k] : undefined;

export function createPlatformClient({
  apiUrl,
  secret,
  fetch: fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
  onReregister,
}: PlatformClientConfig) {
  const base = String(apiUrl ?? "").replace(/\/+$/, "");
  let lastToken: string | null = null;

  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    try {
      return await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${secret}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const name = (e as { name?: unknown } | null)?.name;
      const timedOut = name === "TimeoutError" || name === "AbortError";
      throw new PlatformError(
        `platform request ${method} ${path.split("/").slice(0, 3).join("/")} failed: ${String(name ?? "error")}`,
        { status: 0, code: timedOut ? "timeout" : "network" },
      );
    }
  }

  async function call(method: string, path: string, body?: unknown) {
    const res = await send(method, path, body);
    const json = (await res.json().catch(() => null)) as Json;
    return { status: res.status, ok: res.ok, json };
  }

  const refused = (what: string, r: { status: number; json: Json }) => {
    const code = field(r.json, "code");
    const reason = field(r.json, "reason");
    const role = field(r.json, "role");
    return new PlatformError(`the platform refused ${what}: ${r.status}`, {
      status: r.status,
      code: typeof code === "string" ? code : null,
      reason: typeof reason === "string" && reason ? reason : null,
      role: typeof role === "string" && role ? role : null,
    });
  };

  const jobPath = (id: string) => `/ai/jobs/${encodeURIComponent(String(id))}`;

  async function registerMcp(token: string): Promise<{ ok: true }> {
    const r = await call("POST", "/ai/mcp", { secret: token });
    if (!r.ok) throw refused("the MCP registration", r);
    lastToken = token;
    return { ok: true };
  }

  const reregister =
    onReregister ??
    (async () => {
      if (lastToken) await registerMcp(lastToken);
    });

  async function submitJob({
    workflow,
    instruction,
    mcpPathSegment,
    maxRuntimeSeconds,
    engines,
  }: SubmitSpec): Promise<SubmitReply> {
    const body: Record<string, unknown> = { workflow, instruction };
    if (mcpPathSegment !== undefined) body.mcpPathSegment = mcpPathSegment;
    if (maxRuntimeSeconds !== undefined) body.maxRuntimeSeconds = maxRuntimeSeconds;
    if (engines !== undefined) body.engines = engines;
    let r = await call("POST", "/ai/jobs", body);
    if (r.status === 409 && field(r.json, "code") === "mcp_registration_required") {
      let again = true;
      try {
        await reregister();
      } catch {
        again = false;
      }
      if (again) r = await call("POST", "/ai/jobs", body);
    }
    const jobId = field(r.json, "jobId");
    if (!r.ok || typeof jobId !== "string") throw refused("the job", r);
    const applied = field(r.json, "applied") ?? {};
    const engine = field(applied, "engine");
    const name = field(engine, "engine");
    const model = field(engine, "model");
    return {
      jobId,
      platformJobId: jobId,
      engine: typeof name === "string" ? name : null,
      model: typeof model === "string" ? model : null,
      applied,
    };
  }

  /** The job's public state; null when the platform does not know it (404). */
  async function getJob(id: string): Promise<unknown> {
    const r = await call("GET", jobPath(id));
    if (r.status === 404) return null;
    if (!r.ok) throw refused("the job read", r);
    return r.json;
  }

  /** The job's state after the cancel; null on 404. */
  async function cancelJob(id: string): Promise<unknown> {
    const r = await call("POST", `${jobPath(id)}/cancel`);
    if (r.status === 404) return null;
    if (!r.ok) throw refused("the cancel", r);
    return r.json;
  }

  /** The engine choices; null when engine choice is unavailable (404/503). */
  async function engines(): Promise<EngineInfo[] | null> {
    const r = await call("GET", "/ai/engines");
    if (r.status === 404 || r.status === 503) return null;
    if (!r.ok) throw refused("the engine list", r);
    const list = field(r.json, "engines");
    return Array.isArray(list) ? (list as EngineInfo[]) : null;
  }

  /** The wire roles → {primary, checker, vision}; null when they cannot be read. */
  function mapRoles(json: unknown): Roles | null {
    const list = field(json, "roles");
    if (!Array.isArray(list)) return null;
    const state = (v: unknown): RoleState | null => {
      if (typeof v !== "object" || v === null || typeof field(v, "ready") !== "boolean")
        return null;
      const key = field(v, "reasonKey");
      const reason = typeof key === "string" && key ? key.replace(/^ai\.role\./, "") : undefined;
      const s = (x: unknown) => (typeof x === "string" ? x : null);
      return {
        ready: field(v, "ready") === true,
        ...(reason ? { reason } : {}),
        vendorName: s(field(v, "vendorName")),
        modelName: s(field(v, "modelName")),
      };
    };
    const byRole = (name: string) => state(list.find((x) => field(x, "role") === name));
    const primary = byRole("primary");
    const checker = byRole("checker");
    const vision = state(field(json, "vision"));
    return primary && checker && vision ? { primary, checker, vision } : null;
  }

  /**
   * Who is ready for which role now (a hint, never a refusal); null when the platform has no roles
   * (404, a PrimeForge before AI roles) or cannot say (503).
   */
  async function roles(): Promise<Roles | null> {
    const r = await call("GET", "/ai/roles");
    if (r.status === 404 || r.status === 503) return null;
    if (!r.ok) throw refused("the roles read", r);
    return mapRoles(r.json);
  }

  /** Features etc.; null on an older platform (404). */
  async function platform(): Promise<unknown> {
    const r = await call("GET", "/ai/platform");
    if (r.status === 404) return null;
    if (!r.ok) throw refused("the platform read", r);
    return r.json;
  }

  /**
   * GET /ai/jobs/:id/stream: the job's frames until `end`. No timeout of its own (the caller's
   * signal ends it); a refusal (404, 503, 429 too_many_streams, 400 bad_cursor) throws.
   */
  async function* streamJob(
    id: string,
    { lastEventId, signal }: { lastEventId?: string; signal?: AbortSignal } = {},
  ): AsyncGenerator<SseFrame> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${jobPath(id)}/stream`, {
        method: "GET",
        headers: {
          authorization: `Bearer ${secret}`,
          accept: "text/event-stream",
          ...(lastEventId !== undefined ? { "last-event-id": lastEventId } : {}),
        },
        ...(signal ? { signal } : {}),
      });
    } catch {
      throw new PlatformError("platform request GET /ai/jobs/stream failed", {
        status: 0,
        code: "network",
      });
    }
    if (!res.ok || !res.body) {
      const json = (await res.json().catch(() => null)) as Json;
      throw refused("the job stream", { status: res.status, json });
    }
    yield* parseSse(res.body as unknown as AsyncIterable<Uint8Array>);
  }

  return { registerMcp, submitJob, getJob, cancelJob, engines, roles, platform, streamJob };
}
