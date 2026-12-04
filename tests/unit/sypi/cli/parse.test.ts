import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generate } from "../../../../apps/sypi/src/cli/completions.ts";
import { dispatch } from "../../../../apps/sypi/src/cli/index.ts";
import { FLAGS, SHELLS } from "../../../../apps/sypi/src/cli/table.ts";
import { UsageError } from "../../../../apps/sypi/src/cli/usage.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { parseArguments } from "../../../../apps/sypi/src/runtime/launch-args.ts";

const sample = (flag: (typeof FLAGS)[number]): string[] =>
  flag.value === undefined
    ? [flag.flag]
    : [flag.flag, flag.choices?.[0] ?? (flag.flag === "--set" ? "ui.theme=x" : "x")];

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
    [["-p"], /unknown flag "-p"/u],
    [["-x"], /only short flags are -h and -v/u],
    [["--private=1"], /--private takes no value/u],
    [["--effort", "max"], /--effort takes low, medium, high/u],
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

  it("accepts a flag spelled right where its misspelling is refused", () => {
    expect(parseArguments(["--model", "x"]).model).toBe("x");
  });

  it("keeps the earlier fixture flags working", () => {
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
    for (const flag of FLAGS.filter((entry) => entry.setting !== undefined)) {
      expect(SETTINGS.get(flag.setting ?? ""), flag.flag).toBeDefined();
    }
  });

  it("gives every flag that aliases a setting the choices the setting itself takes", () => {
    for (const flag of FLAGS.filter((entry) => entry.setting !== undefined)) {
      expect(SETTINGS.get(flag.setting ?? "")?.options, flag.flag).toEqual(flag.choices);
    }
  });
});

const found = (shell: (typeof SHELLS)[number]): string[] => {
  const text = generate(shell);
  return shell === "fish"
    ? [...text.matchAll(/ -l ([a-z-]+)/gu)].map((match) => `--${match[1]}`)
    : [...text.matchAll(/--[a-z][a-z-]*/gu)].map((match) => match[0]);
};

describe("completions", () => {
  const longFlags = FLAGS.map((flag) => flag.flag);
  it.each(SHELLS)("%s lists exactly the flags the table declares", (shell) => {
    expect([...new Set(found(shell))].toSorted()).toEqual(longFlags.toSorted());
  });

  it("only offers flags the parser knows, and the parser accepts every flag of a session", () => {
    for (const flag of FLAGS.filter((entry) => entry.headless === true)) {
      expect(() => parseArguments(sample(flag)), flag.flag).toThrowError(/headless/u);
    }
    for (const flag of FLAGS.filter(
      (entry) => entry.headless !== true && entry.mode === undefined && entry.flag !== "--print",
    )) {
      const extra = flag.flag === "--fixture-scenario" ? ["--fixture-provider"] : [];
      expect(() => parseArguments([...sample(flag), ...extra]), flag.flag).not.toThrow();
    }
    for (const shell of SHELLS) {
      for (const flag of found(shell)) {
        expect(() => parseArguments([flag]), flag).not.toThrowError(/unknown flag/u);
      }
    }
  });

  it("offers the shells for --completions", () => {
    for (const shell of SHELLS) {
      const text = generate(shell);
      for (const name of SHELLS) expect(text).toContain(name);
    }
    expect(generate("bash")).toContain("complete -F _sypi sypi");
    expect(generate("zsh").startsWith("#compdef sypi")).toBe(true);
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
    for (const flag of FLAGS.filter((entry) => entry.hidden !== true)) {
      expect(help.out).toContain(flag.flag);
    }
    expect((await capture(["--print", "--help"])).code).toBe(0);
    const version = await capture(["--version"]);
    expect([version.code, version.out]).toEqual([
      0,
      expect.stringMatching(/^sypi \S+ \((stable|beta)\)\n$/u),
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
    expect((await capture(["-p", "hello"])).code).toBe(2);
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
});
