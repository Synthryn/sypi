import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { audit } from "../src/audit.ts";
import { DEFAULTS, type Configuration } from "../src/config.ts";
import { detectEngine } from "../src/engine.ts";
import type { Report } from "../src/report.ts";

// These run the rules in a real headless browser; without one installed they cannot run.
const real = detectEngine("", []) !== undefined;
const run = (name: string, config: Partial<Configuration> = {}): Promise<Report> =>
  audit(
    { label: name, url: pathToFileURL(resolve(import.meta.dirname, "pages", name)).href },
    { ...DEFAULTS, settleSeconds: 0, ...config },
    60000,
    new AbortController().signal,
  );
const counts = (report: Report) =>
  Object.fromEntries(report.findings.map((finding) => [finding.id, finding.count]));
const finding = (report: Report, id: string) => report.findings.find((item) => item.id === id);

describe.runIf(real)("rules in a real browser", () => {
  it("finds each planted problem on the bad page, and only those", async () => {
    const report = await run("bad.html");
    expect(report.failed).toEqual([]);
    expect(counts(report)).toEqual({
      "aria-hidden-focus": 1,
      "aria-reference": 1,
      "aria-required-attr": 1,
      "aria-valid-attr": 1,
      "aria-valid-role": 1,
      "button-name": 1,
      "click-handler-semantics": 1,
      "color-contrast": 3,
      "deprecated-motion": 1,
      "document-title": 1,
      "duplicate-id": 1,
      "empty-heading": 1,
      "focusable-name": 1,
      "frame-title": 1,
      "heading-order": 1,
      "html-has-lang": 1,
      "image-alt": 1,
      label: 2,
      "landmark-main": 1,
      "link-name": 1,
      "meta-viewport": 1,
      "page-has-h1": 1,
      "tabindex-positive": 1,
      "table-header": 1,
      "video-caption": 1,
    });
  }, 60000);

  it("names the element, shows its html and says what is wrong with it", async () => {
    const report = await run("bad.html");
    expect(finding(report, "image-alt")?.nodes[0]).toMatchObject({
      selector: "#logo",
      snippet: expect.stringContaining("<img"),
    });
    expect(finding(report, "heading-order")?.nodes[0]?.detail).toBe("h3 then h5");
    expect(finding(report, "color-contrast")?.nodes.map((node) => node.detail)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("#aaaaaa on #ffffff is 2.32:1, needs 4.5:1"),
      ]),
    );
    expect(finding(report, "button-name")?.nodes[0]?.selector).toBe("body > button:nth-of-type(1)");
  }, 60000);

  it("lists the worst impact first", async () => {
    const report = await run("bad.html");
    expect(report.findings[0]?.impact).toBe("critical");
    expect(report.findings.at(-1)?.impact).toBe("minor");
    expect(report.counts.critical).toBe(6);
  }, 60000);

  it("finds nothing wrong on the good page", async () => {
    const report = await run("good.html");
    expect(report.failed).toEqual([]);
    expect(counts(report)).toEqual({});
    expect(report.title).toBe("A page with nothing to fix");
  }, 60000);

  it("judges the language and the landmarks of the third page", async () => {
    const report = await run("other.html");
    expect(counts(report)).toEqual({
      "html-lang-valid": 1,
      "landmark-one-main": 2,
      "meta-refresh": 1,
    });
  }, 60000);

  it("follows the settings: impact floor, disabled rules, contrast thresholds, limits", async () => {
    const serious = await run("bad.html", { minImpact: "serious" });
    expect(
      serious.findings.every((item) => item.impact !== "moderate" && item.impact !== "minor"),
    ).toBe(true);
    expect(counts(serious)["color-contrast"]).toBe(3);
    const without = await run("bad.html", { disabledRules: ["color-contrast", "label"] });
    expect(counts(without)["label"]).toBeUndefined();
    expect(counts(without)["color-contrast"]).toBeUndefined();
    const relaxed = await run("bad.html", { contrastNormal: 30 });
    expect(finding(relaxed, "color-contrast")?.count).toBe(2);
    const short = await run("bad.html", { nodesPerRule: 1, snippetChars: 40 });
    expect(finding(short, "label")).toMatchObject({ count: 2 });
    expect(finding(short, "label")?.nodes).toHaveLength(1);
    expect(finding(short, "click-handler-semantics")?.nodes[0]?.snippet.length).toBeLessThanOrEqual(
      41,
    );
  }, 120000);
});
