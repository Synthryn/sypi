#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  compare,
  safePath,
  statusPaths,
  diffPaths,
  documentationPath,
  wideningReason,
  runBounded,
  runSelectedSupervisor,
  selectTests,
  sourceFiles,
} from "./affected-tests.mjs";
import { selectUnitTests } from "./unit-selection.mjs";

const ROOT = realpathSync(
  execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 5000 }).trim(),
);
const TEST_ROOTS = [
  "packages/protocol/src/",
  "packages/runtime/src/",
  "packages/client/src/",
  "tests/unit/protocol/",
  "tests/unit/runtime/",
  "tests/unit/client/",
  "tests/unit/bench/",
  "tests/consumer/",
  "tests/platform/",
  "bench/",
];
function inClient(path) {
  return path.startsWith("tests/unit/sypi/");
}
function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", timeout: 5000 });
}
function options(args) {
  const result = { plan: false, staged: false, explicit: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") {
      result.explicit = args.slice(i + 1);
      break;
    }
    if (args[i] === "--plan") result.plan = true;
    else if (args[i] === "--staged") result.staged = true;
    else if (args[i] === "--base" && args[i + 1] && !args[i + 1].startsWith("-"))
      result.base = args[++i];
    else throw new Error(`unknown or incomplete option: ${args[i]}`);
  }
  if (result.staged && result.base) throw new Error("--staged cannot be combined with --base");
  return result;
}
function changes(option) {
  if (option.explicit.length) return option.explicit;
  if (option.base)
    return diffPaths(git(["diff", "--name-status", "-z", option.base + "...HEAD", "--"]));
  if (option.staged) return diffPaths(git(["diff", "--cached", "--name-status", "-z", "--"]));
  return statusPaths(git(["status", "--porcelain=v1", "-z", "--untracked-files=all"]));
}
function planFor(paths) {
  const preparationStarted = Date.now();
  paths = [...new Set(paths.map((path) => safePath(ROOT, path)))].toSorted(compare);
  const reasons = [];
  const commands = [];
  const existing = paths.filter(
    (path) => existsSync(join(ROOT, path)) && statSync(join(ROOT, path)).isFile(),
  );
  const tests = paths.filter(
    (path) => path.endsWith(".test.ts") && TEST_ROOTS.some((root) => path.startsWith(root)),
  );
  const sources = paths.filter(
    (path) =>
      /\.tsx?$/u.test(path) &&
      TEST_ROOTS.some((root) => path.startsWith(root)) &&
      !path.endsWith(".test.ts"),
  );
  const unsupported = paths.filter(
    (path) =>
      !documentationPath(path) &&
      ((!tests.includes(path) && !sources.includes(path)) ||
        /(?:^|\/)(?:fixtures?|assets?)(?:\/|$)/u.test(path)),
  );
  const missing = paths.filter((path) => !existsSync(join(ROOT, path)));
  const widened = paths.filter((path) => wideningReason(path) !== undefined);
  for (const path of widened)
    reasons.push(
      `Shared/protocol/security/native/packaging/toolchain/CI path ${path} (${wideningReason(path)}) requires broader qualification.`,
    );
  if (unsupported.length || missing.length)
    reasons.push(
      `Broader qualification required for unknown/shared/configuration/asset or deleted paths: ${[...new Set([...unsupported, ...missing])].join(", ")}`,
    );
  let broad = reasons.length > 0;
  let selected = tests.filter((path) => existing.includes(path));
  if (sources.length && !broad) {
    try {
      const result = selectTests(
        ROOT,
        ["vitest.config.ts", "vitest.base.ts"],
        paths,
        sourceFiles(ROOT, [
          "packages",
          "bench",
          "tests/unit/protocol",
          "tests/unit/runtime",
          "tests/unit/client",
          "tests/unit/bench",
          "tests/consumer",
          "tests/platform",
          "tests/helpers",
        ]),
      );
      broad = result.broaderQualificationRequired;
      reasons.push(...result.reasons);
      selected = [...new Set([...selected, ...result.files])].toSorted(compare);
      if (
        selected.some(
          (path) => !path.endsWith(".test.ts") || !TEST_ROOTS.some((root) => path.startsWith(root)),
        )
      ) {
        broad = true;
        reasons.push("Resolver selected an unsupported test root or extension.");
      }
      if (!selected.length) {
        broad = true;
        reasons.push("No related tests selected; behavior qualification is unavailable.");
      }
    } catch (error) {
      broad = true;
      reasons.push(`Related-test resolution unavailable: ${error.message}`);
    }
  }
  const related = existing.filter((path) => /^(?:apps|plugins|tests\/unit\/sypi)\//u.test(path));
  let relatedFiles = [];
  if (related.length) {
    try {
      const result = selectUnitTests(
        ROOT,
        related.map((path) => ({ status: "M", path })),
      );
      if (result.scope === "affected")
        relatedFiles = result.files.filter((path) => !selected.includes(path));
      else reasons.push(...result.reasons);
    } catch (error) {
      reasons.push(`Related-test resolution unavailable: ${error.message}`);
    }
  }
  const lint = existing.filter(
    (path) =>
      /\.(?:[cm]?js|jsx|ts|tsx)$/u.test(path) &&
      [
        "packages/",
        "apps/sypi/src/",
        "plugins/",
        "bench/",
        "scripts/",
        "tests/unit/",
        "tests/helpers/",
        "tests/integration/",
        "tests/consumer/",
      ].some((root) => path.startsWith(root)),
  );
  const format = existing.filter((path) =>
    /\.(?:[cm]?js|jsx|ts|tsx|json|jsonc|md|yaml|yml|toml)$/u.test(path),
  );
  const command = (args, kind) => ({ command: process.execPath, args, cwd: ROOT, kind });
  if (lint.length)
    commands.push(
      command(
        [
          join(ROOT, "node_modules/oxlint/bin/oxlint"),
          "--type-aware",
          "--deny-warnings",
          "--no-error-on-unmatched-pattern",
          ...lint.map((p) => join(ROOT, p)),
        ],
        "lint",
      ),
    );
  if (format.length)
    commands.push(
      command(
        [
          join(ROOT, "node_modules/oxfmt/bin/oxfmt"),
          "--check",
          "--no-error-on-unmatched-pattern",
          ...format.map((p) => join(ROOT, p)),
        ],
        "format",
      ),
    );
  const contracts = /^packages\/(?:protocol|plugin-sdk)\//u;
  const projects = [
    ["tsconfig.json", /./u],
    ["apps/sypi/tsconfig.json", /^(?:apps|tests\/unit\/sypi)\//u],
    ["plugins/tsconfig.json", /^(?:plugins|tests\/(?:fixtures|integration))\//u],
  ];
  for (const [project, area] of projects)
    if (paths.some((path) => area.test(path) || contracts.test(path)))
      commands.push(
        command(
          [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", project, "--noEmit"],
          "typecheck",
        ),
      );
  for (const path of selected) {
    const args = [
      join(ROOT, "scripts/test.mjs"),
      "--files",
      path,
      "--process-scope",
      "group",
      "--deadline-ms",
      "120000",
    ];
    if (process.env.SYPI_TEST_EXTERNAL_INPUTS)
      args.push("--external-inputs", process.env.SYPI_TEST_EXTERNAL_INPUTS);
    commands.push(command(args, "selected-test"));
  }
  for (const [config, cwd, files] of [
    ["vitest.base.ts", ".", relatedFiles.filter((path) => !inClient(path))],
    ["apps/sypi/vitest.config.ts", "apps/sypi", relatedFiles.filter(inClient)],
  ])
    if (files.length)
      commands.push({
        ...command(
          [
            join(ROOT, "node_modules/vitest/vitest.mjs"),
            "run",
            "--config",
            join(ROOT, config),
            ...files,
          ],
          "related-test",
        ),
        cwd: join(ROOT, cwd),
      });
  return {
    preparationDurationMs: Date.now() - preparationStarted,
    paths,
    selectedTests: [...selected, ...relatedFiles].toSorted(compare),
    commands,
    reasons,
    broaderQualificationRequired: broad,
    integrationCommand: "pnpm run check",
    outcome: "not-run",
  };
}
try {
  const option = options(process.argv.slice(2));
  const plan = planFor(changes(option));
  if (option.plan) console.log(JSON.stringify(plan, null, 2));
  else {
    const started = Date.now();
    for (const command of plan.commands) {
      for (const path of plan.paths) safePath(ROOT, path);
      const remaining = 300000 - plan.preparationDurationMs - (Date.now() - started);
      if (remaining <= 0) throw new Error("changed-check phase budget exhausted");
      if (command.kind === "related-test") {
        runSelectedSupervisor(command.command, command.args, command.cwd, remaining);
        continue;
      }
      if (command.kind === "selected-test") {
        if (remaining < 120000)
          throw new Error(
            "Not enough time left for a selected test's deadline; broader qualification required.",
          );
        runSelectedSupervisor(command.command, command.args, command.cwd);
        continue;
      }
      const output = runBounded(command.command, command.args, {
        cwd: command.cwd,
        timeout: Math.min(120000, remaining),
      });
      if (output) process.stdout.write(output);
    }
    if (plan.broaderQualificationRequired) {
      const more = plan.reasons.length > 1 ? ` (+${plan.reasons.length - 1} more, see --plan)` : "";
      throw new Error(
        `the checks above passed, but this change needs the full suite: run pnpm run check and pnpm run test:unit. ${plan.reasons[0].split("\n")[0]}${more}`,
      );
    }
    console.log(
      JSON.stringify({ ...plan, outcome: plan.commands.length ? "passed" : "no-changes" }),
    );
  }
} catch (error) {
  console.error(`check:fast: ${error.message}`);
  process.exitCode = 2;
}
