import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { PluginHookTool } from "@synthryn/sypi/sdk/hooks";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { Host, type Request } from "../src/host.ts";
import { Panel } from "../src/panel.ts";
import { AutoFormat, checkedInput, Refusal, type Outcome } from "../src/service.ts";
import { makeWorkspace, TIDY, UNTIDY } from "./fixture.ts";

const ws = makeWorkspace();
afterAll(() => ws.remove());
ws.install("fmt");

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
  package: { id: "auto-format" },
} as unknown as PluginHostInstance;
const MAPPING = { "*": ["fmt", "--write", "{file}"] };

let config: unknown = { mapping: MAPPING, preferLocal: true, detect: false, timeoutSeconds: 60 };
let revision = 0;
/** The configuration revision the host currently serves. */
let served = scope.configRevision;
const published: { view: { root: { children: unknown[] }; fallback: { text: string } } }[] = [];
const request = ((method: string, params: { effect?: { delivery: never } }) => {
  if (method === "host.configuration.read")
    return Promise.resolve({ configRevision: served, configuration: config });
  if (method === "host.effect.admit") {
    if (params.effect) published.push(params.effect.delivery);
    return Promise.resolve({ actionId: "a", actionRevision: "r", remainingMs: 1000 });
  }
  if (method === "host.effect.execute")
    return Promise.resolve({ status: "completed", value: { revision: `v${++revision}` } });
  throw new Error(`Unexpected host call ${method}`);
}) as unknown as Request;

let app: AutoFormat;
/** Each test gets fresh state and its own configuration revision so the settings cache cannot leak. */
let current = scope;
beforeEach(() => {
  const host = new Host(instance, request);
  app = new AutoFormat(host, new Panel(host, { registrationId: "view", revision: "v0" }), ws.root);
  published.length = 0;
  config = { mapping: MAPPING, preferLocal: true, detect: false, timeoutSeconds: 60 };
  served = scope.configRevision;
  current = scope;
});

const edit = (path: string): PluginHookTool => ({
  kind: "edit",
  callId: `c-${path}`,
  path,
  expectedRevision: "sha256:x",
  replacement: "",
});
const write = (path: string): PluginHookTool => ({
  kind: "write",
  callId: `w-${path}`,
  path,
  mode: "create",
  expectedRevision: null,
  content: "",
});
const before = (tool: PluginHookTool, at = current) =>
  app.hook("occ", {
    phase: "tool.before_effect",
    scope: at,
    run: { kind: "root" },
    batchId: "b",
    tool,
  });
let requests = 0;
const nextRequest = (
  at = current,
  instructions: string[] = ["base"],
  requestId = `q${++requests}`,
) =>
  app.hook("occ", {
    phase: "model.before_request",
    scope: at,
    run: { kind: "root" },
    requestId,
    instructions,
  });
const said = (outcome: Outcome) =>
  outcome.status === "replaced" ? outcome.value.instructions.slice(1).join("\n") : "";
const fresh = (changes: Partial<PluginHostScope>): PluginHostScope => ({ ...scope, ...changes });
/** Switches to new settings, as a profile save would: a new configuration revision. */
const withConfig = (value: unknown) => {
  config = value;
  served = `rev-${++revision}`;
  current = fresh({ configRevision: served });
};

