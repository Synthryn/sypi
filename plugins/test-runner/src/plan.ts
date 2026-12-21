import { statSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import type { Framework, Settings } from "./config.ts";
import { DEFAULT_PATH, findExecutable } from "./detect.ts";
import { type TestCase } from "./model.ts";
import { plural } from "@synthryn/sypi/sdk/host";

/** What to run, as the tool, the command and the panel ask for it. */
export interface Selection {
  /** Workspace-relative file or folder, already checked to exist inside the workspace. */
  readonly file: string | undefined;
  /** A test-name filter; never starts with `-`, so it cannot be taken for an option. */
  readonly name: string | undefined;
  /** Run just these (failed) tests of an earlier run. */
  readonly subset: readonly TestCase[] | undefined;
}

export interface Plan {
  readonly framework: Framework;
  readonly argv: readonly string[];
  /** The command for people: the report file is shown as `<report>`. */
  readonly command: string;
  readonly scope: string;
  /** The file the runner writes its report to, "" when it reports on stdout. */
  readonly report: string;
}

/** A refusal before anything ran: nothing to rerun, runner not installed. */
export class Refusal extends Error {}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const unique = <T>(items: readonly T[]) => [...new Set(items)];
const anyOf = (names: readonly string[]) => `^(?:${names.map(escapeRegex).join("|")})$`;

/** The framework's own start command: the user's, else the runner found in the project or on PATH. */
function base(framework: Framework, root: string, config: Settings): string[] {
  const own = config.commands[framework];
  if (own) {
    const exe = findExecutable(own[0] as string, root, config.preferLocal, searchPath());
    if (exe === undefined) throw new Refusal(`${own[0]} (set for ${framework}) is not installed`);
    return [exe, ...own.slice(1)];
  }
  const find = (name: string) => findExecutable(name, root, config.preferLocal, searchPath());
  const need = (name: string, ...rest: string[]): string[] => {
    const exe = find(name);
    if (exe === undefined)
      throw new Refusal(`${name} is not installed (looked in the project and on PATH)`);
    return [exe, ...rest];
  };
  switch (framework) {
    case "vitest":
      return need("vitest", "run");
    case "jest":
      return need("jest");
    case "node":
      return [process.execPath, "--test"];
    case "pytest": {
      const direct = find("pytest");
      if (direct !== undefined) return [direct];
      const python = find("python3") ?? find("python");
      if (python === undefined)
        throw new Refusal("pytest is not installed (no pytest and no python on PATH)");
      return [python, "-m", "pytest"];
    }
    case "cargo":
      return need("cargo", "test");
    case "go":
      return need("go", "test");
  }
}

export const searchPath = () =>
  [dirname(process.execPath), process.env["PATH"], DEFAULT_PATH].filter(Boolean).join(delimiter);

const scopeOf = (selection: Selection): string => {
  const { subset } = selection;
  if (subset)
    return subset.length === 1
      ? `the failed test "${subset[0]?.name}"`
      : `the ${plural(subset.length, "failed test")}`;
  const where = selection.file === undefined ? "" : `file ${selection.file}`;
  const what = selection.name === undefined ? "" : `tests matching "${selection.name}"`;
  return [where, what].filter(Boolean).join(" ") || "all tests";
};

/** The cargo filter for a source file: `src/net/tcp.rs` is the module path `net::tcp`. */
function cargoFilter(file: string): string[] {
  const integration = /^tests\/([^/]+)\.rs$/u.exec(file);
  if (integration) return ["--test", integration[1] as string];
  const module = file
    .replace(/^(?:.*\/)?src\//u, "")
    .replace(/\.rs$/u, "")
    .split("/")
    .filter((part) => part !== "lib" && part !== "main" && part !== "mod");
  return module.length === 0 ? [] : [module.join("::")];
}

/** The go package a file or folder belongs to, as a relative import path. */
function goPackage(root: string, file: string | undefined): string {
  if (file === undefined) return "./...";
  const dir = statSync(join(root, file)).isDirectory() ? file : dirname(file);
  return dir === "." ? "." : `./${dir}`;
}

/**
 * The command for `selection` under `framework`: the runner's start command, the reporter flags the
 * package needs to read the results, then the filter. `reportDir` is a private folder for the report file.
 */
export function plan(
  framework: Framework,
  selection: Selection,
  root: string,
  config: Settings,
  reportDir: string,
): Plan {
  const failed = selection.subset ?? [];
  if (selection.subset && failed.length === 0)
    throw new Refusal("There is no failed test to run again");
  const files = unique(failed.map((test) => test.file).filter(Boolean));
  const report = join(reportDir, framework === "pytest" ? "report.xml" : "report.json");
  const { file, name } = selection;
  const only = selection.subset !== undefined;
  const chosen = only ? files : file === undefined ? [] : [file];
  let args: string[];
  let reporting = "";
  switch (framework) {
    case "vitest":
    case "jest": {
      reporting = `--outputFile=${report}`;
      const filter = only ? anyOf(failed.map((test) => test.id)) : name;
      args = [
        ...(framework === "vitest" ? ["--reporter=json"] : ["--json", "--ci"]),
        reporting,
        ...(framework === "jest" && chosen.length > 0 ? ["--runTestsByPath"] : []),
        ...chosen,
        ...(filter === undefined ? [] : [`--testNamePattern=${filter}`]),
      ];
      break;
    }
    case "node": {
      const patterns = only
        ? failed.map((test) => anyOf([test.name]))
        : name === undefined
          ? []
          : [name];
      args = ["--test-reporter=tap", ...patterns.map((p) => `--test-name-pattern=${p}`), ...chosen];
      break;
    }
    case "pytest":
      reporting = `--junitxml=${report}`;
      args = [
        reporting,
        "--color=no",
        ...(only ? failed.map((test) => test.id) : chosen),
        ...(!only && name !== undefined ? ["-k", name] : []),
      ];
      break;
    case "cargo":
      args = [
        "--color",
        "never",
        ...(only
          ? // cargo takes one filter before `--`; any number of exact names go after it.
            ["--", "--exact", ...failed.map((test) => test.id)]
          : [
              ...(file === undefined ? [] : cargoFilter(file)),
              ...(name === undefined ? [] : [name]),
            ]),
      ];
      break;
    case "go": {
      const packages = only
        ? unique(failed.map((test) => test.id.split("\t")[0] as string))
        : [goPackage(root, file)];
      const top = unique(
        failed.map((test) => (test.id.split("\t")[1] ?? "").split("/")[0] as string),
      );
      args = [
        "-json",
        ...packages,
        ...(only ? ["-run", anyOf(top)] : name === undefined ? [] : ["-run", name]),
      ];
      break;
    }
  }
  const argv = [...base(framework, root, config), ...args];
  const shown = argv.map((part) =>
    reporting !== "" && part === reporting ? `${part.split("=")[0]}=<report>` : part,
  );
  return {
    framework,
    argv,
    command: shown.map((part, at) => (at === 0 ? basename(part) : part)).join(" "),
    scope: scopeOf(selection),
    report: reporting === "" ? "" : report,
  };
}
