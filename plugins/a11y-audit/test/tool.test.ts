import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CATALOG } from "../src/catalog.ts";
import type { ToolOutput } from "../src/output.ts";
import { node, type Planted } from "./fixtures.ts";
import { app, cleanup, scope, type Box } from "./helpers.ts";

afterEach(cleanup);

const tool = (
  box: Box,
  input: Record<string, unknown> = {},
  signal = new AbortController().signal,
) =>
  box.a11y.invoke(
    "occurrence",
    scope,
    input as never,
    60000,
    signal,
  ) as unknown as Promise<ToolOutput>;

describe("a11y.audit", () => {
  it("audits the defaultUrl setting when given nothing, and lists violations by impact", async () => {
    const box = app({ defaultUrl: "http://localhost:5173/pricing" });
    const result = await tool(box);
    expect(box.navigations()).toEqual(["http://localhost:5173/pricing"]);
    expect(result.status).toBe("audited");
    expect(result.counts).toEqual({ critical: 4, serious: 1, moderate: 0, minor: 2 });
    expect(result.total).toBe(7);
    expect(result.violations.map((item) => [item.rule, item.impact])).toEqual([
      ["image-alt", "critical"],
      ["color-contrast", "serious"],
      ["duplicate-id", "minor"],
    ]);
    expect(result.violations[0]?.nodes[0]).toMatchObject({
      selector: "#logo",
      snippet: '<img id="logo" src="logo.png">',
    });
    expect(result.violations[1]?.nodes[0]?.detail).toContain("2.32:1");
    expect(result.violations[0]?.help).toContain("alt");
    expect(result.text).toContain("7 elements break 3 rules");
    expect(result.url).toBe("http://localhost:5173/pricing");
    expect(result.title).toBe("Shop");
  });

  it("opens the browser headless with a private profile at the viewport settings", async () => {
    const box = app({ viewportWidth: 390, viewportHeight: 700 });
    await tool(box);
    const args = box.engineCalls()[0] ?? [];
    expect(args).toContain("--headless=new");
    expect(args).toContain("--window-size=390,700");
    expect(args.some((arg) => arg.startsWith("--user-data-dir="))).toBe(true);
    const calls = await import("node:fs").then((fs) =>
      fs.readFileSync(join(box.root, "engine.log.calls"), "utf8"),
    );
    expect(calls).toContain('"width":390');
  });

  it("audits an address given to it, and a workspace html file as a file address", async () => {
    const box = app();
    await tool(box, { url: "http://127.0.0.1:8080/x" });
    await tool(box, { path: "public/index.html" });
    const [first, second] = box.navigations();
    expect(first).toBe("http://127.0.0.1:8080/x");
    expect(second).toBe(`file://${join(box.workspace, "public", "index.html")}`);
  });

  it("refuses an address that is not loopback until allowRemote is on", async () => {
    const closed = app();
    const refused = await tool(closed, { url: "https://example.com/" });
    expect(refused.status).toBe("refused");
    expect(refused.text).toContain("allowRemote");
    expect(closed.engineCalls()).toEqual([]);
    const open = app({ allowRemote: true });
    expect((await tool(open, { url: "https://example.com/" })).status).toBe("audited");
  });

  it.each([
    ["ftp://localhost/x", "Only http and https"],
    ["not an address", "not an address"],
  ])("refuses %s", async (url, why) => {
    const box = app();
    const result = await tool(box, { url });
    expect(result.status).toBe("refused");
    expect(result.text).toContain(why);
    expect(box.engineCalls()).toEqual([]);
  });

  it("refuses files outside the workspace, links out of it, non-html files and large ones", async () => {
    const box = app({ maxFileKilobytes: 10 });
    writeFileSync(join(box.root, "outside.html"), "<p>x</p>");
    writeFileSync(join(box.workspace, "notes.txt"), "x");
    writeFileSync(join(box.workspace, "big.html"), "x".repeat(11 * 1024));
    const { symlinkSync } = await import("node:fs");
    symlinkSync(join(box.root, "outside.html"), join(box.workspace, "link.html"));
    const cases: [string, string][] = [
      ["../outside.html", "inside the workspace"],
      ["link.html", "inside the workspace"],
      ["notes.txt", ".html"],
      ["big.html", "maxFileKilobytes"],
      ["missing.html", "No file"],
    ];
    for (const [path, why] of cases) {
      const result = await tool(box, { path });
      expect([path, result.status, result.text.includes(why)]).toEqual([path, "refused", true]);
    }
    expect(box.engineCalls()).toEqual([]);
  });

  it("refuses a url and a path together", async () => {
    const result = await tool(app(), { url: "http://localhost/", path: "public/index.html" });
    expect(result.status).toBe("refused");
    expect(result.text).toContain("not both");
  });

  it("refuses when the package or the model tool is turned off", async () => {
    expect((await tool(app({ enabled: false }))).text).toContain("turned off");
    const off = app({ modelTool: false });
    expect((await tool(off)).text).toContain("modelTool");
    expect(off.engineCalls()).toEqual([]);
  });

  it("says what to install when no browser is found", async () => {
    const result = await tool(app({}, { engine: false }));
    expect(result.status).toBe("refused");
    expect(result.text).toContain("Install Google Chrome");
  });

  it("reports a browser that fails to start, and a page that cannot be loaded", async () => {
    const broken = app();
    broken.flag("fail");
    const failed = await tool(broken);
    expect(failed.status).toBe("refused");
    expect(failed.text).toContain("boom: no display");
    const down = app({ defaultUrl: "http://localhost:1/?refused.test" });
    expect((await tool(down)).text).toContain("ERR_CONNECTION_REFUSED");
  });

  it("does not report a page that sent the browser somewhere that was not asked for", async () => {
    const box = app();
    box.flag("moves", "https://elsewhere.example/");
    const result = await tool(box, { url: "http://localhost:3000/" });
    expect(result.status).toBe("refused");
    expect(result.text).toContain("elsewhere.example");
    expect(result.violations).toEqual([]);
  });

  it("stops the browser when the call is cancelled", async () => {
    const box = app();
    box.flag("slow");
    const controller = new AbortController();
    const pending = tool(box, {}, controller.signal);
    await new Promise((done) => setTimeout(done, 700));
    controller.abort();
    const result = await pending;
    expect(result.status).toBe("refused");
    expect(result.text).toContain("cancelled");
  });

  it("says plainly when nothing is wrong, without claiming the page is accessible", async () => {
    const box = app();
    box.plant({ rules: {} });
    const result = await tool(box);
    expect(result.total).toBe(0);
    expect(result.violations).toEqual([]);
    expect(result.text).toContain("No violations");
    expect(result.text).toContain("still need a person");
  });

  it("keeps only known rules and plain bounded text from the page", async () => {
    const box = app();
    box.plant({
      rules: {
        "image-alt": { count: 1, nodes: [node("#a\u0007b", "x".repeat(5000), "d".repeat(500))] },
        "not-a-rule": { count: 9, nodes: [node("#x")] },
      },
      failed: ["image-alt", "made-up"],
    });
    const result = await tool(box);
    expect(result.violations.map((item) => item.rule)).toEqual(["image-alt"]);
    const shown = result.violations[0]?.nodes[0];
    expect(shown?.selector).toBe("#a b");
    expect(shown?.snippet.length).toBeLessThanOrEqual(300);
    expect(shown?.detail.length).toBeLessThanOrEqual(160);
    expect(result.text).toContain("could not run: image-alt");
    expect(result.text).not.toContain("made-up");
  });

  it("keeps the result under the host's answer cap, most severe rules first", async () => {
    const box = app({ toolRules: 50, toolNodes: 10, nodesPerRule: 50, snippetChars: 1000 });
    const rules: Planted["rules"] = {};
    for (const info of CATALOG)
      rules[info.id] = {
        count: 60,
        nodes: Array.from({ length: 50 }, (_, at) =>
          node(`body > div:nth-of-type(${at + 1}) > span`, `<span>${"w".repeat(900)}</span>`, "d"),
        ),
      };
    box.plant({ rules });
    const result = await tool(box);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(16 * 1024);
    expect(result.violations[0]?.impact).toBe("critical");
    expect(result.violations.length).toBeGreaterThan(5);
    expect(result.text).toContain("most severe");
  });
});