describe("after an edit or write", () => {
  it("formats the file before the next model request and tells that request the diff", async () => {
    ws.write("src/a.ts", "const a = [1,2];\n");
    await before(edit("src/a.ts"));
    ws.write("src/a.ts", UNTIDY);
    const outcome = await nextRequest();
    expect(ws.read("src/a.ts")).toBe(TIDY);
    expect(outcome).toMatchObject({ status: "replaced" });
    const text = said(outcome);
    expect(text).toContain("src/a.ts: reformatted by fmt (+2 −2)");
    expect(text).toContain("+const a = [1, 2, 3];");
    expect(text).toContain("Base your next edit on this formatted version");
    // The base instructions are kept and the note is added after them.
    expect(outcome.status === "replaced" && outcome.value.instructions[0]).toBe("base");
  });

  it("formats a file the agent created with write, in a folder that did not exist", async () => {
    await before(write("new/dir/b.ts"));
    ws.write("new/dir/b.ts", UNTIDY);
    expect(said(await nextRequest())).toContain("new/dir/b.ts: reformatted");
  });

  it("accepts an absolute path and refuses to touch anything outside the workspace", async () => {
    await before(edit(`${ws.root}/src/abs.ts`));
    await before(edit("../outside.ts"));
    await before(edit("/etc/hosts"));
    ws.write("src/abs.ts", UNTIDY);
    const text = said(await nextRequest());
    expect(text).toContain("src/abs.ts");
    expect(text).not.toContain("outside");
    expect(text).not.toContain("hosts");
  });

  it("does nothing for a change that did not happen (the file is as it was)", async () => {
    ws.write("src/same.ts", UNTIDY);
    await before(edit("src/same.ts"));
    expect(await nextRequest()).toEqual({ status: "unchanged" });
    expect(ws.read("src/same.ts")).toBe(UNTIDY);
  });

  it("notes a change once: the request after it is untouched", async () => {
    ws.write("src/once.ts", "x\n");
    await before(edit("src/once.ts"));
    ws.write("src/once.ts", UNTIDY);
    expect((await nextRequest()).status).toBe("replaced");
    expect(await nextRequest()).toEqual({ status: "unchanged" });
  });

  it("gives every ask of one request the same note and formats once", async () => {
    ws.write("src/twice.ts", "x\n");
    await before(edit("src/twice.ts"));
    ws.write("src/twice.ts", UNTIDY);
    const first = await nextRequest(current, ["base"], "same");
    const second = await nextRequest(current, ["base"], "same");
    expect(said(second)).toBe(said(first));
    expect(said(first)).toContain("src/twice.ts: reformatted");
    expect(
      ws.calls("node_modules/.bin").filter((c) => c.at(-1)?.endsWith("/src/twice.ts")),
    ).toHaveLength(1);
    // The next request is a new one: it has nothing to say.
    const next = await app.hook("occ", {
      phase: "model.before_request",
      scope: current,
      run: { kind: "root" },
      requestId: "q2",
      instructions: ["base"],
    });
    expect(next).toEqual({ status: "unchanged" });
  });

  it("keeps each run's changes to itself: a child run's request does not take the parent's", async () => {
    ws.write("src/own.ts", "x\n");
    await before(edit("src/own.ts"));
    ws.write("src/own.ts", UNTIDY);
    const child = { ...scope, runId: "child-run" } as PluginHostScope;
    expect(await nextRequest(child)).toEqual({ status: "unchanged" });
    expect((await nextRequest()).status).toBe("replaced");
  });

  it("stays silent when the file was already formatted", async () => {
    ws.write("src/ok.ts", "x\n");
    await before(edit("src/ok.ts"));
    ws.write("src/ok.ts", TIDY);
    expect(await nextRequest()).toEqual({ status: "unchanged" });
  });

  it("tells the model when the formatter failed, without a diff", async () => {
    ws.write("src/broken.ts", "x\n");
    await before(edit("src/broken.ts"));
    ws.write("src/broken.ts", "fail: syntax\n");
    expect(said(await nextRequest())).toContain(
      "src/broken.ts: fmt failed: syntax error at line 1",
    );
  });

  it("never fails the request: a broken setting leaves it unchanged", async () => {
    withConfig({ timeoutSeconds: 0 });
    ws.write("src/cfg.ts", "x\n");
    await before(edit("src/cfg.ts"));
    ws.write("src/cfg.ts", UNTIDY);
    expect(await nextRequest()).toEqual({ status: "unchanged" });
    expect(ws.read("src/cfg.ts")).toBe(UNTIDY);
  });
});

