import { afterEach, describe, expect, it } from "vitest";
import { DEFAULTS, configuration } from "../src/config.ts";
import { argvOf, discover, resolve } from "../src/discover.ts";
import { cleanup, project } from "./helpers.ts";

afterEach(cleanup);
const found = (root: string, config: unknown = {}) =>
  discover(root, configuration(config)).map((task) => task.id);
const taskOf = (root: string, id: string, config: unknown = {}) => {
  const task = discover(root, configuration(config)).find((item) => item.id === id);
  if (!task) throw new Error(`no task ${id}`);
  return task;
};

describe("package.json", () => {
  const scripts = JSON.stringify({ scripts: { build: "tsc -p .", test: "vitest run" } });
  it("lists scripts with their body and runs them through the lockfile's package manager", () => {
    const root = project({ "package.json": scripts, "pnpm-lock.yaml": "" });
    expect(found(root)).toEqual(["package.json:build", "package.json:test"]);
    const build = taskOf(root, "package.json:build");
    expect(build.description).toBe("tsc -p .");
    expect(argvOf(build, ["--watch"])).toEqual(["pnpm", "run", "build", "--watch"]);
  });
  it("uses npm with a separator for arguments by default and follows the packageManager setting", () => {
    const root = project({ "package.json": scripts, "yarn.lock": "" });
    expect(argvOf(taskOf(root, "package.json:test", { packageManager: "npm" }), ["-u"])).toEqual([
      "npm",
      "run",
      "test",
      "--",
      "-u",
    ]);
    expect(argvOf(taskOf(root, "package.json:test"), [])).toEqual(["yarn", "run", "test"]);
    expect(argvOf(taskOf(root, "package.json:test", { packageManager: "bun" }), [])[0]).toBe("bun");
  });
  it("reads the packageManager field before the lockfile and ignores broken JSON", () => {
    const root = project({
      "package.json": JSON.stringify({ packageManager: "bun@1.2.0", scripts: { dev: "x" } }),
      "yarn.lock": "",
    });
    expect(taskOf(root, "package.json:dev").base[0]).toBe("bun");
    expect(found(project({ "package.json": "{ nope" }))).toEqual([]);
  });
});

describe("Makefile", () => {
  it("lists plain targets, with ## comments as descriptions, and skips variables and special targets", () => {
    const root = project();
    expect(found(root)).toEqual(["make:ok", "make:fail", "make:slow", "make:noisy"]);
    expect(taskOf(root, "make:ok").description).toBe("Build everything");
    expect(taskOf(root, "make:noisy").description).toBe("Print a lot");
    expect(argvOf(taskOf(root, "make:ok"), ["V=1"])).toEqual(["make", "ok", "V=1"]);
  });
});

describe("justfile", () => {
  it("lists public recipes with their comment, skipping private ones and settings", () => {
    const root = project({
      justfile: [
        "set shell := ['bash', '-c']",
        "version := '1'",
        "# Compile it",
        "build target='all':",
        "  cc {{target}}",
        "[private]",
        "helper:",
        "  true",
        "_hidden:",
        "  true",
        "@test *args:",
        "  true",
      ].join("\n"),
    });
    expect(found(root)).toEqual(["just:build", "just:test"]);
    expect(taskOf(root, "just:build").description).toBe("Compile it");
    expect(argvOf(taskOf(root, "just:build"), ["x"])).toEqual(["just", "build", "x"]);
  });
});

describe("Taskfile", () => {
  it("lists tasks with desc, leaves out internal ones and passes arguments after --", () => {
    const root = project({
      "Taskfile.yml": [
        "version: '3'",
        "vars:",
        "  A: b",
        "tasks:",
        "  build:",
        "    desc: Build the binary",
        "    cmds:",
        "      - go build",
        "  setup:",
        "    internal: true",
        "    cmds: [true]",
        "  'lint:all':",
        "    cmds: [true]",
        "env:",
        "  X: y",
      ].join("\n"),
    });
    expect(found(root)).toEqual(["task:build", "task:lint:all"]);
    expect(taskOf(root, "task:build").description).toBe("Build the binary");
    expect(argvOf(taskOf(root, "task:build"), ["-v"])).toEqual(["task", "build", "--", "-v"]);
  });
});

