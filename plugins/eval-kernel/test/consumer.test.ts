import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { configuration, DEFAULTS } from "../src/config.ts";
import { launchFor, passedEnvironment } from "../src/launch.ts";
import { EvalConsumer, type Request } from "../src/consumer.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const workspace = realpathSync(mkdtempSync(join(tmpdir(), "sypi-eval-consumer-")));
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
const instance = { instanceId: "instance", profileId: "profile" } as PluginHostInstance;

let settings: unknown = null;
const requests: string[] = [];
const request = (async (method: string) => {
  requests.push(method);
  if (method === "host.configuration.read")
    return { configRevision: "rev", configuration: settings };
  throw new Error(`Unexpected host call ${method}`);
}) as Request;
const consumer = new EvalConsumer(
  instance,
  request,
  { registrationId: "r", revision: "v" },
  workspace,
);
afterAll(() => {
  consumer.killAll();
  rmSync(workspace, { recursive: true, force: true });
});

type Out = Record<string, unknown>;
const run = async (input: Record<string, unknown>, config: unknown = null, remainingMs = 20000) => {
  settings = config;
  return (await consumer.invoke(
    "occurrence",
    scope,
    "eval.run",
    input as never,
    remainingMs,
  )) as Out;
};
const js = (code: string, config: unknown = null, extra: Record<string, unknown> = {}) =>
  run({ language: "javascript", code, ...extra }, config);

describe("settings", () => {
  it("are validated before any code runs", () => {
    for (const bad of [
      { extra: 1 },
      { timeoutSeconds: 0 },
      { timeoutSeconds: 100, maxTimeoutSeconds: 50 },
      { maxRows: 1000 },
      { outputDirectory: "../out" },
      { outputDirectory: "/abs" },
      { python: 3 },
      { envPassthroughNames: ["A"] },
      "text",
    ])
      expect(() => configuration(bad)).toThrow(/eval-kernel configuration/u);
    expect(configuration({ maxRows: 7 }).maxRows).toBe(7);
    // A cleared interpreter field falls back to the default interpreter.
    expect(configuration({ python: "", node: "" })).toMatchObject({
      python: undefined,
      node: undefined,
    });
    expect(configuration({ envPassthroughNames: "A,B", envPassthroughPrefixes: "" })).toEqual(
      DEFAULTS,
    );
  });
  it("pass the user's chosen variables to a kernel without overriding its fixed environment", () => {
    const passed = passedEnvironment(JSON.stringify({ DATABASE_URL: "pg://x", TERM: "xterm" }));
    const launch = launchFor("javascript", DEFAULTS, "/w", "/usr/bin", passed);
    if ("problem" in launch) throw new Error(launch.problem);
    expect(launch.env).toMatchObject({ DATABASE_URL: "pg://x", TERM: "dumb" });
    for (const broken of [undefined, "{", "[1]", JSON.stringify({ A: 1 })])
      expect(passedEnvironment(broken)).toEqual({});
  });
  it("refuse a call with a reason the model can read", async () => {
    const result = await js("1", { maxRows: 0 });
    expect(result).toMatchObject({ ok: false, refused: true });
    expect(String(result["summary"])).toContain("maxRows must be a whole number");
  });
});

describe("eval.run input", () => {
  it("refuses bad arguments without starting a kernel or asking the host for effects", async () => {
    const before = requests.length;
    for (const input of [
      { language: "ruby", code: "1" },
      { language: "python", code: "  " },
      { language: "python", code: "x".repeat(40001) },
      { language: "python", code: "1", timeoutSeconds: 0 },
      { language: "python", code: "1", extra: true },
    ]) {
      const result = await run(input);
      expect(result).toMatchObject({ ok: false, refused: true, cell: 0 });
    }
    expect(requests.slice(before)).not.toContain("host.effect.execute");
  });
  it("says which interpreter is missing", async () => {
    const result = await run({ language: "python", code: "1" }, { python: "/nonexistent/python3" });
    expect(String(result["summary"])).toContain("/nonexistent/python3 is not an executable file");
  });
});