describe("settings", () => {
  async function untidyEdit(name: string, tool = edit) {
    ws.write(name, "x\n");
    await before(tool(name));
    ws.write(name, UNTIDY);
  }

  it("enabled:false formats nothing automatically", async () => {
    withConfig({
      mapping: MAPPING,
      preferLocal: true,
      detect: false,
      timeoutSeconds: 60,
      enabled: false,
    });
    await untidyEdit("s/en.ts");
    expect(await nextRequest()).toEqual({ status: "unchanged" });
    expect(ws.read("s/en.ts")).toBe(UNTIDY);
  });

  it("events picks which kinds of change trigger a format", async () => {
    withConfig({
      mapping: MAPPING,
      preferLocal: true,
      detect: false,
      timeoutSeconds: 60,
      events: ["write"],
    });
    await untidyEdit("s/ev1.ts", edit);
    expect(await nextRequest()).toEqual({ status: "unchanged" });
    await untidyEdit("s/ev2.ts", write);
    expect(said(await nextRequest())).toContain("s/ev2.ts");
    expect(ws.read("s/ev1.ts")).toBe(UNTIDY);
  });

  it("report:summary names the files without the diff, report:off says nothing at all", async () => {
    withConfig({
      mapping: MAPPING,
      preferLocal: true,
      detect: false,
      timeoutSeconds: 60,
      report: "summary",
    });
    await untidyEdit("s/sum.ts");
    const text = said(await nextRequest());
    expect(text).toContain("s/sum.ts: reformatted by fmt");
    expect(text).not.toContain("+const a");
    withConfig({
      mapping: MAPPING,
      preferLocal: true,
      detect: false,
      timeoutSeconds: 60,
      report: "off",
    });
    await untidyEdit("s/off.ts");
    expect(await nextRequest()).toEqual({ status: "unchanged" });
    expect(ws.read("s/off.ts")).toBe(TIDY);
  });

  it("reportChars cuts the diff and counts what it left out", async () => {
    withConfig({
      mapping: MAPPING,
      preferLocal: true,
      detect: false,
      timeoutSeconds: 60,
      reportChars: 200,
    });
    ws.write("s/long.ts", "x\n");
    await before(edit("s/long.ts"));
    ws.write("s/long.ts", Array.from({ length: 60 }, (_, n) => `v${n},${n}`).join("\n"));
    const text = said(await nextRequest());
    expect(text).toMatch(/… \(\d+ more diff lines? not shown\)/u);
    expect(text.length).toBeLessThan(1200);
  });

  it("ignore keeps a path out of the automatic run", async () => {
    withConfig({
      mapping: MAPPING,
      preferLocal: true,
      detect: false,
      timeoutSeconds: 60,
      ignore: ["s/skip/**"],
    });
    await untidyEdit("s/skip/i.ts");
    expect(await nextRequest()).toEqual({ status: "unchanged" });
    expect(ws.read("s/skip/i.ts")).toBe(UNTIDY);
  });
});

