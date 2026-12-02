import { describe, expect, it } from "vitest";
import { summarizeJson } from "../../../../apps/sypi/src/text/summary.ts";

describe("summarizeJson", () => {
  it("sets a flat JSON object as words and keeps the text around it", () => {
    expect(
      summarizeJson('Scout: done. Effective limits: {"providerRequests":2,"active":2}. One level.'),
    ).toBe("Scout: done. Effective limits: provider requests 2, active 2. One level.");
  });

  it("leaves nested objects, broken JSON and plain braces alone", () => {
    for (const text of ['{"a":{"b":1}}', "{not json}", "open { never closed", "no braces"]) {
      expect(summarizeJson(text)).toBe(text);
    }
  });
});
