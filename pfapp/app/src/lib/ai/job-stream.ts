// Live preview of an AI answer while it is written (PrimeForge desktop 1.96 "job-stream").
// The platform streams a job's frames (GET /ai/jobs/:id/stream); this module follows that stream in
// the background and keeps, per job and in memory only, what the student may see early: the growing
// `text` argument of the agent's own mv_submit_answer call, and the latest own-tool step. The
// stream is display only — the answer reaches the thread through mv_submit_answer (lib/mcp/tools.ts,
// acceptAnswer) exactly as before, and a polled job read stays the source of truth.
//
// The check rule: mv_submit_answer's leakCheck can refuse an answer before the student sees it (a
// hidden python blank written out). A target that has programs and blanks (subjectTypes holds
// "program") therefore never previews an answer, whatever the workflow: it shows the step only.
// Math, chess and crypto have no hidden code, so there the check has nothing to refuse (it can
// still refuse an empty or over-long text; the preview is capped at MAX_ANSWER_CHARS).
import type { Target } from "../target";
import { MAX_ANSWER_CHARS, type Workflow } from "./jobs";

/** The submit tool and the one argument of it that is the answer. */
export const SUBMIT_TOOL = "mv_submit_answer";
export const ANSWER_FIELD = "text";

export type PreviewKind = "answer" | "step";

/** What a workflow may show while it runs: its answer, or only the step it is on. */
export function previewKindFor(target: Pick<Target, "subjectTypes">, _workflow: Workflow) {
  return (target.subjectTypes as readonly string[]).includes("program") ? "step" : "answer";
}

export interface Preview {
  answer?: string;
  step?: { tool: string; state: string };
}

// ---------------------------------------------------------------- partial JSON

/**
 * The decoded value of the top-level string property `field` of `json` — the start of a JSON
 * object, possibly cut anywhere — so far; null when it has not started or is not a string. Only
 * the outer object's own keys count.
 */
