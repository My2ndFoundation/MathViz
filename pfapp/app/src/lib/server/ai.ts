import type { Roles } from "../agent/platform/client";
import { reconcileJobs, refusalKey } from "../ai/jobs";
import type { AppContext } from "./context";

/**
 * The AI startup (MathTestBuddy's startApp order): register the MCP secret with the platform,
 * retrying for a while (the platform service may still be coming up), then reconcile the jobs a
 * previous run left unfinished. Without a platform (development outside PrimeForge) or with a
 * read-only database, nothing happens. Logs names and codes only, never the secret.
 */

export const REGISTER_RETRY_MS = 15_000;
const REGISTER_PAUSE_MS = 1_000;

const errField = (e: unknown, k: "status" | "code"): unknown =>
  typeof e === "object" && e !== null ? (e as Record<string, unknown>)[k] : undefined;

/** Register ctx.ai.mcpToken once; true when the platform accepted it. */
export async function registerMcp(ctx: AppContext): Promise<boolean> {
  const { platform } = ctx.ai;
  if (!platform || ctx.db.readOnly) return false;
  try {
    await platform.registerMcp(ctx.ai.mcpToken);
    ctx.ai.registered = true;
    ctx.log("mcp.registered");
    return true;
  } catch (e) {
    ctx.ai.registered = false;
    ctx.log("mcp.register_failed", {
      status: errField(e, "status") ?? null,
      code: errField(e, "code") ?? null,
    });
    return false;
  }
}

export async function startAi(
  ctx: AppContext,
  { retryMs = REGISTER_RETRY_MS, pauseMs = REGISTER_PAUSE_MS } = {},
): Promise<boolean> {
  const { platform } = ctx.ai;
  if (!platform || ctx.db.readOnly) return false;
  const until = Date.now() + retryMs;
  let ok = await registerMcp(ctx);
  while (!ok && Date.now() < until) {
    await new Promise((r) => setTimeout(r, pauseMs));
    ok = await registerMcp(ctx);
  }
  if (!ok) return false;
  try {
    const s = await reconcileJobs(ctx.db, platform);
    ctx.log("ai.reconciled", {
      polled: s.polled,
      lost: s.lost,
      ended: s.ended,
      errors: s.errors.length,
    });
  } catch (e) {
    ctx.log("ai.reconcile_failed", { error: e instanceof Error ? e.name : "Error" });
  }
  return true;
}

/**
 * How long one /ai/roles or /ai/engines answer (or failure) is reused. The top bar's indicator and
 * the Settings card each read the AI status every 10 s; without this, every poll is a platform
 * call per reader.
 */
export const ENGINES_TTL_MS = 10_000;
type Platform = NonNullable<AppContext["ai"]["platform"]>;
const readCache = new WeakMap<object, Map<string, { at: number; answer: Promise<unknown> }>>();

/** One platform read, shared by every caller within ENGINES_TTL_MS (in flight too). */
function cachedRead(platform: Platform, what: "roles" | "engines", at: number) {
  let reads = readCache.get(platform);
  if (!reads) {
    reads = new Map();
    readCache.set(platform, reads);
  }
  const hit = reads.get(what);
  if (hit && at - hit.at >= 0 && at - hit.at < ENGINES_TTL_MS) return hit.answer;
  const read = platform[what];
  const answer = read ? read.call(platform) : Promise.resolve(null);
  answer.catch(() => {}); // a failure is read by its callers; never unhandled here
  reads.set(what, { at, answer });
  return answer;
}

export type AiAvailability = "available" | "not_authorised" | "unavailable";

/**
 * The Settings page's AI card and the top bar's light (after MTB's aiStatus, lib/api/status.ts):
 * `available` when the platform is there, this app's MCP secret is registered and the AI that
 * would run its questions is ready; otherwise why, as a key MESSAGES.error words — ai_unavailable
 * (no platform), not_registered, or the main AI's reason.
 *
 * Every workflow here is `role: "primary"`, so on a PrimeForge with AI roles the person's plan
 * decides, and GET /ai/roles says whether its main AI is ready: not ready → `ai_unavailable.<reason>`
 * (refusalKey: noAi, codexNotGranted — the only one the person fixes by allowing this app, hence
 * not_authorised —, an account's own trouble, …). A failing roles read reads as unavailable.
 *
 * A PrimeForge before AI roles (no /ai/roles) runs every job on Claude: judged by /ai/engines'
 * Claude entry as before — engine_not_granted (not_authorised), engine_unavailable — or, without
 * /ai/engines either, by registration alone.
 */
export async function aiStatus(
  ctx: Pick<AppContext, "ai">,
  { now = Date.now }: { now?: () => number } = {},
): Promise<{ state: AiAvailability; code: string | null }> {
  const { platform } = ctx.ai;
  if (!platform) return { state: "unavailable", code: "ai_unavailable" };
  let roles: Roles | null = null;
  try {
    roles = (await cachedRead(platform, "roles", now())) as Roles | null;
  } catch {
    return { state: "unavailable", code: "ai_unavailable.other" };
  }
  if (roles) {
    if (!roles.primary.ready) {
      const reason = roles.primary.reason ?? "noAi";
      return {
        state: reason === "codexNotGranted" ? "not_authorised" : "unavailable",
        code: refusalKey("ai_unavailable", reason),
      };
    }
  } else {
    let engines: unknown = null;
    try {
      engines = await cachedRead(platform, "engines", now());
    } catch {
      return { state: "unavailable", code: "engine_unavailable" };
    }
    if (Array.isArray(engines)) {
      const claude = engines.filter(
        (e) =>
          typeof e === "object" && e !== null && (e as { engine?: unknown }).engine === "claude",
      ) as { granted?: unknown; usable?: unknown }[];
      if (!claude.some((e) => e.granted === true)) {
        return { state: "not_authorised", code: "engine_not_granted" };
      }
      if (!claude.some((e) => e.granted === true && e.usable === true)) {
        return { state: "unavailable", code: "engine_unavailable" };
      }
    }
  }
  if (!ctx.ai.registered) return { state: "unavailable", code: "not_registered" };
  return { state: "available", code: null };
}