describe("cargo aliases", () => {
  it("reads string and array aliases", () => {
    const root = project({
      ".cargo/config.toml": [
        "[build]",
        'target-dir = "out"',
        "[alias]",
        'xtask = "run --package xtask --"',
        't = ["test", "--workspace"]',
      ].join("\n"),
    });
    expect(found(root)).toEqual(["cargo:xtask", "cargo:t"]);
    expect(taskOf(root, "cargo:t").description).toBe("cargo test --workspace");
    expect(argvOf(taskOf(root, "cargo:xtask"), ["gen"])).toEqual(["cargo", "xtask", "gen"]);
  });
});

describe("pyproject scripts", () => {
  it("lists poe, pdm and rye tasks including sub-tables, each run by its own tool", () => {
    const root = project({
      "pyproject.toml": [
        "[project]",
        'name = "x"',
        "[tool.poe.tasks]",
        'lint = "ruff check ."',
        "docs = { cmd = 'mkdocs build', help = 'Build the docs' }",
        "[tool.poe.tasks.check]",
        'help = "Run all checks"',
        'sequence = ["lint", "docs"]',
        "[tool.pdm.scripts]",
        'serve = "uvicorn app:app"',
        "_.env = 'x'",
        "[tool.rye.scripts]",
        'fmt = ["ruff", "format"]',
      ].join("\n"),
    });
    expect(found(root)).toEqual([
      "python:lint",
      "python:docs",
      "python:check",
      "python:serve",
      "python:fmt",
    ]);
    expect(taskOf(root, "python:docs").description).toBe("Build the docs");
    expect(taskOf(root, "python:check").description).toBe("Run all checks");
    expect(argvOf(taskOf(root, "python:lint"), [])).toEqual(["poe", "lint"]);
    expect(argvOf(taskOf(root, "python:serve"), [])).toEqual(["pdm", "run", "serve"]);
    expect(argvOf(taskOf(root, "python:fmt"), [])).toEqual(["rye", "run", "fmt"]);
  });
});

describe("mise tasks", () => {
  it("reads inline and table tasks and file tasks, with descriptions", () => {
    const root = project({
      "mise.toml": [
        "[tools]",
        'node = "22"',
        "[tasks]",
        'lint = "oxlint"',
        "[tasks.build]",
        'description = "Build all"',
        'run = ["a", "b"]',
        '[tasks."test:unit"]',
        'run = "vitest"',
      ].join("\n"),
      "mise-tasks/deploy": '#!/bin/sh\n#MISE description="Ship it"\necho deploy\n',
      "mise-tasks/db/migrate": "#!/bin/sh\necho migrate\n",
    });
    expect(found(root)).toEqual([
      "mise:lint",
      "mise:build",
      "mise:test:unit",
      "mise:db:migrate",
      "mise:deploy",
    ]);
    expect(taskOf(root, "mise:build").description).toBe("Build all");
    expect(taskOf(root, "mise:deploy").description).toBe("Ship it");
    expect(argvOf(taskOf(root, "mise:db:migrate"), [])).toEqual(["mise", "run", "db:migrate"]);
  });
});

describe("sources setting", () => {
  it("leaves out sources that are not listed", () => {
    const root = project({
      "package.json": JSON.stringify({ scripts: { build: "x" } }),
      Makefile: "all:\n\t@true\n",
    });
    expect(found(root)).toEqual(["package.json:build", "make:all"]);
    expect(found(root, { sources: ["make"] })).toEqual(["make:all"]);
    expect(discover(root, { ...DEFAULTS, sources: [] })).toEqual([]);
  });
});

describe("resolve", () => {
  const root = project({
    "package.json": JSON.stringify({ scripts: { build: "x", lint: "y" } }),
    Makefile: "build:\n\t@true\n",
  });
  const tasks = discover(root, DEFAULTS);
  it("takes an id, or a name only one source has", () => {
    expect(resolve(tasks, "make:build")).toMatchObject({ task: { id: "make:build" } });
    expect(resolve(tasks, "lint")).toMatchObject({ task: { id: "package.json:lint" } });
  });
  it("names the candidates for an ambiguous name and none for an unknown one", () => {
    expect(resolve(tasks, "build")).toEqual({ candidates: ["package.json:build", "make:build"] });
    expect(resolve(tasks, "nope")).toEqual({ candidates: [] });
  });
});
