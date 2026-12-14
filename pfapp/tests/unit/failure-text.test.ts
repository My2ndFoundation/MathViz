import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { failureText, ThreadView } from "../../app/src/components/qa/thread-view";

const job = (error: string | null, status = "failed") => ({ kind: "job" as const, status, error });

describe("failureText: a job that failed for the person's AI login", () => {
  test("Claude not signed in says so, in both languages, and never shows the code", () => {
    const en = failureText(job("claude_auth_expired"), "en");
    expect(en).toBe(
      "Claude isn't signed in on this computer. Sign in again in PrimeForge (Settings → AI), then try again.",
    );
    const zh = failureText(job("claude_auth_expired"), "zh");
    expect(zh).toContain("这台电脑上的 Claude 没有登录");
    for (const t of [en, zh]) expect(t).not.toContain("claude_auth_expired");
  });
  test("Codex not signed in names Check again", () => {
    expect(failureText(job("codex_auth_expired"), "en")).toContain("Codex isn't signed in");
    expect(failureText(job("codex_auth_expired"), "en")).toContain("Check again");
    expect(failureText(job("codex_auth_expired"), "zh")).toContain("重新检查");
  });
  test("a refused AI account key has its own sentence", () => {
    expect(failureText(job("provider_auth_failed"), "en")).toContain("sign-in or key was refused");
    expect(failureText(job("provider_auth_failed"), "zh")).toContain("密钥被拒绝");
  });
});

describe("failureText: no internal reason as the message", () => {
  test("a platform job that ended without an answer reads as the plain sentence", () => {
    expect(failureText(job("platform job completed without an answer"), "en")).toBe(
      "The tutor could not answer. Try again.",
    );
    expect(failureText(job("never submitted to the platform", "lost"), "zh")).toBe(
      "没能回答，请再试一次。",
    );
    expect(failureText(job(null), "en")).toBe("The tutor could not answer. Try again.");
  });
  test("an unknown platform code still shows as small print", () => {
    expect(failureText(job("runner_start_failed"), "en")).toBe(
      "The tutor could not answer (runner_start_failed). Try again.",
    );
  });
  test("timed out and cancelled keep their own sentences", () => {
    expect(failureText(job("deadline passed", "timed_out"), "en")).toBe(
      "The tutor took too long. Try again.",
    );
    expect(failureText(job(null, "cancelled"), "en")).toBe("Cancelled.");
  });
});

describe("ThreadView shows the sentence", () => {
  test("a failed question names Claude's sign-in", () => {
    const html = renderToStaticMarkup(
      ThreadView({
        thread: null,
        locale: "en",
        thinking: false,
        preview: undefined,
        failure: job("claude_auth_expired"),
        onCancel: () => {},
        onSaveNote: () => {},
      }),
    );
    expect(html).toContain("Claude isn&#x27;t signed in on this computer.");
    expect(html).not.toContain("(claude_auth_expired)");
  });
});
