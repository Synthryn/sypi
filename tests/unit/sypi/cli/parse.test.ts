import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generate } from "../../../../apps/sypi/src/cli/completions.ts";
import { run as runConfig } from "../../../../apps/sypi/src/cli/config.ts";
import { run as runDebug } from "../../../../apps/sypi/src/cli/debug.ts";
import { dispatch } from "../../../../apps/sypi/src/cli/index.ts";
import { FLAGS } from "../../../../apps/sypi/src/cli/table.ts";
import { UsageError } from "../../../../apps/sypi/src/cli/usage.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import { harness } from "./support.ts";
import { parseArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";

const VALUES: Readonly<Record<string, string>> = { "--set": "ui.theme=x", "--max-cost": "1" };
const sample = (flag: (typeof FLAGS)[number]): string[] =>
  flag.value === undefined
    ? [flag.flag]
    : [flag.flag, flag.choices?.[0] ?? VALUES[flag.flag] ?? "x"];

describe("command-line parsing", () => {
  it("reads continue and resume as last, id or picker", () => {
    expect(parseArguments(["--continue"]).resume).toEqual({ kind: "last" });
    expect(parseArguments(["--continue=s1"]).resume).toEqual({ kind: "id", id: "s1" });
    expect(parseArguments(["--resume", "fix", "it"])).toMatchObject({
      resume: { kind: "pick" },
      prompt: "fix it",
    });
    expect(parseArguments(["--continue", "--theme", "x"]).resume).toEqual({ kind: "last" });
    expect(parseArguments(["--resume"]).resume).toEqual({ kind: "pick" });
    expect(parseArguments(["--resume=s2"]).resume).toEqual({ kind: "id", id: "s2" });
    expect(parseArguments([]).resume).toBeUndefined();
  });

  it("keeps a word after --continue as the prompt, and takes an id only with =", () => {
    expect(parseArguments(["--continue", "abc"])).toMatchObject({
      resume: { kind: "last" },
      prompt: "abc",
    });
    expect(parseArguments(["--continue=abc"])).toMatchObject({
      resume: { kind: "id", id: "abc" },
      prompt: undefined,
    });
  });

  it.each(["--continue=", "--resume=", "--model=", "--theme=", "--state-directory="])(
    "refuses an empty inline value: %s",
    (flag) => {
      expect(() => parseArguments([flag])).toThrowError(
        new UsageError(`${flag.slice(0, -1)} needs a value`),
      );
      // Control: the same flag with a value.
      expect(() => parseArguments([`${flag}x`])).not.toThrow();
    },
  );

  it("says a switch takes no value even when the inline value is empty", () => {
    expect(() => parseArguments(["--private="])).toThrowError(
      new UsageError("--private takes no value"),
    );
    // Control: the switch alone.
    expect(() => parseArguments(["--private"])).not.toThrow();
  });

  it("keeps --set and the flags that alias a setting in the order given", () => {
    const args = parseArguments([
      "--set",
      "a.b=1",
      "--command-approval",
      "auto-approve",
      "--set",
      "c.d=x=y",
    ]);
    expect(args.overrides).toEqual([
      { id: "a.b", raw: "1" },
      { id: "runtime.commandApproval", raw: "auto-approve" },
      { id: "c.d", raw: "x=y" },
    ]);
  });

  it("turns --private and --offline into overrides of their settings, and --no-<name> into false", () => {
    expect(parseArguments(["--private", "--offline"]).overrides).toEqual([
      { id: "session.private", raw: "true" },
      { id: "privacy.offline", raw: "true" },
    ]);
    expect(parseArguments(["--no-private"]).overrides).toEqual([
      { id: "session.private", raw: "false" },
    ]);
    expect(() => parseArguments(["--private", "--no-private"])).toThrowError(/given twice/u);
    expect(() => parseArguments(["--no-model", "x"])).toThrowError(/unknown flag "--no-model"/u);
    expect(parseArguments([]).overrides).toEqual([]);
  });

  it("reads --flag value and --flag=value alike, and the words left over are the prompt", () => {
    expect(parseArguments(["--model", "fast", "fix", "the", "failing", "test"])).toMatchObject({
      model: "fast",
      prompt: "fix the failing test",
    });
    expect(parseArguments(["fix", "--model=fast", "it"])).toMatchObject({
      model: "fast",
      prompt: "fix it",
    });
    expect(parseArguments([]).prompt).toBeUndefined();
  });

  it("ends flag parsing at --, so a later --x is prompt text", () => {
    expect(parseArguments(["--model", "m", "--", "explain", "--x", "-p"])).toMatchObject({
      model: "m",
      prompt: "explain --x -p",
    });
  });

  it("takes model, effort and profile", () => {
    const args = parseArguments(["--model", "fast", "--effort", "high", "--profile", "work"]);
    expect([args.model, args.effort, args.profile]).toEqual(["fast", "high", "work"]);
  });

  it.each([
    [["--bogus"], /unknown flag "--bogus"$/u],
    [["--modle", "x"], /unknown flag "--modle"; did you mean "--model"\?/u],
    [["-x"], /only short flags are -h, -v, -c, -r, -p and -e/u],
    [["--private=1"], /--private takes no value/u],
    [["--effort", "ultra"], /--effort takes none, minimal, low, medium, high, xhigh, max/u],
    [["--command-approval", "yes"], /--command-approval takes/u],
    [["--model"], /--model needs a value/u],
    [["--set", "novalue"], /--set takes key=value/u],
    [["--set", "=x"], /--set takes key=value/u],
    [["--model", "a", "--model", "b"], /given twice/u],
    [["--continue", "--resume"], /cannot be combined/u],
    [["--profile", "p", "--continue", "s"], /a session keeps its own profile/u],
    [["--fixture-scenario", "ask"], /needs --fixture-provider/u],
    [["--json"], /headless/u],
  ])("refuses %j with a one-line reason", (argv, reason) => {
    expect(() => parseArguments(argv)).toThrowError(UsageError);
    expect(() => parseArguments(argv)).toThrowError(reason);
  });

  it("reads the fixture flags", () => {
    const args = parseArguments([
      "--fixture-provider",
      "--fixture-scenario",
      "subagents",
      "--fixture-approval",
      "manual",
    ]);
    expect([args.fixtureProvider, args.fixtureScenario, args.fixtureApproval]).toEqual([
      true,
      "subagents",
      "manual",
    ]);
  });

  it("names only registered settings", () => {
    const aliases = FLAGS.filter((entry) => entry.setting !== undefined);
    expect(aliases.length).toBeGreaterThan(0);
    for (const flag of aliases) {
      expect(SETTINGS.get(flag.setting ?? ""), flag.flag).toBeDefined();
    }
  });

  it("gives every flag that aliases a setting the choices the setting itself takes", () => {
    const aliases = FLAGS.filter((entry) => entry.setting !== undefined);
    expect(aliases.length).toBeGreaterThan(0);
    for (const flag of aliases) {
      expect(SETTINGS.get(flag.setting ?? "")?.options, flag.flag).toEqual(flag.choices);
    }
  });
});

describe("every flag the table declares", () => {
  it("is accepted by the parser, and headless ones only with --print", () => {
    const headless = FLAGS.filter((entry) => entry.headless === true);
    expect(headless.length).toBeGreaterThan(0);
    for (const flag of headless) {
      expect(() => parseArguments(sample(flag)), flag.flag).toThrowError(/headless/u);
    }
    const interactive = FLAGS.filter(
      (entry) => entry.headless !== true && entry.mode === undefined && entry.flag !== "--print",
    );
    expect(interactive.length).toBeGreaterThan(0);
    for (const flag of interactive) {
      const extra = flag.flag === "--fixture-scenario" ? ["--fixture-provider"] : [];
      expect(() => parseArguments([...sample(flag), ...extra]), flag.flag).not.toThrow();
    }
  });
});

const capture = async (
  argv: string[],
): Promise<{ code: number | undefined; out: string; err: string }> => {
  let out = "";
  let err = "";
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  process.stdout.write = (text: string) => ((out += text), true);
  process.stderr.write = (text: string) => ((err += text), true);
  try {
    return { code: await dispatch(argv), out, err };
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
  }
};

describe("dispatch", () => {
  it("prints help and version with status 0, even beside headless flags", async () => {
    const help = await capture(["--help"]);
    expect(help.code).toBe(0);
    const shown = FLAGS.filter((entry) => entry.hidden !== true);
    expect(shown.length).toBeGreaterThan(0);
    for (const flag of shown) {
      const name = flag.negatable === true ? `--[no-]${flag.flag.slice(2)}` : flag.flag;
      expect(help.out).toContain(name);
    }
    expect((await capture(["--print", "--help"])).code).toBe(0);
    const version = await capture(["--version"]);
    expect([version.code, version.out]).toEqual([
      0,
      expect.stringMatching(/^\d\S+ \(dev [0-9a-f]+\)\n$/u),
    ]);
  });

  it("answers an unknown flag with a hint and status 2, and lets a good line continue", async () => {
    const bad = await capture(["--bogus"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("--help");
    const typo = await capture(["--modle", "x"]);
    expect([typo.code, typo.err]).toEqual([2, expect.stringContaining('did you mean "--model"')]);
    expect((await capture(["--model", "x"])).code).toBeUndefined();
    expect((await capture(["--continue"])).code).toBeUndefined();
    expect((await capture(["fix", "the", "failing", "test"])).code).toBeUndefined();
    expect((await capture(["--print", "hello"])).code).toBeUndefined();
    expect((await capture(["-x", "hello"])).code).toBe(2);
  });

  it("runs a mode with the tokens after it, and refuses prompt words beside one", async () => {
    const done = await capture(["--completions", "fish"]);
    expect([done.code, done.out]).toEqual([0, generate("fish")]);
    expect((await capture(["--completions", "powershell"])).code).toBe(2);
    const prompted = await capture(["fix", "it", "--gc"]);
    expect([prompted.code, prompted.err]).toEqual([2, expect.stringContaining("takes no prompt")]);
    const stray = await capture(["--gc", "fix", "it"]);
    expect([stray.code, stray.err]).toEqual([2, expect.stringContaining("usage: sypi --gc")]);
  });

  it("prints a mode's own usage for --<mode> --help", async () => {
    const help = await capture(["--gc", "--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("sypi --gc [--apply]");
    expect(help.out).not.toContain("--completions");
  });

  it("starts a mode's work: --config get reads a setting", async () => {
    const home = mkdtempSync(join(tmpdir(), "sypi-cli-config-"));
    const previous = process.env["SYPI_HOME"];
    process.env["SYPI_HOME"] = home;
    try {
      const got = await capture(["--config", "get", "theme.id"]);
      expect([got.code, got.out]).toEqual([0, expect.stringContaining("theme.id = ")]);
    } finally {
      if (previous === undefined) delete process.env["SYPI_HOME"];
      else process.env["SYPI_HOME"] = previous;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("hands --gc the flag after it, global flags first", async () => {
    const state = mkdtempSync(join(tmpdir(), "sypi-cli-gc-"));
    try {
      const done = await capture(["--state-directory", state, "--gc", "--apply"]);
      expect([done.code, done.out]).toEqual([0, "Nothing is stored yet.\n"]);
    } finally {
      rmSync(state, { recursive: true, force: true });
    }
  });

  it("prints mode help only for --help or -h as the first word after the mode flag", async () => {
    for (const first of ["--help", "-h"]) {
      const help = await capture(["--config", first]);
      expect([help.code, help.out]).toEqual([0, expect.stringContaining("sypi --config get")]);
    }
    // Later it is the mode's own word: a value, or an option the mode refuses.
    const refused = await capture(["--config", "set", "some.key", "--help"]);
    expect([refused.code, refused.out]).toEqual([2, ""]);
    expect(refused.err).toContain("unknown option --help");
    const value = await capture(["--config", "set", "some.key", "-h"]);
    expect(value.out).not.toContain("sypi --config get");
    expect(value.code).toBe(2);
  });
});

const withHome = async (body: (home: string) => Promise<void>): Promise<void> => {
  const home = mkdtempSync(join(tmpdir(), "sypi-cli-eq-"));
  const previous = process.env["SYPI_HOME"];
  process.env["SYPI_HOME"] = home;
  try {
    await body(home);
  } finally {
    if (previous === undefined) delete process.env["SYPI_HOME"];
    else process.env["SYPI_HOME"] = previous;
    rmSync(home, { recursive: true, force: true });
  }
};

describe("--flag=value inside a mode", () => {
  it("--gc reads the state directory given either way, before or after the mode flag", async () => {
    await withHome(async (home) => {
      const state = join(home, "state");
      (await import("node:fs")).mkdirSync(state, { mode: 0o700 });
      await (await openJournal(join(state, "journal.sqlite"))).close();
      for (const argv of [
        [`--state-directory=${state}`, "--gc"],
        ["--gc", `--state-directory=${state}`],
        ["--state-directory", state, "--gc"],
        ["--gc", "--state-directory", state],
      ]) {
        const done = await capture(argv);
        expect([done.code, done.out], argv.join(" ")).toEqual([
          0,
          expect.stringContaining("stored files"),
        ]);
      }
      // Control: a state directory with no journal says so.
      const none = await capture([`--state-directory=${join(home, "none")}`, "--gc"]);
      expect(none.out).toBe("Nothing is stored yet.\n");
    });
  });

  it("--config set writes the layer named by --scope=project, like --scope project", async () => {
    for (const scope of [["--scope=project"], ["--scope", "project"]]) {
      const io = harness({ interactive: true, answers: ["y"] });
      expect(await runConfig(["set", "toasts.max", "3", ...scope], io)).toBe(0);
      expect(existsSync(join(io.workspace, ".sypi", "settings.toml"))).toBe(true);
    }
    const io = harness();
    expect(await runConfig(["set", "toasts.max", "3", "--scope="], io)).toBe(2);
    expect(io.stderr.join("")).toContain("--scope needs a value");
    expect(existsSync(join(io.workspace, ".sypi", "settings.toml"))).toBe(false);
  });

  it("--debug bundle writes to --out=file, and --switch=x is refused", async () => {
    const io = harness();
    const out = join(io.workspace, "bundle.json");
    expect(await runDebug(["bundle", `--out=${out}`], io)).toBe(0);
    expect(existsSync(out)).toBe(true);
    expect(await runDebug(["config", "--all=yes"], io)).toBe(2);
    expect(io.stderr.join("")).toContain("--all takes no value");
  });

  it("--debug config lists a setting left at its default only with --all", async () => {
    const io = harness();
    expect(await runDebug(["config"], io)).toBe(0);
    expect(io.stdout.join("")).not.toContain("toasts.max");
    expect(await runDebug(["config", "--all"], io)).toBe(0);
    expect(io.stdout.join("")).toMatch(/^toasts\.max = .*\[default\]$/mu);
  });

  it("--acp reads --workspace=dir like the spaced form, and refuses an unknown option", async () => {
    const { runAcpCommand } = await import("../../../../apps/sypi/src/cli/acp.ts");
    const { PassThrough, Readable } = await import("node:stream");
    for (const args of [["--workspace=/nope/missing"], ["--workspace", "/nope/missing"]]) {
      const streams = { stdin: Readable.from([]), stdout: new PassThrough(), stderr: () => {} };
      // The workspace is looked up, so a missing one fails there rather than as an unknown option.
      await expect(
        runAcpCommand(args, streams, { SYPI_HOME: "/nope/home" }),
        args.join(" "),
      ).rejects.toThrow(/ENOENT|no such file/u);
    }
    const errors: string[] = [];
    const streams = {
      stdin: Readable.from([]),
      stdout: new PassThrough(),
      stderr: (t: string) => void errors.push(t),
    };
    expect(await runAcpCommand(["--bogus"], streams)).toBe(2);
    expect(errors.join("")).toContain("unknown option --bogus");
  });
});
