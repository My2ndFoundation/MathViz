import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The four apps open in a PrimeForge Desktop window (each target's manifest declares `ui.window`;
 * design §5.3), whose webview differs from a browser in three ways (window-compat audit, 2026-11-18):
 * - no native dialogs: `confirm` returns false, `alert` shows nothing, `prompt` returns null;
 * - no `blob:` or `data:` downloads: only an `<a download>` to a same-origin URL is saved, which is
 *   why saving goes through /api/exports (components/save-file.ts);
 * - a same-origin new window (`window.open`, `target="_blank"`) opens nothing.
 * This guard fails on a new use of any of them in the shell (app/src). e2e/new-windows.ts checks
 * the built shell for new windows too; this catches them, and dialogs, before a build. The tool
 * pages are the web version's, unchanged, and are not checked here (CLAUDE.md: `bun run test` does
 * not depend on the web version's content).
 */

const SRC = path.join(import.meta.dir, "../../app/src");

/** Files that make object URLs: save-file.ts only remembers a tool page's blob to save it. */
const OBJECT_URL_ALLOWED = new Set(["components/save-file.ts"]);

/** A dialog call, bare or through window/globalThis/self; `x.prompt(` and `buildPrompt(` are not. */
const DIALOG =
  /(^|[^.\w$])(alert|confirm|prompt)\s*\(|\b(window|globalThis|self)\.(alert|confirm|prompt)\b/;
const NEW_WINDOW = /\bwindow\.open\s*\(|["'`]_blank["'`]/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.(ts|tsx|js|jsx|mjs)$/.test(e.name) ? [p] : [];
  });
}

/** The file's code with comments blanked, so prose about these APIs does not trip the guard. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
}

function hits(pattern: RegExp, allow: Set<string> = new Set()): string[] {
  return sources(SRC).flatMap((file) => {
    const rel = path.relative(SRC, file).split(path.sep).join("/");
    if (allow.has(rel)) return [];
    return code(file)
      .split("\n")
      .flatMap((line, i) => (pattern.test(line) ? [`${rel}:${i + 1}: ${line.trim()}`] : []));
  });
}

describe("window compatibility (PrimeForge window)", () => {
  test("no native alert / confirm / prompt dialogs", () => {
    expect(hits(DIALOG)).toEqual([]);
  });

  test("no new windows or tabs (window.open, target _blank)", () => {
    expect(hits(/\bwindow\.open\s*\(/)).toEqual([]);
    expect(hits(/["'`]_(blank|new)["'`]/)).toEqual([]);
  });

  test("object URLs only in the download bridge", () => {
    expect(hits(/\bcreateObjectURL\s*\(/, OBJECT_URL_ALLOWED)).toEqual([]);
  });

  test("no data: URLs (a download of one is refused)", () => {
    expect(hits(/["'`]data:[a-z]+\/|\b(toDataURL|readAsDataURL)\s*\(/)).toEqual([]);
  });

  test("the guard catches what it should", () => {
    const sample = [
      'if (!confirm("Delete?")) return;',
      "window.alert(x);",
      'window.open("/knowledge/a", "_blank");',
      '<a target="_blank" href="/x">',
    ];
    expect(sample.map((l) => DIALOG.test(l) || NEW_WINDOW.test(l))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(DIALOG.test("const p = buildPrompt(x); ai.prompt(y);")).toBe(false);
  });
});
