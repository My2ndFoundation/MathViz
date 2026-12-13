import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThreadView } from "../../app/src/components/qa/thread-view";

const render = (preview: Parameters<typeof ThreadView>[0]["preview"], thinking = true) =>
  renderToStaticMarkup(
    ThreadView({
      thread: null,
      locale: "en",
      thinking,
      preview,
      failure: null,
      onCancel: () => {},
      onSaveNote: () => {},
    }),
  );

describe("ThreadView's live preview", () => {
  test("the answer so far is plain escaped text beside the spinner, marked as being written", () => {
    const html = render({ answer: "Use **x** <b>now</b>" });
    expect(html).toContain('data-testid="thinking"');
    expect(html).toContain("Writing the answer…");
    expect(html).toContain('data-testid="preview"');
    expect(html).toContain("Use **x** &lt;b&gt;now&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });
  test("a step alone names the step; nothing at all is today's Thinking…", () => {
    expect(render({ step: { tool: "mv_search_library", state: "started" } })).toContain(
      "Searching the library…",
    );
    expect(render(undefined)).toContain("Thinking…");
    expect(render(undefined)).not.toContain('data-testid="preview"');
  });
  test("no preview once the job is not thinking", () => {
    expect(render({ answer: "x" }, false)).not.toContain('data-testid="preview"');
  });
});