describe("the format.run tool", () => {
  it("formats the named files and returns a reader-shaped result whose text is the diff", async () => {
    ws.write("t/a.ts", UNTIDY);
    ws.write("t/b.ts", TIDY);
    const result = (await app.invoke("occ", current, { paths: ["t/a.ts", "t/b.ts"] })) as Record<
      string,
      unknown
    >;
    expect(result).toMatchObject({
      type: "format",
      summary: "formatted 1 file, 1 already clean",
      count: 2,
      formatted: 1,
      failed: 0,
      columns: ["file", "formatter", "result"],
      rows: [
        ["t/a.ts", "fmt", "+2 −2"],
        ["t/b.ts", "fmt", "unchanged"],
      ],
    });
    expect(String(result["text"])).toMatch(/^diff --git a\/t\/a\.ts b\/t\/a\.ts\n--- a\//u);
    expect(ws.read("t/a.ts")).toBe(TIDY);
  });

  it("refuses paths outside the workspace and folders, before running anything", async () => {
    ws.write("t/dir/x.ts", UNTIDY);
    await expect(app.invoke("occ", current, { paths: ["../x.ts"] })).rejects.toThrow(Refusal);
    await expect(app.invoke("occ", current, { paths: ["t/dir"] })).rejects.toThrow(/not a file/u);
    await expect(app.invoke("occ", current, { paths: ["nope.ts"] })).rejects.toThrow(
      /not a file inside the workspace/u,
    );
    expect(ws.read("t/dir/x.ts")).toBe(UNTIDY);
  });

  it("validates its input against the schema", () => {
    expect(checkedInput({})).toEqual([]);
    expect(() => checkedInput({ paths: "a" })).toThrow(Refusal);
    expect(() => checkedInput({ paths: [1] })).toThrow(Refusal);
    expect(() => checkedInput({ command: "rm -rf /" })).toThrow(Refusal);
  });

  it("with no paths formats the files the agent changed in this session", async () => {
    ws.write("t/seen.ts", "x\n");
    await before(edit("t/seen.ts"), fresh({ runId: "other" }));
    ws.write("t/seen.ts", UNTIDY);
    ws.write("t/unseen.ts", UNTIDY);
    const result = (await app.invoke("occ", current, {})) as { rows: string[][] };
    expect(result.rows.map((row) => row[0])).toEqual(["t/seen.ts"]);
    expect(ws.read("t/unseen.ts")).toBe(UNTIDY);
  });

  it("without any session change falls back to the files git reports as changed", async () => {
    const repo = makeWorkspace();
    try {
      repo.install("fmt");
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo.root, stdio: "ignore" });
      repo.write("g/tracked.ts", TIDY);
      repo.write(".gitignore", "node_modules\n");
      git("init", "-q");
      git("add", ".");
      git("-c", "user.email=a@b", "-c", "user.name=n", "commit", "-qm", "base");
      writeFileSync(`${repo.root}/g/tracked.ts`, UNTIDY);
      repo.write("g/new.ts", UNTIDY);
      const host = new Host(instance, request);
      const there = new AutoFormat(
        host,
        new Panel(host, { registrationId: "v", revision: "v0" }),
        repo.root,
      );
      const result = (await there.invoke("occ", current, {})) as { rows: string[][] };
      expect(
        result.rows.map((row) => row.at(0) ?? "").toSorted((a, b) => a.localeCompare(b)),
      ).toEqual(["g/new.ts", "g/tracked.ts"]);
      expect(repo.read("g/tracked.ts")).toBe(TIDY);
    } finally {
      repo.remove();
    }
  });
});

describe("/format", () => {
  it("formats the named files and publishes a panel with the summary, files and diff", async () => {
    ws.write("p/a.ts", UNTIDY);
    ws.write("p/b.ts", TIDY);
    const output = await app.command("occ", current, "p/a.ts p/b.ts");
    expect(output).toEqual({ status: "formatted 1 file, 1 already clean" });
    const panel = published.at(-1)?.view;
    const text = JSON.stringify(panel?.root.children);
    expect(panel?.fallback.text).toBe("✓ formatted 1 file, 1 already clean");
    expect(text).toContain("p/a.ts: reformatted by fmt (+2 −2)");
    expect(text).toContain("p/b.ts: already formatted (fmt)");
    expect(text).toContain("+const a = [1, 2, 3];");
  });

  it("lists earlier runs, automatic ones included", async () => {
    ws.write("p/auto.ts", "x\n");
    await before(edit("p/auto.ts"));
    ws.write("p/auto.ts", UNTIDY);
    await nextRequest();
    ws.write("p/c.ts", UNTIDY);
    await app.command("occ", current, "p/c.ts");
    const text = JSON.stringify(published.at(-1)?.view.root.children);
    expect(text).toMatch(/\d\d:\d\d:\d\d automatic: formatted 1 file/u);
  });

  it("works while the automatic run is switched off", async () => {
    withConfig({
      mapping: MAPPING,
      preferLocal: true,
      detect: false,
      timeoutSeconds: 60,
      enabled: false,
    });
    ws.write("p/off.ts", UNTIDY);
    await app.command("occ", current, "p/off.ts");
    expect(ws.read("p/off.ts")).toBe(TIDY);
  });
});
