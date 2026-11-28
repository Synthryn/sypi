import { writeFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { cleanup, workspace } from "./fixture.ts";
import { app } from "./helpers.ts";

afterEach(cleanup);

it("licenses.report counts every ecosystem and lists offenders worst first", async () => {
  const result = await app(workspace()).call({ status: "offenders" });
  expect(result.status).toBe("ok");
  expect(result.ecosystems).toEqual(
    expect.arrayContaining(["npm 13", "python 4", "cargo 2", "go 2"]),
  );
  const named = Object.fromEntries(result.rows.map((row) => [row[1], row]));
  expect(named["gpl-pkg"]).toEqual([
    "copyleft",
    "gpl-pkg",
    "3.0.0",
    "npm",
    "GPL-3.0-only",
    "GPL-3.0-only is copyleft",
  ]);
  expect(named["weird"]?.[0]).toBe("unknown");
  expect(named["none"]?.[4]).toBe("(none)");
  expect(named["mit-pkg"]).toBeUndefined();
  expect(result.copyleft).toBe(3);
  expect(result.unknown).toBe(2);
  expect(result.denied).toBe(0);
  expect(result.summary).toContain("0 denied, 3 copyleft, 2 unknown license");
  expect(result.text).toContain("copyleft  gpl-pkg@3.0.0 (npm) GPL-3.0-only");
});

it("the license table counts packages per license", async () => {
  const result = await app(workspace()).call({});
  const counts = Object.fromEntries(result.licenses.map(([name, count]) => [name, Number(count)]));
  expect(counts["MIT"]).toBe(5);
  expect(counts["BSD-3-Clause"]).toBe(3);
  expect(counts["MIT OR Apache-2.0"]).toBe(3);
});

it("filters by ecosystem, license, name and direct dependencies", async () => {
  const box = app(workspace());
  expect((await box.call({ ecosystem: "go" })).rows.map((row) => row[1])).toEqual([
    "github.com/BurntSushi/toml",
    "golang.org/x/text",
  ]);
  expect(new Set((await box.call({ license: "GPL-3.0-only" })).rows.map((row) => row[1]))).toEqual(
    new Set(["gpl-pkg", "gplcrate"]),
  );
  expect((await box.call({ license: "(none)" })).rows.map((row) => row[1])).toEqual(["none"]);
  expect((await box.call({ query: "SERDE" })).rows.map((row) => row[1])).toEqual(["serde"]);
  const direct = await box.call({ direct: true, ecosystem: "npm" });
  expect(new Set(direct.rows.map((row) => row[1]))).toEqual(
    new Set(["dual", "gpl-pkg", "mit-pkg"]),
  );
});

it("limit cuts the rows and says more exist", async () => {
  const result = await app(workspace()).call({ limit: 2 });
  expect(result.rows).toHaveLength(2);
  expect(result.truncated).toBe(true);
  expect(result.text).toContain("more: raise limit");
});

it("changing the policy settings changes the verdicts", async () => {
  const box = app(workspace());
  expect((await box.call()).denied).toBe(0);
  box.setConfig({ deny: ["GPL-*"], unknownAction: "allow" });
  const strict = await box.call();
  expect(strict.denied).toBe(3);
  expect(strict.unknown).toBe(0);
  expect(strict.rows[0]?.[0]).toBe("denied");
  box.setConfig({ allow: ["MIT", "ISC"] });
  const listed = await box.call({ status: "denied" });
  expect(listed.rows.map((row) => row[1])).toContain("@scope/apache");
  expect(listed.rows.map((row) => row[1])).not.toContain("mit-pkg");
  box.setConfig({ exceptions: ["@scope/*", "gpl-pkg"], copyleftAction: "deny" });
  const exempt = await box.call({ status: "denied" });
  expect(exempt.rows.map((row) => row[1])).not.toContain("gpl-pkg");
  expect(exempt.rows.map((row) => row[1])).toContain("gplcrate");
});

it("a scan is reused until rescan is asked for", async () => {
  const box = workspace();
  const tool = app(box);
  const before = await tool.call();
  writeFileSync(
    `${box.root}/node_modules/mit-pkg/package.json`,
    '{"name":"mit-pkg","version":"1.0.0","license":"GPL-3.0"}',
  );
  expect((await tool.call()).copyleft).toBe(before.copyleft);
  expect((await tool.call({ rescan: true })).copyleft).toBe(before.copyleft + 1);
});

it("a turned-off plugin refuses in the result, and an empty workspace says so", async () => {
  const off = await app(workspace(), { enabled: false }).call();
  expect(off).toMatchObject({ status: "refused", refused: true });
  const empty = await app(workspace(), { ecosystems: [] }).call();
  expect(empty.summary).toContain("No installed dependencies");
});

it("the license counts ignore the verdict filter, so offenders-only still shows how the rest is licensed", async () => {
  const result = await app(workspace()).call({ status: "offenders" });
  const counts = Object.fromEntries(result.licenses.map(([name, count]) => [name, Number(count)]));
  expect(result.rows).toHaveLength(5);
  expect(counts["MIT"]).toBe(5);
  expect(counts["GPL-3.0-only"]).toBe(2);
});
