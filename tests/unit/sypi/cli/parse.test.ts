import { describe, expect, it } from "vitest";
import { generate } from "../../../../apps/sypi/src/cli/completions.ts";
import { dispatch } from "../../../../apps/sypi/src/cli/index.ts";
import { FLAGS, SHELLS, SUBCOMMANDS } from "../../../../apps/sypi/src/cli/table.ts";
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
    expect(parseArguments(["--continue", "s1"]).resume).toEqual({ kind: "id", id: "s1" });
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

  it("turns --private and --offline into overrides of their settings", () => {
    expect(parseArguments(["--private", "--offline"]).overrides).toEqual([
      { id: "session.private", raw: "true" },
      { id: "privacy.offline", raw: "true" },
    ]);
    expect(parseArguments([]).overrides).toEqual([]);
  });

  it("takes model, effort and profile", () => {
    const args = parseArguments(["--model", "fast", "--effort", "high", "--profile", "work"]);
    expect([args.model, args.effort, args.profile]).toEqual(["fast", "high", "work"]);
  });

  it.each([
    [["--bogus"], /unknown option "--bogus"/u],
    [["stray"], /unknown command "stray"/u],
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
    [["--help=1"], /takes no value/u],
  ])("refuses %j with a one-line reason", (argv, reason) => {
    expect(() => parseArguments(argv)).toThrowError(UsageError);
    expect(() => parseArguments(argv)).toThrowError(reason);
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

  it("only offers flags the parser knows, and the parser accepts every non-headless one", () => {
    for (const flag of FLAGS.filter((entry) => entry.headless === true)) {
      expect(() => parseArguments(sample(flag)), flag.flag).toThrowError(/headless/u);
    }
    for (const flag of FLAGS.filter((entry) => entry.headless !== true)) {
      const extra = flag.flag === "--fixture-scenario" ? ["--fixture-provider"] : [];
      expect(() => parseArguments([...sample(flag), ...extra]), flag.flag).not.toThrow();
    }
    for (const shell of SHELLS) {
      for (const flag of found(shell)) {
        expect(() => parseArguments([flag]), flag).not.toThrowError(/unknown option/u);
      }
    }
  });

  it("offers the subcommands and the shells for completions", () => {
    for (const shell of SHELLS) {
      const text = generate(shell);
      for (const command of SUBCOMMANDS) expect(text).toContain(command.name);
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
    for (const flag of FLAGS) expect(help.out).toContain(flag.flag);
    expect((await capture(["-p", "--help"])).code).toBe(0);
    const version = await capture(["--version"]);
    expect([version.code, version.out]).toEqual([0, expect.stringMatching(/^sypi \S+\n$/u)]);
  });

  it("answers an unknown flag with a hint and status 2, and lets a good line continue", async () => {
    const bad = await capture(["--bogus"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("--help");
    expect((await capture(["--continue"])).code).toBeUndefined();
    expect((await capture(["-p", "hello"])).code).toBeUndefined();
  });

  it("runs a subcommand before anything else and returns its status", async () => {
    const done = await capture(["completions", "fish"]);
    expect([done.code, done.out]).toEqual([0, generate("fish")]);
    expect((await capture(["completions", "powershell"])).code).toBe(2);
  });
});
