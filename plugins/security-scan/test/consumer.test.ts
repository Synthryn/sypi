import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { checkedInput, Refusal, SecurityConsumer, type Request } from "../src/consumer.ts";
import { ghToken, makeWorkspace } from "./fixture.ts";

const workspace = makeWorkspace();
const state = mkdtempSync(join(tmpdir(), "sypi-security-state-"));
afterAll(() => {
  workspace.remove();
  rmSync(state, { recursive: true, force: true });
});
const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "op",
  generation: "generation",
  configRevision: "rev",
} as PluginHostScope;
const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "security-scan" },
} as unknown as PluginHostInstance;

let settings: unknown = null;
const published: { view: { root: { children: unknown[] } } }[] = [];
const request = (async (method: string, params: Record<string, unknown>) => {
  if (method === "host.configuration.read")
    return { configRevision: "rev", configuration: settings };
  if (method === "host.effect.admit")
    return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
  if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
  throw new Error(`Unexpected host call ${method} ${JSON.stringify(params)}`);
}) as Request;
const spy: Request = ((method: string, params: { effect?: { delivery: never } }) => {
  if (method === "host.effect.admit" && params.effect) published.push(params.effect.delivery);
  return request(method as never, params as never);
}) as Request;
const consumer = new SecurityConsumer(
  instance,
  spy,
  { registrationId: "r", revision: "v1" },
  workspace.root,
  state,
);

const scanned = async (input: Record<string, unknown> = {}) =>
  (await consumer.invoke("occ", scope, "security.scan", input as never)) as {
    count: number;
    matches: { path: string }[];
  };

const labels = (nodes: unknown[]) => (nodes as { nodeId: string }[]).map((n) => n.nodeId);

describe("security.scan", () => {
  it("reads the package settings on every call", async () => {
    settings = null;
    const all = await scanned();
    settings = { minSeverity: "critical" };
    const critical = await scanned();
    settings = {
      ignore: ["node_modules", "src", "app", "cmd", "scripts", ".env", "config"],
      minSeverity: "low",
    };
    const none = await scanned();
    expect(critical.count).toBeLessThan(all.count);
    expect(critical.count).toBeGreaterThan(0);
    expect(none.count).toBe(0);
    settings = null;
  });

  it("refuses bad input and a bad configuration", async () => {
    expect(() => checkedInput({ path: "../x" })).toThrow(Refusal);
    expect(() => checkedInput({ path: "/etc" })).toThrow(Refusal);
    expect(() => checkedInput({ categories: ["other"] })).toThrow(Refusal);
    expect(() => checkedInput({ categories: ["dependencies"] })).toThrow(Refusal);
    expect(() => checkedInput({ extra: 1 })).toThrow(Refusal);
    expect(checkedInput({ path: "src", categories: ["code"] })).toEqual({
      path: "src",
      categories: ["code"],
    });
    settings = { maxFindings: 0 };
    await expect(scanned()).rejects.toThrow(/maxFindings/u);
    settings = null;
  });

  it("limits to the requested categories", async () => {
    const result = await scanned({ categories: ["secrets"] });
    const paths = result.matches.map((m) => m.path);
    expect(paths).toContain(".env");
    expect(paths).not.toContain("scripts/install.sh");
  });
});

describe("/security", () => {
  it("publishes a panel grouped by severity, and the button scans again", async () => {
    published.length = 0;
    await consumer.command("occ", scope);
    const first = published[0]?.view.root.children ?? [];
    expect(labels(first)).toEqual(
      expect.arrayContaining([
        "summary",
        "severity:critical",
        "severity:high",
        "advisories",
        "rescan",
      ]),
    );
    const result = await consumer.action({
      occurrenceId: "occ",
      scope,
      nodeId: "rescan",
      value: { kind: "press" },
    } as never);
    expect(result.status).toBe("Scanned again.");
    expect(published).toHaveLength(2);
  });
});

