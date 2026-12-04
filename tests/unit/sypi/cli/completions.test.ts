import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generate } from "../../../../apps/sypi/src/cli/completions.ts";
import {
  install,
  target,
  type InstallOptions,
} from "../../../../apps/sypi/src/cli/completions/install.ts";
import { FLAGS, SHELLS } from "../../../../apps/sypi/src/cli/table.ts";

const dir = mkdtempSync(join(tmpdir(), "sypi-completions-"));
const available = (command: string): boolean =>
  spawnSync("which", [command], { encoding: "utf8" }).status === 0;

const visible = FLAGS.filter((flag) => flag.hidden !== true);
const hidden = FLAGS.filter((flag) => flag.hidden === true);
// The scripts call this hidden flag themselves to list values; it is never offered.
const offered = (text: string): string => text.replaceAll("sypi --complete-values", "");

describe.each(SHELLS)("%s script", (shell) => {
  const text = generate(shell);

  it("offers every visible flag, short flag and --no- variant, and no hidden flag", () => {
    const wanted = visible.flatMap((flag) => [
      flag.flag.slice(2),
      ...(flag.short === undefined
        ? []
        : [shell === "fish" ? ` -s ${flag.short.slice(1)}` : flag.short]),
      ...(flag.negatable === true ? [`no-${flag.flag.slice(2)}`] : []),
    ]);
    for (const word of wanted) expect(text, word).toContain(word);
    for (const flag of hidden) expect(offered(text), flag.flag).not.toContain(flag.flag.slice(2));
  });

  it("offers each enum's values", () => {
    for (const flag of FLAGS.filter((entry) => entry.choices !== undefined)) {
      for (const value of flag.choices ?? [])
        expect(text, `${flag.flag} ${value}`).toContain(value);
    }
  });

  it("is valid shell syntax", (context) => {
    const checks = {
      bash: ["bash", ["-n"]],
      zsh: ["zsh", ["-n"]],
      fish: ["fish", ["--no-execute"]],
    } as const;
    const [command, flags] = checks[shell];
    if (!available(command)) context.skip(`${command} is not installed`);
    const file = join(dir, `syntax.${shell}`);
    writeFileSync(file, text);
    const result = spawnSync(command, [...flags, file], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});

describe("bash completion", () => {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "sypi"),
    `#!/bin/sh
case "$2" in
  models) printf 'stub-fast\\nstub-deep\\n' ;;
  sessions) printf 's-1\\tfirst title\\ns-2\\tsecond\\n' ;;
esac
`,
  );
  chmodSync(join(bin, "sypi"), 0o755);
  const script = join(dir, "sypi.bash");
  writeFileSync(script, generate("bash"));

  /** What the script offers for these words with the cursor on the last one. */
  const offers = (...words: string[]): string[] => {
    const list = words.map((word) => `'${word}'`).join(" ");
    const result = spawnSync(
      "bash",
      [
        "--norc",
        "-c",
        `source ${script}; COMP_WORDS=(sypi ${list}); COMP_CWORD=${words.length}; _sypi; printf '%s\\n' "\${COMPREPLY[@]}"`,
      ],
      { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env["PATH"]}` } },
    );
    expect(result.stderr).toBe("");
    return result.stdout.split("\n").filter((line) => line !== "");
  };

  it("completes a flag prefix", () => {
    expect(offers("--eff")).toEqual(["--effort"]);
    expect(offers("--no-")).toEqual(
      FLAGS.filter((flag) => flag.negatable === true).map((flag) => `--no-${flag.flag.slice(2)}`),
    );
  });

  it("completes the value after a flag, spaced or after =", () => {
    expect(offers("--effort", "")).toEqual(["low", "medium", "high"]);
    expect(offers("--effort", "=", "h")).toEqual(["high"]);
    expect(offers("--model", "")).toEqual(["stub-fast", "stub-deep"]);
    expect(offers("--model", "=")).toEqual(["stub-fast", "stub-deep"]);
    expect(offers("--model", "=", "stub-d")).toEqual(["stub-deep"]);
  });

  it("inserts the session id for --continue=, and only after the =", () => {
    expect(offers("--continue", "=", "")).toEqual(["s-1", "s-2"]);
    expect(offers("--continue", "")).toEqual([]);
  });

  it("offers nothing at the prompt", () => {
    expect(offers("fix", "")).toEqual([]);
    expect(offers("")).toEqual([]);
    expect(offers("--print", "")).toEqual([]);
    expect(offers("--", "--eff")).toEqual([]);
  });

  it("completes a mode's words and own flags", () => {
    expect(offers("--config", "")).toEqual(expect.arrayContaining(["get", "set", "list"]));
    expect(offers("--debug", "b")).toEqual(["bundle"]);
    expect(offers("--completions", "")).toEqual(["bash", "zsh", "fish", "--install", "--yes"]);
    expect(offers("--completions", "fish", "--i")).toEqual(["--install"]);
    expect(offers("--config", "list", "--ch")).toEqual(["--changed"]);
  });

  it("does not offer a mode's own flags outside the mode", () => {
    expect(offers("--inst")).toEqual([]);
  });
});

const setup = (answer: string | undefined, over: Partial<InstallOptions> = {}) => {
  const home = mkdtempSync(join(tmpdir(), "sypi-install-"));
  const env = { HOME: home };
  const lines: string[] = [];
  const questions: string[] = [];
  const options: InstallOptions = {
    env,
    yes: false,
    interactive: true,
    ask: async (question) => (questions.push(question), answer ?? ""),
    out: (line) => lines.push(line),
    ...over,
  };
  return { env, lines, questions, options };
};

describe("--install", () => {
  it("puts each shell's script where that shell looks", () => {
    const home = "/h";
    expect(target("bash", { HOME: home })).toBe("/h/.local/share/bash-completion/completions/sypi");
    expect(target("bash", { HOME: home, XDG_DATA_HOME: "/x" })).toBe(
      "/x/bash-completion/completions/sypi",
    );
    expect(target("zsh", { HOME: home })).toBe("/h/.zfunc/_sypi");
    expect(target("fish", { HOME: home })).toBe("/h/.config/fish/completions/sypi.fish");
    expect(target("fish", { HOME: home, XDG_CONFIG_HOME: "/c" })).toBe(
      "/c/fish/completions/sypi.fish",
    );
  });

  it.each(["y", "yes", " Y "])(
    "writes after the answer %j, naming the path in the question",
    async (answer) => {
      const { env, questions, options } = setup(answer);
      expect(await install("fish", "SCRIPT", options)).toBe(0);
      const path = target("fish", env);
      expect(questions).toEqual([`Write ${path}? [y/N] `]);
      expect(readFileSync(path, "utf8")).toBe("SCRIPT");
    },
  );

  it.each(["n", "", "no", "later"])("writes nothing after the answer %j", async (answer) => {
    const { env, options } = setup(answer);
    expect(await install("bash", "SCRIPT", options)).toBe(1);
    expect(existsSync(target("bash", env))).toBe(false);
  });

  it("refuses without a terminal unless --yes, and --yes writes without asking", async () => {
    const refused = setup("y", { interactive: false });
    expect(await install("bash", "SCRIPT", refused.options)).toBe(1);
    expect(existsSync(target("bash", refused.env))).toBe(false);
    expect(refused.questions).toEqual([]);
    expect(refused.lines.join("\n")).toContain("--yes");

    const allowed = setup(undefined, { interactive: false, yes: true });
    expect(await install("bash", "SCRIPT", allowed.options)).toBe(0);
    expect(readFileSync(target("bash", allowed.env), "utf8")).toBe("SCRIPT");
    expect(allowed.questions).toEqual([]);
  });

  it("says an existing file is replaced, and prints the zsh fpath line", async () => {
    const { env, lines, options } = setup("y");
    const path = target("zsh", env);
    mkdirSync(join(env.HOME, ".zfunc"), { recursive: true });
    writeFileSync(path, "OLD");
    expect(await install("zsh", "NEW", options)).toBe(0);
    expect(lines.join("\n")).toContain(`${path} exists and will be replaced.`);
    expect(lines.join("\n")).toContain("fpath=(~/.zfunc $fpath)");
    expect(readFileSync(path, "utf8")).toBe("NEW");
  });
});
