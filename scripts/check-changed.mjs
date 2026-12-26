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
  scanCoupling,
  sourceFiles,
} from "./affected-tests.mjs";
import { notImported, selectUnitTests } from "./unit-selection.mjs";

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
const RELATED = /^(?:apps|plugins|tests\/unit\/sypi)\//u;
// A plugin's own code is judged by its tests; its manifest and other files stay broad.
const PLUGIN_CODE = /^plugins\/[^/]+\/(?=(?:src|test)\/)/u;
const helper = (path) => path.startsWith("tests/helpers/");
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
  const related = existing.filter((path) => RELATED.test(path));
  // Why a passing `check:fast` would still not cover this change; the CI plan above is stricter.
  const uncovered = paths.flatMap((path) => {
    if (documentationPath(path)) return [];
    if (missing.includes(path)) return [`deleted or renamed: ${path}`];
    const why = wideningReason(path.replace(PLUGIN_CODE, ""));
    if (why) return [`${why}: ${path}`];
    if (tests.includes(path) || sources.includes(path) || RELATED.test(path)) return [];
    return [`no related tests for: ${path}`];
  });
  const select = (targets) => {
    try {
      const result = selectUnitTests(
        ROOT,
        targets.map((path) => ({ status: "M", path })),
      );
      if (result.scope !== "affected") return { files: [], reasons: result.reasons };
      return {
        files: result.files,
        reasons: result.files.length ? [] : [`No related tests selected: ${targets[0]}`],
      };
    } catch (error) {
      return { files: [], reasons: [`Related-test resolution unavailable: ${error.message}`] };
    }
  };
  if (sources.length) {
    const found = select(sources);
    // Client journeys run for a package change only when nothing else reaches it.
    const outside = found.files.filter((path) => !inClient(path));
    const files = outside.length ? outside : found.files;
    uncovered.push(...found.reasons);
    selected = [...new Set([...selected, ...files])].toSorted(compare);
    if (!broad) {
      reasons.push(...found.reasons);
      try {
        reasons.push(
          ...scanCoupling(ROOT, [
            ...paths,
            ...sourceFiles(ROOT, [
              "packages",
              "bench",
              "tests/unit/protocol",
              "tests/unit/runtime",
              "tests/unit/client",
              "tests/unit/bench",
              "tests/consumer",
              "tests/platform",
              "tests/helpers",
            ]).filter((path) => !paths.includes(path)),
          ]),
        );
      } catch (error) {
        reasons.push(`Related-test resolution unavailable: ${error.message}`);
      }
      if (
        selected.some(
          (path) => !path.endsWith(".test.ts") || !TEST_ROOTS.some((root) => path.startsWith(root)),
        )
      )
        reasons.push("Resolver selected an unsupported test root or extension.");
      if (!selected.length)
        reasons.push("No related tests selected; behavior qualification is unavailable.");
      broad = reasons.length > 0;
    }
  }
  if (related.length) {
    const found = select(related);
    reasons.push(...found.reasons);
    uncovered.push(...found.reasons);
    selected = [...new Set([...selected, ...found.files])].toSorted(compare);
  }
  // A test can name a file, or read its folder, without ever loading it.
  const code = existing.filter((path) => /\.[cm]?[jt]sx?$/u.test(path) && !tests.includes(path));
  if (code.length)
    uncovered.push(
      ...notImported(ROOT, selected, code).map((path) => `no selected test imports: ${path}`),
    );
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
  for (const [config, cwd, files] of [
    ["vitest.base.ts", ".", selected.filter((path) => !inClient(path) && !helper(path))],
    ["vitest.config.ts", ".", selected.filter(helper)],
    ["apps/sypi/vitest.config.ts", "apps/sypi", selected.filter(inClient)],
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
  const plan = {
    preparationDurationMs: Date.now() - preparationStarted,
    paths,
    selectedTests: selected,
    commands,
    reasons,
    broaderQualificationRequired: broad,
    integrationCommand: "pnpm run check",
    outcome: "not-run",
  };
  return { plan, uncovered: [...new Set(uncovered)] };
}
try {
  const option = options(process.argv.slice(2));
  const { plan, uncovered } = planFor(changes(option));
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
      const output = runBounded(command.command, command.args, {
        cwd: command.cwd,
        timeout: Math.min(120000, remaining),
      });
      if (output) process.stdout.write(output);
    }
    if (uncovered.length) {
      const more = uncovered.length > 1 ? ` (+${uncovered.length - 1} more)` : "";
      throw new Error(
        `the checks above passed, but this change needs the full suite: run pnpm run check and pnpm run test:unit. ${uncovered[0].split("\n")[0]}${more}`,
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