describe("results follow the settings", () => {
  it("cap table rows and say so", async () => {
    const rows = "Array.from({ length: 30 }, (_, i) => ({ n: i }))";
    const wide = await js(rows, { maxRows: 30 });
    expect(wide["rows"]).toHaveLength(30);
    const narrow = await js(rows, { maxRows: 2 });
    expect(narrow).toMatchObject({ columns: ["n"], rows: [["0"], ["1"]], truncated: true });
    expect(String(narrow["summary"])).toContain("Showing 2 of 30 rows");
  });
  it("cap a table cell's characters", async () => {
    const result = await js("[{ t: 'abcdefghijklmnopqrstuvwxyz' }]", { maxCellChars: 10 });
    expect(result["rows"]).toEqual([["abcdefghi…"]]);
  });
  it("cap printed output and report it", async () => {
    const result = await js("console.log('y'.repeat(5000))", { maxOutputBytes: 1000 });
    expect(String(result["text"]).length).toBeLessThan(1100);
    expect(result["truncated"]).toBe(true);
    expect(String(result["summary"])).toContain("bytes of output were cut");
  });
  it("keep text, stderr and the traceback apart in the text", async () => {
    const result = await js("console.log('out'); console.error('warn'); undefinedName");
    expect(result["ok"]).toBe(false);
    expect(String(result["text"])).toMatch(/^out\n\[stderr\]\nwarn\n.*ReferenceError/su);
    expect(String(result["summary"])).toContain("failed: ReferenceError");
  });
  it("clamp the limit to what is left of the call's budget", async () => {
    // The budget runs out only once the cell is running, however slowly it started.
    const marker = join(workspace, "spinning");
    const code = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, ""); for (;;) {}`;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let running: ReturnType<typeof run>;
    try {
      running = run({ language: "javascript", code }, null, 3000);
      await eventually(() => expect(existsSync(marker)).toBe(true));
      vi.advanceTimersByTime(3000);
    } finally {
      vi.useRealTimers();
    }
    const result = await running;
    expect(result).toMatchObject({ ok: false, timedOut: true });
    expect(String(result["summary"])).toContain("variables are gone");
    const after = await js("typeof lost");
    expect(String(after["summary"])).toContain("New kernel");
  });
});

describe("images", () => {
  const png = "display(Buffer.from('89504e470d0a1a0a0000', 'hex'))";
  it("are saved in the configured folder and listed by relative path", async () => {
    const result = await js(png, { outputDirectory: "plots/out" });
    const [path] = result["paths"] as string[];
    expect(path).toMatch(/^plots\/out\/javascript-c\d+-[a-z0-9]+-1\.png$/u);
    expect(existsSync(join(workspace, path ?? ""))).toBe(true);
  });
  it("over the size cap are skipped and named", async () => {
    const result = await js(png, { maxImageBytes: 1024 }, {});
    expect(result["paths"]).toHaveLength(1);
    const small = await js(
      "display(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(3000)]))",
      { maxImageBytes: 1024, outputDirectory: "capped" },
    );
    expect(small["paths"]).toEqual([]);
    expect(String(small["summary"])).toContain("is over 1024");
    expect(existsSync(join(workspace, "capped"))).toBe(true);
    expect(readdirSync(join(workspace, "capped"))).toEqual([]);
  });
  it("never leave the workspace through a link", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "sypi-eval-outside-")));
    symlinkSync(outside, join(workspace, "escape"));
    try {
      const result = await js(png, { outputDirectory: "escape" });
      expect(result["paths"]).toEqual([]);
      expect(String(result["summary"])).toContain("outside the workspace");
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe("eval.reset", () => {
  it("discards variables and says which kernels it stopped", async () => {
    await js("var kept = 1");
    const reset = (await consumer.invoke("occurrence", scope, "eval.reset", {}, 5000)) as Out;
    expect(reset["reset"]).toEqual(["javascript"]);
    expect((await js("typeof kept"))["text"]).toBe("'undefined'");
    const none = (await consumer.invoke(
      "occurrence",
      scope,
      "eval.reset",
      { language: "python" },
      5000,
    )) as Out;
    expect(none["reset"]).toEqual([]);
  });
});

it("refuses a call from another profile", async () => {
  await expect(
    consumer.invoke("occurrence", { ...scope, profileId: "other" }, "eval.run", {}, 1000),
  ).rejects.toThrow("Profile mismatch");
});