export function partialJsonString(json: string, field: string): string | null {
  const n = json.length;
  let i = 0;
  const ws = () => {
    while (i < n && " \t\r\n".includes(json[i] as string)) i++;
  };
  /** At an opening quote: the string so far and whether it was closed. */
  const readString = (): { value: string; closed: boolean } => {
    i++;
    let out = "";
    while (i < n) {
      const c = json[i] as string;
      if (c === '"') {
        i++;
        return { value: out, closed: true };
      }
      if (c !== "\\") {
        out += c;
        i++;
        continue;
      }
      const e = json[i + 1];
      if (e === undefined) break; // a cut escape is dropped
      if (e === "u") {
        const hex = json.slice(i + 2, i + 6);
        if (hex.length < 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) {
          if (hex.length < 4) break;
          i += 2; // a malformed escape: skip the "\u"
          continue;
        }
        out += String.fromCharCode(Number.parseInt(hex, 16));
        i += 6;
        continue;
      }
      const map: Record<string, string> = {
        '"': '"',
        "\\": "\\",
        "/": "/",
        b: "\b",
        f: "\f",
        n: "\n",
        r: "\r",
        t: "\t",
      };
      out += map[e] ?? e;
      i += 2;
    }
    // cut: a lone high surrogate at the end is the first half of a pair not yet written
    const last = out.charCodeAt(out.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
    return { value: out, closed: false };
  };
  /** Step over one value; false when the text ends inside it. */
  const skipValue = (): boolean => {
    const c = json[i];
    if (c === '"') return readString().closed;
    if (c === "{" || c === "[") {
      let depth = 0;
      while (i < n) {
        const d = json[i] as string;
        if (d === '"') {
          if (!readString().closed) return false;
          continue;
        }
        if (d === "{" || d === "[") depth++;
        else if (d === "}" || d === "]") {
          depth--;
          if (depth === 0) {
            i++;
            return true;
          }
        }
        i++;
      }
      return false;
    }
    const start = i;
    while (i < n && !",}] \t\r\n".includes(json[i] as string)) i++;
    return i > start && i < n;
  };

  ws();
  if (json[i] !== "{") return null;
  i++;
  for (;;) {
    ws();
    if (i >= n) return null;
    if (json[i] === ",") {
      i++;
      continue;
    }
    if (json[i] !== '"') return null;
    const key = readString();
    if (!key.closed) return null;
    ws();
    if (json[i] !== ":") return null;
    i++;
    ws();
    if (i >= n) return null;
    if (key.value === field) return json[i] === '"' ? readString().value : null;
    if (!skipValue()) return null;
  }
}

// ---------------------------------------------------------------- server-sent events

export interface SseFrame {
  event: string;
  id?: string;
  data: unknown;
}

/** Parse the blocks of an event stream: comment lines skipped, multi-line data joined, JSON data decoded. */
export async function* parseSse(
  chunks: AsyncIterable<Uint8Array | string>,
): AsyncGenerator<SseFrame> {
  const decoder = new TextDecoder();
  let buf = "";
  const block = (text: string): SseFrame | null => {
    let event = "message";
    let id: string | undefined;
    const data: string[] = [];
    let any = false;
    for (const line of text.split("\n")) {
      if (line === "" || line.startsWith(":")) continue;
      const k = line.indexOf(":");
      const name = k < 0 ? line : line.slice(0, k);
      let value = k < 0 ? "" : line.slice(k + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (name === "event") event = value;
      else if (name === "id") id = value;
      else if (name === "data") {
        data.push(value);
        any = true;
      }
    }
    if (!any) return null;
    const raw = data.join("\n");
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // not JSON: the text as it is
    }
    return { event, ...(id !== undefined ? { id } : {}), data: parsed };
  };
  for await (const chunk of chunks) {
    buf += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    buf = buf.replace(/\r\n?/g, "\n");
    for (let k = buf.indexOf("\n\n"); k >= 0; k = buf.indexOf("\n\n")) {
      const f = block(buf.slice(0, k));
      buf = buf.slice(k + 2);
      if (f) yield f;
    }
  }
}

// ---------------------------------------------------------------- the preview store

export const MAX_PREVIEWS = 100;
interface Entry {
  preview: Preview;
  /** The JSON pieces of each own-tool call (by call id). */
  calls: Map<string, string>;
  /** When the platform job was last read for this job's page poll (see shouldPollPlatform). */
  polledAt?: number;
}
const previews = new Map<string, Entry>();

/** The live preview of an app job, or undefined when none is being followed. */
export function peekPreview(jobId: string): Preview | undefined {
  const e = previews.get(jobId);
  return e ? { ...e.preview } : undefined;
}
/** How seldom a live job's platform state is read: the page polls fast, the platform is not. */
export const LIVE_PLATFORM_READ_MS = 1500;
/** The final preview outlives the stream's `end` this long if the page does not read the job closed. */
export const END_GRACE_MS = 10_000;

/**
 * Whether this page poll should read the platform job. A job with a live preview is read at most
 * once per LIVE_PLATFORM_READ_MS; any other job always.
 */
export function shouldPollPlatform(jobId: string, at: number = Date.now()): boolean {
  const e = previews.get(jobId);
  if (!e) return true;
  if (e.polledAt !== undefined && at - e.polledAt < LIVE_PLATFORM_READ_MS) return false;
  e.polledAt = at;
  return true;
}
export function dropPreview(jobId: string): void {
  previews.delete(jobId);
}
export function clearPreviews(): void {
  previews.clear();
}
function beginPreview(jobId: string): Entry {
  while (previews.size >= MAX_PREVIEWS) {
    const oldest = previews.keys().next().value;
    if (oldest === undefined) break;
    previews.delete(oldest);
  }
  const e: Entry = { preview: {}, calls: new Map() };
  previews.set(jobId, e);
  return e;
}

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
const cap = (s: string) => (s.length > MAX_ANSWER_CHARS ? s.slice(0, MAX_ANSWER_CHARS) : s);

/** One frame's effect on a preview. */
export function applyFrame(e: Entry, kind: PreviewKind, f: SseFrame): void {
  if (f.event !== "tool" && f.event !== "input") return; // status, text, message, end: nothing shown
  const d = obj(f.data);
  const tool = d.tool;
  if (typeof tool !== "string") return; // another tool's frames change nothing
  if (f.event === "tool") {
    if (typeof d.state === "string") e.preview.step = { tool, state: d.state };
    if (kind === "answer" && tool === SUBMIT_TOOL && d.state === "started") {
      const text = obj(d.input)[ANSWER_FIELD];
      if (typeof text === "string") e.preview.answer = cap(text);
    }
    return;
  }
  if (kind !== "answer" || tool !== SUBMIT_TOOL) return;
  const call = typeof d.call === "string" ? d.call : "";
  const json = (e.calls.get(call) ?? "") + (typeof d.json === "string" ? d.json : "");
  e.calls.set(call, json);
  const text = partialJsonString(json, ANSWER_FIELD);
  if (text !== null) e.preview.answer = cap(text);
}

// ---------------------------------------------------------------- following a job

/** What following needs of the platform client. */
export interface StreamingPlatform {
  streamJob?(
    id: string,
    opts: { lastEventId?: string; signal?: AbortSignal },
  ): AsyncIterable<SseFrame>;
  platform?(): Promise<unknown>;
}

const supported = new WeakMap<object, boolean>();
/** Whether the platform lists "job-stream" (read once per client; a failed read is not remembered). */
export async function supportsStream(platform: StreamingPlatform): Promise<boolean> {
  if (typeof platform.streamJob !== "function" || typeof platform.platform !== "function") {
    return false;
  }
  const known = supported.get(platform);
  if (known !== undefined) return known;
  try {
    const features = obj(await platform.platform()).features;
    const ok = Array.isArray(features) && features.includes("job-stream");
    supported.set(platform, ok);
    return ok;
  } catch {
    return false;
  }
}

/** A followed job is let go this long after it started whatever happens (runtime limit + margin). */
export const FOLLOW_LIMIT_MS = 10 * 60_000;

/**
 * Follow one job's stream into its preview until `end`. A stream that fails or closes before `end`
 * is resumed once with Last-Event-ID; after that the polling the page does anyway carries on alone.
 * The preview is dropped when following stops, however it stops. Never throws.
 */
export async function followJob(
  platform: StreamingPlatform,
  { jobId, platformJobId, kind }: { jobId: string; platformJobId: string; kind: PreviewKind },
  { limitMs = FOLLOW_LIMIT_MS }: { limitMs?: number } = {},
): Promise<void> {
  const entry = previews.get(jobId) ?? beginPreview(jobId);
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), limitMs);
  let last: string | undefined;
  let ended = false;
  try {
    for (let attempt = 0; attempt < 2 && !ended && !control.signal.aborted; attempt++) {
      // a resume with no cursor is replayed from the job's start: what pieces and answer were
      // gathered so far would be doubled by it, so begin again
      if (attempt > 0 && last === undefined) {
        entry.preview = {};
        entry.calls.clear();
      }
      try {
        const frames = (platform.streamJob as NonNullable<StreamingPlatform["streamJob"]>)(
          platformJobId,
          { ...(last !== undefined ? { lastEventId: last } : {}), signal: control.signal },
        );
        for await (const f of frames) {
          if (f.id !== undefined) last = f.id;
          if (f.event === "end") {
            ended = true;
            break;
          }
          applyFrame(entry, kind, f);
        }
      } catch {
        // resume once, then leave it to polling
      }
    }
  } finally {
    clearTimeout(timer);
    control.abort();
    // after `end` the job row may still read open for one poll: keep the last preview (bounded by
    // END_GRACE_MS and by getJob dropping it once the job reads closed) so the page does not flash
    if (ended) {
      setTimeout(() => {
        if (previews.get(jobId) === entry) previews.delete(jobId);
      }, END_GRACE_MS).unref?.();
    } else if (previews.get(jobId) === entry) previews.delete(jobId);
  }
}

/**
 * Begin following a just-submitted job when the platform can stream. The preview exists before
 * this resolves (so the page's first answer can say it is live); the stream is followed in the
 * background. Returns whether a preview was started.
 */
export async function startPreview(
  platform: (StreamingPlatform & object) | null,
  job: { id: string; platformJobId: string | null },
  kind: PreviewKind,
): Promise<boolean> {
  if (!platform || !job.platformJobId || !(await supportsStream(platform))) return false;
  beginPreview(job.id);
  void followJob(platform, { jobId: job.id, platformJobId: job.platformJobId, kind });
  return true;
}
