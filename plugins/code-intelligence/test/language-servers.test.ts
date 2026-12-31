import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginHostInstance } from "@synthryn/sypi/sdk/host";
import { Backend, locate, type LaunchConsent } from "../src/backend.ts";
import { EditedFiles, isGlob, matchingFiles } from "../src/check.ts";
import { readProjectServers } from "../src/project-servers.ts";
import { launchConsent } from "../src/host-effect.ts";
import { DEFAULT_LIMITS, type Limits } from "../src/limits.ts";
import { APPLY_ACTION, Applier, RENAME_APPLY, RENAME_FILE } from "../src/lsp-apply.ts";
import type { Request } from "../src/panel.ts";
import { digest } from "../src/rewrite.ts";
import { present } from "../src/present.ts";

const fixture = fileURLToPath(new URL("./fixtures/push-server.mjs", import.meta.url));
const instance = { instanceId: "instance" } as unknown as PluginHostInstance;
const signal = () => new AbortController().signal;

let root = "";
let control = "";
let backend: Backend;
let savedPath: string | undefined;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-lsp-ws-")));
  control = realpathSync(mkdtempSync(join(tmpdir(), "sypi-lsp-ctl-")));
  savedPath = process.env["PATH"];
  backend = new Backend({
    workspace: root,
    servers: { lua: { command: process.execPath, args: [fixture, control] } },
  });
});
afterEach(async () => {
  await backend.dispose();
  process.env["PATH"] = savedPath;
  rmSync(root, { recursive: true, force: true });
  rmSync(control, { recursive: true, force: true });
});

const launches = () =>
  existsSync(join(control, "launches.log"))
    ? readFileSync(join(control, "launches.log"), "utf8").trim().split("\n").length
    : 0;
const recorded = (name: string): unknown => JSON.parse(readFileSync(join(control, name), "utf8"));
const put = (name: string, text: string) => writeFileSync(join(root, name), text);
const read = (name: string) => readFileSync(join(root, name), "utf8");

describe("line and symbol positions", () => {
  const text = "local count = count + count\nprint(count)\n";
  it("finds the column of a symbol, its Nth occurrence, and the first code of a bare line", () => {
    expect(locate(text, { line: 1, symbol: "count" })).toMatchObject({
      offset: 6,
      line: 0,
      character: 6,
      endCharacter: 11,
    });
    expect(locate(text, { line: 1, symbol: "count", occurrence: 3 })).toMatchObject({
      line: 0,
      character: 22,
    });
    expect(locate(text, { line: 2, symbol: "count" })).toMatchObject({ line: 1, character: 6 });
    expect(locate("  indented\n", { line: 1 })).toMatchObject({ line: 0, character: 2 });
    // A raw offset is taken as it is.
    expect(locate(text, { position: 14 })).toMatchObject({ line: 0, character: 14 });
  });
  it("says what is wrong instead of guessing", () => {
    expect(() => locate(text, { line: 9, symbol: "count" })).toThrow("Line 9 is outside the file");
    expect(() => locate(text, { line: 2, symbol: "nope" })).toThrow(
      'Symbol "nope" not found on line 2',
    );
    expect(() => locate(text, { line: 2, symbol: "count", occurrence: 2 })).toThrow(
      "occurs 1 time on line 2, not 2",
    );
  });
  it("reaches the server as that zero-based line and column", async () => {
    put("main.lua", text);
    const answer = await backend.invoke(
      "hover",
      { file: "main.lua", line: 2, symbol: "count" },
      signal(),
    );
    expect(recorded("position.json")).toEqual({ line: 1, character: 6 });
    expect(present("hover", { file: "main.lua" }, answer, root, 5)).toMatchObject({
      type: "hover",
      text: "word: count",
    });
    expect(recorded("opened.json")).toEqual({ languageId: "lua" });
  });
});