describe("@security-scan", () => {
  // Its own state folder, so the scans above do not count.
  const own = mkdtempSync(join(tmpdir(), "sypi-security-own-"));
  afterAll(() => rmSync(own, { recursive: true, force: true }));
  const mine = new SecurityConsumer(
    instance,
    spy,
    { registrationId: "r", revision: "v1" },
    workspace.root,
    own,
  );
  const scan = async (input: Record<string, unknown> = {}) =>
    (await mine.invoke("occ", scope, "security.scan", input as never)) as { count: number };
  const read = async (path: string, query = "") =>
    ((await mine.invoke("occ", scope, "address", { path, query })) as { text: string }).text;

  it("says there is nothing yet before any scan was stored, and lists the views", async () => {
    expect(await read("scans")).toMatch(/No stored scans yet/u);
    expect(await read("")).toContain("@security-scan/scans/<id>/sarif");
  });

  it("keeps each scan and reads its summary, findings, finding, coverage, report and SARIF", async () => {
    settings = null;
    await scan();
    await scan({ categories: ["secrets"], path: "src" });
    const list = await read("scans");
    expect(list).toContain("s2 |");
    expect(list).toContain("s1 |");
    expect(await read("scans/latest")).toContain("Scan s2:");
    expect(await read("scans/s1")).toContain("categories: secrets, code");

    const table = await read("scans/s1/findings", "severity=critical");
    expect(table).toMatch(/f\d+ \| critical \|/u);
    expect(table).not.toMatch(/\| high \|/u);
    const id = /^(f\d+) \| critical/mu.exec(table)?.[1] ?? "";
    const one = await read(`scans/s1/findings/${id}`);
    expect(one).toContain("fix:");
    expect(one).not.toContain(ghToken);
    expect(await read("scans/s1/findings", "category=secrets&limit=1")).toContain("the first 1");

    const coverage = await read("scans/s2/coverage");
    expect(coverage).toContain("scope: src");
    expect(coverage).toMatch(/files by extension: ts 1/u);
    expect(coverage).not.toContain("node_modules/dep");
    expect(await read("scans/s1/report")).toMatch(/## critical \(\d+\)/u);

    const sarif = JSON.parse(await read("scans/s1/sarif")) as {
      version: string;
      runs: {
        results: {
          ruleId: string;
          locations: { physicalLocation: { region: { startLine: number } } }[];
        }[];
      }[];
    };
    expect(sarif.version).toBe("2.1.0");
    const results = sarif.runs[0]?.results ?? [];
    expect(results.length).toBe((await scan()).count);
    expect(results[0]?.locations[0]?.physicalLocation.region.startLine).toBeGreaterThan(0);
  });

  it("pages a findings table larger than one host string and rebuilds it from the pages", async () => {
    settings = null;
    const many = join(workspace.root, "src", "many.ts");
    writeFileSync(many, Array.from({ length: 400 }, (_, i) => `eval(input${i});`).join("\n"));
    try {
      await scan();
      const whole = "scans/latest/findings";
      const first = await read(whole, "limit=1000");
      expect(first).toMatch(/\[reply cut: bytes 0-\d+ of \d+; continue with \?offset=\d+/u);
      let rebuilt = "";
      let query = "limit=1000";
      for (;;) {
        const text = await read(whole, query);
        expect(Buffer.byteLength(text)).toBeLessThanOrEqual(16_384);
        const cut = /\n\[reply cut: bytes \d+-\d+ of \d+; continue with \?offset=(\d+)/u.exec(text);
        rebuilt += cut ? text.slice(0, cut.index) : text;
        if (!cut) break;
        query = `limit=1000&offset=${cut[1]}`;
      }
      expect(rebuilt.split("\n").filter((line) => /^f\d+ \|/u.test(line)).length).toBeGreaterThan(
        400,
      );
      await expect(read(whole, "offset=99999999")).rejects.toThrow(/past the end/u);
    } finally {
      rmSync(many);
    }
  });

  it("lists stored scans as readable addresses", async () => {
    const entries = async () =>
      (
        (await mine.invoke("occ", scope, "address-list", { path: "", query: "" })) as {
          entries: { path: string }[];
        }
      ).entries.map((entry) => entry.path);
    const before = await entries();
    settings = null;
    await scan();
    const after = await entries();
    expect(after).toHaveLength(before.length + 1);
    expect(await read(after[0] as string)).toContain("Scan ");
  });

  it("refuses an unknown scan, finding or view, and a scan id that is a path", async () => {
    await expect(read("scans/s999")).rejects.toThrow(/No stored scan/u);
    await expect(read("scans/../x")).rejects.toThrow(/No stored scan/u);
    await expect(read("scans/s1/findings/f999999")).rejects.toThrow(/no finding/u);
    await expect(read("scans/s1/other")).rejects.toThrow(/@security-scan\/scans/u);
    await expect(read("scans/s1/findings", "severity=bad")).rejects.toThrow(/severity is one of/u);
    expect(await read("scans/s1")).toContain("Scan s1:");
  });

  it("keeps only the newest twenty scans", async () => {
    for (let i = 0; i < 20; i++) await scan({ path: "cmd" });
    const list = (await read("scans")).split("\n");
    expect(list.filter((line) => /^s\d+ \|/u.test(line))).toHaveLength(20);
    await expect(read("scans/s1")).rejects.toThrow(/No stored scan/u);
    expect(await read("scans/latest")).toContain("Scan s2");
  });
});

describe("security.validate", () => {
  const own = mkdtempSync(join(tmpdir(), "sypi-security-validate-"));
  const extra = makeWorkspace({
    "src/a.ts": "eval(one);\n",
    "src/b.ts": "eval(two);\n",
    "src/c.ts": "eval(three);\nconst x = 1;\n",
    "src/d.ts": "eval(four);\n",
  });
  afterAll(() => {
    rmSync(own, { recursive: true, force: true });
    extra.remove();
  });
  const mine = new SecurityConsumer(
    instance,
    spy,
    { registrationId: "r", revision: "v1" },
    extra.root,
    own,
  );
  const validate = async (input: Record<string, unknown> = {}) =>
    (await mine.invoke("occ", scope, "security.validate", input as never)) as {
      scan: string;
      checked: number;
      stillPresent: number;
      moved: number;
      fixed: number;
      fileGone: number;
      unchecked: number;
    };
  const read = async (path: string) =>
    ((await mine.invoke("occ", scope, "address", { path, query: "" })) as { text: string }).text;
  const evalLine = (name: string) => {
    const table = read("scans/latest/findings");
    return table.then((text) => text.split("\n").find((l) => l.includes(`src/${name}.ts`)) ?? "");
  };

  it("marks each finding still-present, moved, fixed or file-gone and saves it", async () => {
    settings = null;
    await mine.invoke("occ", scope, "security.scan", { path: "src" });
    const same = await validate();
    expect(same).toMatchObject({ moved: 0, fixed: 0, fileGone: 0 });
    expect(same.stillPresent).toBe(same.checked);

    writeFileSync(join(extra.root, "src/a.ts"), "// moved\n\neval(one);\n");
    writeFileSync(join(extra.root, "src/b.ts"), "const safe = 1;\n");
    writeFileSync(join(extra.root, "src/c.ts"), "const x = 1;\neval(three);\n");
    rmSync(join(extra.root, "src/d.ts"));
    const result = await validate({ scan: "s1" });
    expect(result).toMatchObject({ scan: "s1", moved: 2, fixed: 1, fileGone: 1 });
    expect(result.stillPresent).toBe(result.checked - 4);

    expect(await read("scans/s1")).toContain("2 moved, 1 fixed, 1 file gone");
    const id = /^(f\d+) \|.*src\/a\.ts/mu.exec(await evalLine("a"))?.[1] ?? "";
    expect(await read(`scans/s1/findings/${id}`)).toMatch(/where: src\/a\.ts:3\nstatus: moved/u);
  });

  it("refuses an unknown scan and a bad argument", async () => {
    await expect(validate({ scan: "s999" })).rejects.toThrow(Refusal);
    await expect(validate({ scan: 3 })).rejects.toThrow(Refusal);
    expect((await validate({ scan: "latest" })).checked).toBeGreaterThan(0);
  });

  it("validateOnScan rechecks the previous scan when a new one is made, and is off by default", async () => {
    const scan = () => mine.invoke("occ", scope, "security.scan", { path: "src" });
    settings = null;
    await scan(); // s2, while src/a.ts is "// moved ... eval(one)"
    writeFileSync(join(extra.root, "src/a.ts"), "ok\n");
    await scan(); // s3; off: s2 stays unvalidated
    expect(await read("scans/s2")).not.toContain("checked");
    settings = { validateOnScan: true };
    await scan(); // s4 validates s3
    settings = null;
    expect(await read("scans/s3")).toContain("Scan s3: 6 checked");
    writeFileSync(join(extra.root, "src/c.ts"), "ok\n");
    settings = { validateOnScan: true };
    await scan(); // s5 validates s4
    settings = null;
    expect(await read("scans/s4")).toMatch(
      /Scan s4: \d+ checked, \d+ still present, 0 moved, 1 fixed/u,
    );
  });

  it("reports a file that became a symlink as unchecked, and a file really fixed as fixed", async () => {
    settings = null;
    writeFileSync(join(extra.root, "src/e.ts"), "eval(five);\n");
    writeFileSync(join(extra.root, "src/f.ts"), "eval(six);\n");
    await mine.invoke("occ", scope, "security.scan", { path: "src" });
    const before = await validate();
    expect(before).toMatchObject({ fixed: 0, unchecked: 0 });
    rmSync(join(extra.root, "src/e.ts"));
    symlinkSync(join(extra.root, "src/f.ts"), join(extra.root, "src/e.ts"));
    writeFileSync(join(extra.root, "src/f.ts"), "const safe = 1;\n");
    const after = await validate();
    expect(after).toMatchObject({ fixed: 1, unchecked: 1 });
    expect(after.stillPresent).toBe(before.stillPresent - 2);
    expect(await read("scans/latest")).toContain("1 fixed, 0 file gone, 1 unchecked");
  });
});
