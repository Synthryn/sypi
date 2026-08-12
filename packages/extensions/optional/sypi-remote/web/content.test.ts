import { describe, expect, it } from "vitest";

import { boundedText, renderMarkdown, safeUrl, viewerKeyAction } from "./content.js";

describe("content viewer markdown boundary", () => {
  it("does not permit executable or unsafe URLs", () => {
    expect(safeUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeUrl("data:text/html,boom")).toBeUndefined();
    expect(safeUrl("https://sypi.dev/docs")).toBe("https://sypi.dev/docs");
    expect(renderMarkdown("[bad](javascript:alert(1))").html).not.toContain('href="javascript:');
  });

  it("bounds one-megabyte documents deterministically", () => {
    const oversized = "a".repeat(1_020_000);
    const result = boundedText(oversized);
    expect(new TextEncoder().encode(result).byteLength).toBeLessThanOrEqual(1_000_040);
    expect(result).toContain("[document truncated at 1 MB]");
  });

  it("contains wide tables and code in overflow wrappers", () => {
    const result = renderMarkdown(
      "| name | value |\n| --- | --- |\n| a | b |\n\n```ts\nconst value = 'wide';\n```",
    );
    expect(result.html).toContain('class="content-table-scroll"');
    expect(result.html).toContain('class="content-code"');
    expect(result.html).toContain("data-content-wrap");
  });

  it("keeps heading anchors stable and tasks inert", () => {
    const result = renderMarkdown("# Status\n\n- [x] complete\n- [ ] pending");
    expect(result.outline).toEqual([{ id: "status", level: 1, title: "Status" }]);
    expect(result.html).toContain("disabled checked");
    expect(result.html).toContain("disabled />");
  });

  it("maps find keyboard controls without browser state", () => {
    expect(viewerKeyAction("f", true, false)).toBe("find");
    expect(viewerKeyAction("Escape", false, true)).toBe("clear-find");
    expect(viewerKeyAction("Escape", false, false)).toBeUndefined();
  });
});
