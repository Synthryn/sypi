import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { arch, platform, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { SETTINGS } from "../config/definitions.ts";
import { sypiHome } from "../config/home.ts";
import { formatProblem } from "../config/settings.ts";
import { installedVersion } from "../features/update/version.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";
import { maskedValue, where } from "./config.ts";
import { openSettings, processIo, splitFlags, type Io } from "./shared-io.ts";

const USAGE = `usage: sypi debug config [--all]
       sypi debug auth
       sypi debug bundle [--out <file>]
`;
const LOG_LINES = 200;
const redactor = new Redactor();

/** Every setting that differs from its default (or all of them), values masked, with where each comes from. */
function settingsReport(io: Io, all: boolean) {
  const settings = openSettings(io);
  try {
    const entries = SETTINGS.definitions
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .flatMap((definition) => {
        const effective = settings.effective(definition);
        if (!all && effective.source.layer === "default") return [];
        return [
          {
            id: definition.id,
            value: maskedValue(definition, effective.value),
            source: where(effective.source),
          },
        ];
      });
    return { entries, problems: settings.problems.map(formatProblem) };
  } finally {
    settings.close();
  }
}

/** The last lines of the newest `*.log` files under the home, secrets masked; none exist unless something wrote one. */
function recentLogs(home: string): { file: string; lines: string[] }[] {
  const found: { file: string; time: number }[] = [];
  for (const dir of [join(home, "logs"), join(home, "state")]) {
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".log")) continue;
        const file = join(dir, name);
        found.push({ file, time: statSync(file).mtimeMs });
      }
    } catch {
      // No such folder: nothing to include.
    }
  }
  return found
    .toSorted((a, b) => b.time - a.time)
    .slice(0, 3)
    .map(({ file }) => ({
      file,
      lines: readFileSync(file, "utf8")
        .split("\n")
        .slice(-LOG_LINES)
        .map((line) => redactor.text("log", line)),
    }));
}

async function authStates(io: Io, stateDirectory: string | undefined): Promise<string[]> {
  const { source, close } = await io.models(stateDirectory);
  try {
    const listing = await source.providers();
    if (!listing.ok) throw new Error(listing.reason);
    return listing.providers.map((provider) => {
      const accounts = provider.accounts.map((a) => `${a.accountId} (${a.billing})`);
      const state = accounts.length === 0 ? "not signed in" : `signed in: ${accounts.join(", ")}`;
      return `${provider.id} [${provider.flow}] ${state}${provider.refusal === undefined ? "" : ` (unavailable: ${provider.refusal})`}`;
    });
  } finally {
    await close();
  }
}

/** `sypi debug config|auth|bundle`: returns the exit code. Nothing it prints or writes holds a secret value. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--out", "--state-directory"], ["--all"]);
  if (typeof parsed === "string") {
    io.err(`sypi debug: ${parsed}\n${USAGE}`);
    return 2;
  }
  const [verb, ...extra] = parsed.positional;
  try {
    if (verb === "config" && extra.length === 0) {
      const { entries, problems } = settingsReport(io, parsed.on.has("--all"));
      io.out(
        `${[
          ...entries.map((e) => `${e.id} = ${e.value}  [${e.source}]`),
          ...problems.map((p) => `problem: ${p}`),
        ].join("\n")}\n`,
      );
      return 0;
    }
    if (verb === "auth" && extra.length === 0) {
      io.out(`${(await authStates(io, parsed.values.get("--state-directory"))).join("\n")}\n`);
      return 0;
    }
    if (verb === "bundle" && extra.length === 0) {
      const began = performance.now();
      const loaded = settingsReport(io, true);
      const settingsMs = performance.now() - began;
      const home = sypiHome(io.env);
      const bundle = {
        generatedAt: new Date().toISOString(),
        version: installedVersion(),
        platform: {
          os: platform(),
          release: release(),
          arch: arch(),
          node: process.version,
        },
        settings: loaded.entries,
        settingsProblems: loaded.problems,
        logs: recentLogs(home),
        timings: {
          settingsLoadMs: Math.round(settingsMs),
          processUptimeMs: Math.round(process.uptime() * 1000),
        },
      };
      const out = resolve(
        io.cwd,
        parsed.values.get("--out") ??
          `sypi-debug-${new Date().toISOString().replace(/[:.]/gu, "-")}.json`,
      );
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, `${JSON.stringify(bundle, null, 2)}\n`, {
        mode: 0o600,
      });
      io.out(`${out}\n`);
      return 0;
    }
    io.err(
      `sypi debug: ${verb === undefined ? "missing command" : `unknown command "${verb}"`}\n${USAGE}`,
    );
    return 2;
  } catch (error) {
    io.err(`sypi debug: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
