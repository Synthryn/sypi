import { afterEach, expect, it } from "vitest";
import { cleanup, workspace } from "./fixture.ts";
import { app, flat } from "./helpers.ts";

afterEach(cleanup);

it("/licenses shows counts, the license table, the filters and the offenders first", async () => {
  const box = app(workspace());
  await box.command();
  expect(box.badges()).toEqual(
    expect.arrayContaining(["21 packages", "3 copyleft", "2 unknown", "npm 13", "python 4"]),
  );
  expect(box.badges()).not.toContain("0 denied");
  expect(box.table("per-license")[0]).toEqual(["MIT", "5", "● ok"]);
  const rows = box.table("list");
  expect(rows).toHaveLength(5);
  expect(rows.map((row) => row[0]?.split(" ")[1])).toEqual([
    "unknown",
    "unknown",
    "copyleft",
    "copyleft",
    "copyleft",
  ]);
  expect(box.buttons()).toEqual(
    expect.arrayContaining([
      "eco:all",
      "eco:npm",
      "eco:go",
      "status:all",
      "status:offenders",
      "status:denied",
      "license:",
      "license:MIT",
      "pick:0",
      "refresh",
      "export:notices",
      "export:csv",
      "export:json",
    ]),
  );
});

it("the status, ecosystem and license buttons change the table", async () => {
  const box = app(workspace());
  await box.command();
  await box.press("status:all");
  expect(box.table("list")).toHaveLength(15);
  expect(box.texts().join("\n")).toContain("6 more: raise panelRows");
  await box.press("eco:go");
  expect(box.table("list").map((row) => row[1])).toEqual([
    "github.com/BurntSushi/toml",
    "golang.org/x/text",
  ]);
  expect(box.table("per-license").map((row) => row[0])).toEqual(["BSD-3-Clause", "MIT"]);
  await box.press("eco:all");
  await box.press("license:MIT");
  expect(new Set(box.table("list").map((row) => row[3]))).toEqual(new Set(["MIT"]));
  await box.press("license:");
  await box.press("status:copyleft");
  expect(box.table("list").map((row) => row[1])).toEqual(["gplcrate", "gpl-pkg", "old_pkg"]);
  await box.press("status:denied");
  expect(box.texts().join("\n")).toContain("No package matches this filter.");
});

it("arguments pick the ecosystem, the verdict and a name: /licenses npm all gpl", async () => {
  const box = app(workspace());
  await box.command("npm all gpl");
  expect(box.table("list").map((row) => row[1])).toEqual(["gpl-pkg"]);
  await box.command("cargo");
  expect(box.table("list").map((row) => row[1])).toEqual(["gplcrate"]);
  await box.command("");
  expect(box.table("list")).toHaveLength(5);
});

it("a pressed row shows its license, why, and buttons to open the file and ask the agent", async () => {
  const box = app(workspace());
  await box.command("npm");
  await box.press("pick:2");
  const detail = flat(box.latest()).find((node) => node.nodeId === "selected");
  expect(detail?.kind === "group" && detail.label).toBe("gpl-pkg 3.0.0");
  expect(box.texts().join("\n")).toContain("copyleft: GPL-3.0-only is copyleft");
  const ids = box.buttons();
  expect(
    ids.some((id) => id.startsWith("client:edit:") && id.endsWith("/node_modules/gpl-pkg/LICENSE")),
  ).toBe(true);
  expect(ids).toContain(
    "client:insert:Replace gpl-pkg@3.0.0 (GPL-3.0-only) or explain how to comply: GPL-3.0-only is copyleft",
  );
  expect(ids).toContain("client:copy:gpl-pkg@3.0.0");
});

it("the ask template, glyphs, rows and file names are settings", async () => {
  const box = app(workspace());
  await box.command("npm");
  await box.press("pick:2");
  box.setConfig({
    askTemplate: "Why {name}? {license}",
    copyleftGlyph: "C!",
    panelRows: 2,
    licenseRows: 3,
    noticesFile: "NOTICE.md",
    csvFile: "deps.csv",
  });
  await box.press("refresh");
  expect(box.table("list")).toHaveLength(2);
  expect(box.texts().join("\n")).toContain("1 more: raise panelRows");
  expect(box.table("per-license")).toHaveLength(3);
  expect(box.labels()).toContain("Notices (NOTICE.md)");
  expect(box.labels()).toContain("CSV (deps.csv)");
  await box.press("status:copyleft");
  expect(box.table("list")[0]?.[0]).toBe("C! copyleft");
  await box.press("pick:0");
  expect(box.buttons().some((id) => id.startsWith("client:insert:Why "))).toBe(true);
});

it("the question is cut to fit the button's id", async () => {
  const box = app(workspace(), {
    deny: ["BSD-3-Clause"],
    askTemplate: `Please look at {name}@{version} ${"x".repeat(160)} {why}`,
  });
  await box.command("go denied");
  await box.press("pick:0");
  const ask = box.buttons().find((id) => id.startsWith("client:insert:")) ?? "";
  expect(Buffer.byteLength(ask)).toBeLessThanOrEqual(240);
  expect(ask).toContain("golang.org/x/text@v0.3.0");
  expect(ask.endsWith("…")).toBe(true);
});

it("a client that draws no tables or badges still gets the data as text", async () => {
  const plain = app(workspace(), {}, { drawn: false });
  await plain.command();
  expect(plain.table("list")).toEqual([]);
  expect(plain.badges()).toEqual([]);
  expect(plain.texts().join("\n")).toContain("3 copyleft");
  expect(plain.texts().join("\n")).toContain("gpl-pkg");
});

it("says so when the plugin is off or nothing is installed", async () => {
  const off = app(workspace(), { enabled: false });
  await off.command();
  expect(off.texts().join("\n")).toContain("turned off");
  const none = app(workspace(), { ecosystems: ["go"], goModCache: "/nonexistent" });
  await none.command();
  expect(none.texts().join("\n")).toContain("No installed dependencies were found.");
  expect(none.texts().join("\n")).toContain("3 modules in go.sum are not downloaded");
});