describe("a server that only pushes diagnostics", () => {
  it("surfaces what it publishes after an edit, and clears once the file is fixed", async () => {
    const edited = new EditedFiles();
    const check = () =>
      edited.check(backend, { files: ["main.lua"] }, signal(), {
        ...DEFAULT_LIMITS,
        diagnosticsPushWaitMs: 60_000,
      });
    put("main.lua", "local BAD = 1\n");
    const first = await check();
    expect(first).toMatchObject({ count: 1 });
    expect(JSON.stringify(first["rows"])).toContain("bad word");
    put("main.lua", "local good = 1\n");
    expect(await check()).toMatchObject({ count: 0 });
  });
  it("gives up after diagnosticsPushWaitMs when the server publishes nothing", async () => {
    writeFileSync(join(control, "silent"), "");
    put("main.lua", "local BAD = 1\n");
    await expect(
      backend.invoke("diagnostics", { file: "main.lua" }, signal(), {
        ...DEFAULT_LIMITS,
        diagnosticsPushWaitMs: 100,
      }),
    ).rejects.toThrow("published no diagnostics within 100 ms");
  });
});

describe("starting a server needs consent", () => {
  let bin = "";
  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), "sypi-lsp-bin-"));
    const program = join(bin, "lua-language-server");
    writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "${control}"\n`);
    chmodSync(program, 0o755);
    process.env["PATH"] = `${bin}${delimiter}${savedPath ?? ""}`;
    put("main.lua", "local count = 1\n");
  });
  afterEach(() => rmSync(bin, { recursive: true, force: true }));
  const bare = () => new Backend({ workspace: root });
  const hover = (who: Backend, limits: Limits, ask?: LaunchConsent) =>
    who.invoke("hover", { file: "main.lua", line: 1, symbol: "count" }, signal(), limits, ask);

  it("launches nothing when the person declines, and says so", async () => {
    const who = bare();
    const shown: { language: string; command: string; args: string[] }[] = [];
    await expect(
      hover(who, DEFAULT_LIMITS, async (server) => {
        shown.push(server);
        return false;
      }),
    ).rejects.toThrow("Declined");
    expect(shown).toHaveLength(1);
    expect(shown[0]?.language).toBe("lua");
    expect(shown[0]?.command.endsWith("lua-language-server")).toBe(true);
    expect(launches()).toBe(0);
    await who.dispose();
  });
  it("launches once the person agrees, and asks only once per session", async () => {
    const who = bare();
    let asked = 0;
    const ask: LaunchConsent = async () => {
      asked++;
      return true;
    };
    expect(await hover(who, DEFAULT_LIMITS, ask)).toMatchObject({ contents: { kind: "markdown" } });
    await hover(who, DEFAULT_LIMITS, ask);
    expect(asked).toBe(1);
    expect(launches()).toBe(1);
    await who.dispose();
  });
  it("never launches an unlisted server without an answer to ask", async () => {
    const who = bare();
    await expect(hover(who, DEFAULT_LIMITS)).rejects.toThrow("Consent required");
    expect(launches()).toBe(0);
    await who.dispose();
  });
  it("asks nothing and launches nothing when the command line is too long to be shown whole", async () => {
    mkdirSync(join(root, ".sypi"));
    const who = bare();
    put(
      ".sypi/lsp.json",
      JSON.stringify({
        servers: {
          lua: {
            command: "lua-language-server",
            args: ["--note", "x".repeat(800), "--then-something-else"],
          },
        },
      }),
    );
    const asked: string[] = [];
    const request = (async (method: string) => {
      asked.push(method);
      return {
        status: "completed",
        value: { outcome: "answered", selected: [], text: null, confirmed: true },
      };
    }) as unknown as Request;
    await expect(
      hover(who, DEFAULT_LIMITS, launchConsent(request, "instance", "occurrence", 1000)),
    ).rejects.toThrow("too long to be shown whole");
    expect(asked).toEqual([]);
    expect(launches()).toBe(0);
    await who.dispose();
  });
  it("does not even ask when serverPrompt is off, but a listed preset starts without asking", async () => {
    let asked = 0;
    const ask: LaunchConsent = async () => {
      asked++;
      return true;
    };
    const quiet = bare();
    await expect(hover(quiet, { ...DEFAULT_LIMITS, serverPrompt: false }, ask)).rejects.toThrow(
      "no external server",
    );
    expect(asked + launches()).toBe(0);
    await quiet.dispose();
    const listed = bare();
    await hover(listed, { ...DEFAULT_LIMITS, serverPresets: ["lua"] });
    expect(asked).toBe(0);
    expect(launches()).toBe(1);
    await listed.dispose();
  });
  it("reports a missing program instead of starting something else", async () => {
    process.env["PATH"] = "/nonexistent";
    const who = bare();
    put("main.zig", "const x = 1;\n");
    await expect(
      who.invoke("hover", { file: "main.zig", line: 1, symbol: "x" }, signal(), {
        ...DEFAULT_LIMITS,
        serverPresets: ["zig"],
      }),
    ).rejects.toThrow("zls is not installed");
    await who.dispose();
  });
});

/** Stands in for the host: approves or refuses each write and each dialog like the person would. */
function host(settings: Record<string, unknown> = {}) {
  const state = {
    written: [] as string[],
    dialogs: [] as string[],
    denied: new Set<string>(),
    confirm: true,
  };
  let admitted: { kind: string; [key: string]: unknown } = { kind: "" };
  const request = (async (method: string, params: Record<string, unknown>) => {
    if (method === "host.configuration.read")
      return { configRevision: "config", configuration: settings };
    if (method === "host.effect.admit") {
      admitted = params["effect"] as typeof admitted;
      return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
    }
    if (admitted.kind === "dialog.ask") {
      state.dialogs.push(String(admitted["title"]));
      return {
        status: "completed",
        value: { outcome: "answered", selected: [], text: null, confirmed: state.confirm },
      };
    }
    const write = admitted as unknown as { path: string; expectedDigest: string; newText: string };
    state.written.push(write.path);
    if (state.denied.has(write.path)) return { status: "denied", reason: "the user said no" };
    expect(digest(readFileSync(join(root, write.path), "utf8"))).toBe(write.expectedDigest);
    writeFileSync(join(root, write.path), write.newText);
    return { status: "completed", value: null };
  }) as unknown as Request;
  return { state, applier: new Applier(instance, request, backend) };
}

describe("edit tools", () => {
  it("renames through approved writes, one file at a time", async () => {
    put("main.lua", "local count = 1\nprint(count)\n");
    put("other.lua", "local keep = 1\n");
    const { state, applier } = host();
    const done = await applier.invoke(
      "o",
      RENAME_APPLY,
      { file: "main.lua", line: 1, symbol: "count", name: "total" },
      5000,
    );
    expect(read("main.lua")).toBe("local total = 1\nprint(total)\n");
    expect(read("other.lua")).toBe("local keep = 1\n");
    expect(done).toMatchObject({ applied: ["main.lua"], refused: [] });
    expect(state.written).toEqual(["main.lua"]);
  });
  it("leaves the file alone when the person refuses the write", async () => {
    put("main.lua", "local count = 1\nprint(count)\n");
    const { state, applier } = host();
    state.denied.add("main.lua");
    const done = await applier.invoke(
      "o",
      RENAME_APPLY,
      { file: "main.lua", line: 1, symbol: "count", name: "total" },
      5000,
    );
    expect(read("main.lua")).toBe("local count = 1\nprint(count)\n");
    expect(done).toMatchObject({ applied: [], refused: [{ path: "main.lua" }] });
  });
  it("lists code actions with the diagnostics on the line, and applies the one chosen", async () => {
    put("main.lua", "local BAD = 1\n");
    const listed = await backend.invoke(
      "code-actions",
      { file: "main.lua", line: 1, symbol: "BAD" },
      signal(),
    );
    // The line's own diagnostic went to the server, which is what makes its quick fixes appear.
    expect(recorded("range.json")).toMatchObject({ diagnostics: 1 });
    const table = present("code-actions", { file: "main.lua" }, listed, root, 5);
    expect(table["rows"]).toEqual([
      ["1", "quickfix", "Make it fixed"],
      ["2", "source", "Run the linter"],
      ["3", "refactor", "Make it lazy"],
    ]);
    const { applier } = host();
    const apply = (choose: string) =>
      applier.invoke("o", APPLY_ACTION, { file: "main.lua", line: 1, symbol: "BAD", choose }, 5000);
    await apply("fixed");
    expect(read("main.lua")).toBe("local fixed = 1\n");
  });
  it("applies a code action the server resolves lazily, and refuses one that only runs a command", async () => {
    put("main.lua", "local count = 1\n");
    const { applier } = host();
    const apply = (choose: string) =>
      applier.invoke(
        "o",
        APPLY_ACTION,
        { file: "main.lua", line: 1, symbol: "count", choose },
        5000,
      );
    await expect(apply("2")).rejects.toThrow("runs a server command");
    await expect(apply("nothing like this")).rejects.toThrow("No code action matches");
    expect(read("main.lua")).toBe("local count = 1\n");
    await apply("3");
    expect(read("main.lua")).toBe("lazyocal count = 1\n");
  });
  it("moves a file and fixes the importer once the person confirms the move", async () => {
    put("old.lua", "return 1\n");
    put("importer.txt", 'require("./old")\n');
    const { state, applier } = host();
    const done = await applier.invoke("o", RENAME_FILE, { file: "old.lua", to: "new.lua" }, 5000);
    expect(existsSync(join(root, "old.lua"))).toBe(false);
    expect(read("new.lua")).toBe("return 1\n");
    expect(read("importer.txt")).toBe('require("./new")\n');
    expect(done).toMatchObject({
      moved: { from: "old.lua", to: "new.lua" },
      applied: ["importer.txt"],
    });
    expect(state.dialogs).toEqual(["Move old.lua to new.lua?"]);
  });
  it("neither moves the file nor edits the importer when the move is declined", async () => {
    put("old.lua", "return 1\n");
    put("importer.txt", 'require("./old")\n');
    const { state, applier } = host();
    state.confirm = false;
    const done = await applier.invoke("o", RENAME_FILE, { file: "old.lua", to: "new.lua" }, 5000);
    expect(existsSync(join(root, "old.lua"))).toBe(true);
    expect(existsSync(join(root, "new.lua"))).toBe(false);
    expect(read("importer.txt")).toBe('require("./old")\n');
    expect(done).toMatchObject({ applied: [], refused: [{ reason: "move declined" }] });
  });
  it("refuses a destination outside the workspace or one that exists", async () => {
    put("old.lua", "return 1\n");
    put("taken.lua", "return 2\n");
    const { applier } = host();
    await expect(
      applier.invoke("o", RENAME_FILE, { file: "old.lua", to: "../escape.lua" }, 5000),
    ).rejects.toThrow("Outside workspace");
    await expect(
      applier.invoke("o", RENAME_FILE, { file: "old.lua", to: "taken.lua" }, 5000),
    ).rejects.toThrow("already exists");
    expect(read("old.lua")).toBe("return 1\n");
  });
});

const ask: LaunchConsent = async () => true;
describe("project language servers", () => {
  const hover = (who: Backend, limits: Limits = DEFAULT_LIMITS, answer = ask) =>
    who.invoke("hover", { file: "main.lua", line: 1, symbol: "count" }, signal(), limits, answer);
  const program = (dir: string) => {
    mkdirSync(join(root, dir), { recursive: true });
    const path = join(root, dir, "lua-language-server");
    writeFileSync(path, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "${control}"\n`);
    chmodSync(path, 0o755);
  };
  beforeEach(() => {
    put("main.lua", "local count = 1\n");
    process.env["PATH"] = "/usr/bin:/bin";
  });

  it("starts the workspace's own server only when localBinaries is turned on", async () => {
    program("node_modules/.bin");
    const who = new Backend({ workspace: root });
    expect(await hover(who, { ...DEFAULT_LIMITS, localBinaries: true })).toMatchObject({
      contents: { kind: "markdown" },
    });
    expect(launches()).toBe(1);
    await who.dispose();
    const off = new Backend({ workspace: root });
    await expect(hover(off)).rejects.toThrow("Unavailable");
    await off.dispose();
  });

  it(".sypi/lsp.json names the server, still asks first, and projectServers turns it off", async () => {
    mkdirSync(join(root, ".sypi"));
    put(
      ".sypi/lsp.json",
      JSON.stringify({
        servers: { lua: { command: process.execPath, args: [fixture, control] } },
      }),
    );
    const who = new Backend({ workspace: root });
    await expect(hover(who, DEFAULT_LIMITS, async () => false)).rejects.toThrow("Declined");
    expect(launches()).toBe(0);
    expect(await hover(who)).toMatchObject({ contents: { kind: "markdown" } });
    expect(launches()).toBe(1);
    await who.dispose();
    const off = new Backend({ workspace: root });
    await expect(hover(off, { ...DEFAULT_LIMITS, projectServers: false })).rejects.toThrow(
      "Unavailable",
    );
    await off.dispose();
  });

  it("reads the server file strictly: bad entries and unknown keys are reported, good ones kept", () => {
    mkdirSync(join(root, ".sypi"));
    put(
      ".sypi/lsp.json",
      JSON.stringify({
        extra: 1,
        servers: {
          lua: { command: "lua-ls", args: ["--x"], env: {} },
          go: { command: 3 },
          zig: "zls",
        },
      }),
    );
    const parsed = readProjectServers(root);
    expect(parsed.servers).toEqual({ lua: { command: "lua-ls", args: ["--x"] } });
    expect(parsed.problems).toHaveLength(4);
    put(".sypi/lsp.json", "{nope");
    expect(readProjectServers(root).problems).toEqual([".sypi/lsp.json is not valid JSON"]);
  });

  it("status lists state, pid and last error; reload restarts a running server", async () => {
    await hover(backend);
    const table = (input: object) =>
      backend.invoke("servers", input, signal()) as Promise<{
        summary: string;
        rows: string[][];
      }>;
    const lua = async () => (await table({})).rows.find((row) => row[0] === "lua");
    expect(await lua()).toMatchObject({ 1: "running" });
    const before = (await lua())?.[2];
    expect(before).toMatch(/^\d+$/u);
    const reloaded = await table({ action: "reload", language: "lua" });
    expect(reloaded.summary).toMatch(/^Restarted/u);
    expect((await lua())?.[1]).not.toBe("running");
    await hover(backend);
    expect((await lua())?.[2]).not.toBe(before);
    expect(launches()).toBe(2);
    const everything = (await table({})).rows.map((row) => row[0]);
    expect(everything).toContain("go");
  });

  it("diagnostics takes a glob and says when it cut the list", async () => {
    for (const name of ["a.lua", "b.lua", "c.lua", "skip.txt"]) put(name, "local x = 1\n");
    const all = matchingFiles(root, "*", { ...DEFAULT_LIMITS, diagnosticsMaxFiles: 2 });
    expect(all.files).toEqual(["a.lua", "b.lua"]);
    expect(all.note).toContain("first 2 of 4");
    const some = matchingFiles(root, "c.*", DEFAULT_LIMITS);
    expect(some).toEqual({ files: ["c.lua"] });
    expect(() => matchingFiles(root, "*.rs", DEFAULT_LIMITS)).toThrow("No source files");
    expect(isGlob("src/**/*.ts")).toBe(true);
    expect(isGlob("src/a.ts")).toBe(false);
  });
});
