import { expect, it } from "vitest";
import { settings } from "../src/config.ts";
import { preview, severityOf, wakes } from "../src/watch.ts";

it("reads the severity from the review's first line and treats anything else as ok", () => {
  expect(severityOf("Severity: Serious\nThe migration drops data")).toBe("serious");
  expect(severityOf("  severity: concern - missing test")).toBe("concern");
  expect(severityOf("Looks risky to me")).toBe("ok");
});

it("wakes the agent only at or above the chosen severity", () => {
  expect(wakes("concern", "concern")).toBe(true);
  expect(wakes("concern", "serious")).toBe(false);
  expect(wakes("serious", "serious")).toBe(true);
  expect(wakes("serious", "never")).toBe(false);
  expect(wakes("ok", "concern")).toBe(false);
});

it("previews the first lines and counts the rest; 0 shows everything", () => {
  expect(preview("a\nb\nc", 0)).toBe("a\nb\nc");
  expect(preview("a\nb\nc", 2)).toBe("a\nb\n… 1 more line");
  expect(preview("a\nb", 2)).toBe("a\nb");
});

it("is off by default and refuses bad review settings", () => {
  expect(settings(null)).toMatchObject({
    reviewMode: "off",
    immuneTurns: 3,
    continueSeverity: "concern",
    collapsedLines: 0,
  });
  expect(() => settings({ reviewMode: "always" })).toThrow("reviewMode");
  expect(() => settings({ immuneTurns: -1 })).toThrow("immuneTurns");
});