describe("a11y.audit settings", () => {
  it("minImpact and disabledRules decide which rules run and what is reported", async () => {
    const all = app();
    await tool(all);
    const every = all.pageOptions().rules;
    expect(every).toContain("duplicate-id");
    const serious = app({ minImpact: "serious", disabledRules: ["image-alt"] });
    const result = await tool(serious);
    const wanted = serious.pageOptions().rules;
    expect(wanted).not.toContain("duplicate-id");
    expect(wanted).not.toContain("image-alt");
    expect(wanted).toContain("color-contrast");
    expect(result.violations.map((item) => item.rule)).toEqual(["color-contrast"]);
  });

  it("the contrast thresholds, limits and snippet length reach the page code in the units it uses", async () => {
    const box = app({ contrastNormal: 30, contrastLarge: 40, nodesPerRule: 7, snippetChars: 90 });
    await tool(box);
    expect(box.pageOptions()).toMatchObject({
      contrastNormal: 3,
      contrastLarge: 4,
      nodes: 7,
      snippet: 90,
    });
  });

  it("toolRules and toolNodes limit what the model is told", async () => {
    const wide = await tool(app({ toolNodes: 2 }));
    expect(wide.violations[0]?.nodes).toHaveLength(2);
    const narrow = await tool(app({ toolNodes: 1, toolRules: 2 }));
    expect(narrow.violations[0]?.nodes).toHaveLength(1);
    expect(narrow.violations.map((item) => item.rule)).toEqual(["image-alt", "color-contrast"]);
    expect(narrow.text).toContain("Only the 2 most severe of 3");
    const none = await tool(app({ toolNodes: 0 }));
    expect(none.violations[0]?.nodes).toEqual([]);
  });

  it("nodesPerRule caps what is kept even when the page found more", async () => {
    const box = app({ nodesPerRule: 1, toolNodes: 5 });
    const result = await tool(box);
    expect(result.violations[0]?.nodes).toHaveLength(1);
    expect(result.violations[0]?.count).toBe(4);
  });
});
