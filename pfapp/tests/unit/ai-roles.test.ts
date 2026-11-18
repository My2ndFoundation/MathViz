import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createPlatformClient, PlatformError } from "../../app/src/lib/agent/platform/client";
import { refusalKey, submitErrorCode, WORKFLOWS } from "../../app/src/lib/ai/jobs";
import { MESSAGES } from "../../app/src/lib/i18n/locale";

/**
 * AI roles (PrimeForge Desktop 1.60): every MathViz workflow is the plan's main AI. No workflow
 * checks another's work (no checker), sends an image (no `needs: ["vision"]`) or declares web
 * tools (so `webToolsUnsupported` cannot refuse it on a non-Claude main AI).
 */

const TARGETS = ["chess", "crypto", "math", "python"] as const;
const manifest = (t: string) =>
  JSON.parse(
    readFileSync(path.join(import.meta.dir, `../../targets/${t}/manifest.json`), "utf8"),
  ) as { ai: { workflows: Record<string, unknown>[] } };

describe("the four manifests declare AI roles", () => {
  for (const t of TARGETS) {
    test(`${t}: every workflow is role primary, with no needs and no web tools`, () => {
      const wfs = manifest(t).ai.workflows;
      expect(wfs.length).toBeGreaterThan(0);
      for (const w of wfs) {
        expect(WORKFLOWS).toContain(w.id as never);
        expect(w.role).toBe("primary");
        expect(w.needs).toBeUndefined();
        expect(w.webTools).toBeUndefined();
        const allow = (w.tools as { allow: string[] }).allow;
        for (const tool of allow) expect(tool).toStartWith("mv_");
      }
    });
  }
});

describe("refusals become message keys the shell words", () => {
  test("refusalKey", () => {
    expect(refusalKey("ai_unavailable", "noAi")).toBe("ai_unavailable.noAi");
    expect(refusalKey("ai_unavailable", "codexNotGranted")).toBe("ai_unavailable.codexNotGranted");
    expect(refusalKey("ai_not_configured", "codexOnly")).toBe("ai_not_configured.codexOnly");
    expect(refusalKey("ai_not_configured", null)).toBe("ai_not_configured");
    expect(refusalKey("ai_unavailable", "ai.account.keyInvalid")).toBe("ai_unavailable.account");
    expect(refusalKey("ai_unavailable", "brandNew")).toBe("ai_unavailable.other");
    expect(refusalKey("engine_unavailable", "whatever")).toBe("engine_unavailable");
  });

  test("submitErrorCode reads the reason off a PlatformError", () => {
    const e = new PlatformError("x", { status: 503, code: "ai_unavailable", reason: "noAi" });
    expect(submitErrorCode(e)).toBe("ai_unavailable.noAi");
    expect(submitErrorCode(new PlatformError("x", { status: 0, code: "timeout" }))).toBe("timeout");
  });

  test("every key refusalKey can produce for ai_unavailable / ai_not_configured has copy in en and zh", () => {
    const keys = [
      "ai_not_configured",
      "ai_not_configured.codexOnly",
      ...["noAi", "noVision", "codexNotGranted", "webToolsUnsupported", "account", "other"].map(
        (r) => `ai_unavailable.${r}`,
      ),
      "ai_restricted",
    ];
    for (const locale of ["en", "zh"] as const) {
      const errors = MESSAGES[locale].error as Record<string, string>;
      for (const k of keys) expect(errors[k], `${locale} ${k}`).toBeString();
    }
  });
});

describe("the platform client", () => {
  const replying = (status: number, body: unknown) => {
    const seen: { path: string; body: unknown }[] = [];
    const client = createPlatformClient({
      apiUrl: "http://pf",
      secret: "s",
      fetch: async (url, init) => {
        seen.push({
          path: new URL(url).pathname,
          body: init.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(JSON.stringify(body), { status });
      },
    });
    return { client, seen };
  };

  test("roles(): the wire roles mapped, reasons without the ai.role. prefix", async () => {
    const { client } = replying(200, {
      roles: [
        { role: "primary", ready: true, vendorName: "Qwen", modelName: "qwen-max" },
        {
          role: "checker",
          ready: false,
          reasonKey: "ai.role.noAi",
          vendorName: null,
          modelName: null,
        },
      ],
      vision: {
        ready: false,
        reasonKey: "ai.role.noVision",
        vendorName: "DeepSeek",
        modelName: "x",
      },
    });
    expect(await client.roles()).toEqual({
      primary: { ready: true, vendorName: "Qwen", modelName: "qwen-max" },
      checker: { ready: false, reason: "noAi", vendorName: null, modelName: null },
      vision: { ready: false, reason: "noVision", vendorName: "DeepSeek", modelName: "x" },
    });
  });

  test("roles(): null on a PrimeForge without them (404) or that cannot say (503)", async () => {
    expect(await replying(404, {}).client.roles()).toBeNull();
    expect(await replying(503, {}).client.roles()).toBeNull();
  });

  test("a refused submit carries the platform's code, reason and role", async () => {
    const { client } = replying(503, { code: "ai_not_configured", reason: "codexOnly" });
    const e = await client.submitJob({ workflow: "ask", instruction: "i" }).catch((x) => x);
    expect(e).toBeInstanceOf(PlatformError);
    expect([e.status, e.code, e.reason, e.role]).toEqual([
      503,
      "ai_not_configured",
      "codexOnly",
      null,
    ]);
  });

  test("a submit without engines sends none", async () => {
    const { client, seen } = replying(202, { jobId: "j1", applied: {} });
    await client.submitJob({ workflow: "ask", instruction: "i", maxRuntimeSeconds: 150 });
    expect(seen[0]?.body).toEqual({ workflow: "ask", instruction: "i", maxRuntimeSeconds: 150 });
  });
});
