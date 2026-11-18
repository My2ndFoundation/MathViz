import { describe, expect, test } from "bun:test";
import type { PlatformClient } from "../../app/src/lib/agent/platform/client";
import { aiStatus, ENGINES_TTL_MS } from "../../app/src/lib/server/ai";

/**
 * aiStatus()'s /ai/engines read is shared for ENGINES_TTL_MS: the top bar's indicator and the
 * Settings card both read the status every 10 s, and must not each cost a platform call.
 */

function platformCounting(reply: () => Promise<unknown>) {
  const counter = { calls: 0 };
  const platform = {
    engines: () => {
      counter.calls++;
      return reply();
    },
  } as unknown as PlatformClient;
  return { counter, ctx: { ai: { platform, mcpToken: "x", registered: true } } };
}

const usable = async () => [{ engine: "claude", granted: true, usable: true }];

describe("aiStatus /ai/engines cache", () => {
  test("one platform call per TTL, shared by concurrent readers; a new call after it", async () => {
    const { counter, ctx } = platformCounting(usable);
    const at = (ms: number) => ({ now: () => 1_000_000 + ms });
    const both = await Promise.all([aiStatus(ctx, at(0)), aiStatus(ctx, at(0))]);
    expect(both.map((s) => s.state)).toEqual(["available", "available"]);
    expect(counter.calls).toBe(1);
    await aiStatus(ctx, at(ENGINES_TTL_MS - 1));
    expect(counter.calls).toBe(1);
    await aiStatus(ctx, at(ENGINES_TTL_MS));
    expect(counter.calls).toBe(2);
  });

  test("a failed read is reused for the TTL too, then asked again", async () => {
    let fail = true;
    const { counter, ctx } = platformCounting(async () => {
      if (fail) throw new Error("down");
      return usable();
    });
    const at = (ms: number) => ({ now: () => 5_000_000 + ms });
    expect((await aiStatus(ctx, at(0))).code).toBe("engine_unavailable");
    fail = false;
    expect((await aiStatus(ctx, at(1))).code).toBe("engine_unavailable");
    expect(counter.calls).toBe(1);
    expect((await aiStatus(ctx, at(ENGINES_TTL_MS + 1))).state).toBe("available");
    expect(counter.calls).toBe(2);
  });

  test("each platform client has its own entry", async () => {
    const a = platformCounting(usable);
    const b = platformCounting(usable);
    await aiStatus(a.ctx, { now: () => 0 });
    await aiStatus(b.ctx, { now: () => 0 });
    expect([a.counter.calls, b.counter.calls]).toEqual([1, 1]);
  });
});

describe("aiStatus on a PrimeForge with AI roles (GET /ai/roles)", () => {
  const role = (ready: boolean, reasonKey?: string) => ({
    ready,
    ...(reasonKey ? { reason: reasonKey } : {}),
    vendorName: ready ? "DeepSeek" : null,
    modelName: ready ? "deepseek-chat" : null,
  });
  function withRoles(primary: ReturnType<typeof role>, registered = true) {
    const calls = { roles: 0, engines: 0 };
    const platform = {
      roles: async () => {
        calls.roles++;
        return { primary, checker: role(false, "noAi"), vision: role(false, "noAi") };
      },
      engines: async () => {
        calls.engines++;
        return [];
      },
    } as unknown as PlatformClient;
    return { calls, ctx: { ai: { platform, mcpToken: "x", registered } } };
  }

  test("a ready main AI is available, whatever its vendor; /ai/engines is not asked", async () => {
    const { calls, ctx } = withRoles(role(true));
    expect(await aiStatus(ctx, { now: () => 0 })).toEqual({ state: "available", code: null });
    expect(calls).toEqual({ roles: 1, engines: 0 });
  });

  test("not ready: the platform's reason as a key the shell words", async () => {
    const at = { now: () => 0 };
    expect(await aiStatus(withRoles(role(false, "noAi")).ctx, at)).toEqual({
      state: "unavailable",
      code: "ai_unavailable.noAi",
    });
    expect(await aiStatus(withRoles(role(false, "codexNotGranted")).ctx, at)).toEqual({
      state: "not_authorised",
      code: "ai_unavailable.codexNotGranted",
    });
    expect(await aiStatus(withRoles(role(false, "ai.account.keyInvalid")).ctx, at)).toEqual({
      state: "unavailable",
      code: "ai_unavailable.account",
    });
    expect(await aiStatus(withRoles(role(false)).ctx, at)).toEqual({
      state: "unavailable",
      code: "ai_unavailable.noAi",
    });
  });

  test("ready but this app's MCP secret is not registered: not_registered", async () => {
    expect(await aiStatus(withRoles(role(true), false).ctx, { now: () => 0 })).toEqual({
      state: "unavailable",
      code: "not_registered",
    });
  });

  test("before AI roles (roles() → null): Claude's /ai/engines entry decides; Codex never counts", async () => {
    const platform = {
      roles: async () => null,
      engines: async () => [
        { engine: "claude", granted: false, usable: false },
        { engine: "codex", granted: true, usable: true },
      ],
    } as unknown as PlatformClient;
    const ctx = { ai: { platform, mcpToken: "x", registered: true } };
    expect(await aiStatus(ctx, { now: () => 0 })).toEqual({
      state: "not_authorised",
      code: "engine_not_granted",
    });
  });
});
