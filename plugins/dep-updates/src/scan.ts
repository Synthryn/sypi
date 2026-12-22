import { plural } from "@synthryn/sypi/sdk/host";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseCargoAudit,
  parseNpmAudit,
  parsePnpmAudit,
  parseYarnAudit,
  type Advisories,
} from "./audit.ts";
import { declared } from "./cargo.ts";
import type { Configuration, Ecosystem } from "./config.ts";
import { commandEnv, launch, type Outcome } from "./exec.ts";
import {
  entry,
  parseCargo,
  parseGo,
  parseNode,
  parsePython,
  parseYarn,
  type Outdated,
} from "./parse.ts";
import { RANK } from "./semver.ts";

/** What the tools may print: a big monorepo's `npm outdated` is a few MB at most. */
const SCAN_CAP = 8_000_000;
const REGISTRY_BATCH = 4;

export interface EcosystemScan {
  readonly id: Ecosystem;
  /** The program that checks and upgrades: npm, pnpm, yarn, cargo, pip or go. */
  readonly manager: string;
  /** The command line that runs it (`python3 -m pip` when there is no `pip`). */
  readonly command: readonly string[];
  readonly status: "ok" | "missing" | "failed";
  readonly note: string;
  readonly items: readonly Outdated[];
  /** What the audit reported, by package (also for packages that are not outdated). */
  readonly advisories: Advisories;
  /** How the latest versions were found. */
  readonly source: "tool" | "registry";
}

export interface Scan {
  readonly at: number;
  readonly ecosystems: readonly EcosystemScan[];
}

/** Gets the newest version of a crate from the registry; throws with words a person can act on. */
export type Registry = (name: string) => Promise<string>;

export interface Options {
  /** Scan again even when a fresh scan is cached. */
  readonly force?: boolean;
  readonly signal?: AbortSignal;
  /** Where crate versions come from when `cargo outdated` is not installed. */
  readonly registry?: Registry;
}

const noRegistry: Registry = () => Promise.reject(new Error("no registry is available"));

const NONE: Advisories = new Map();
const firstLine = (text: string) => text.trim().split("\n")[0]?.slice(0, 200) ?? "";

/** A `*` pattern as a regular expression; the rest is literal. */
const globOf = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/gu, "\\$&").replaceAll("*", ".*")}$`, "u");

function ignored(config: Configuration, name: string): boolean {
  return config.ignore.some((pattern) => globOf(pattern).test(name));
}

/** Runs the outdated checks and audits for the workspace's ecosystems; a finished scan is reused for a while. */
export class Scanner {
  private cached: { key: string; at: number; scan: Promise<Scan> } | undefined;

  constructor(
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** The ecosystems the workspace has files for. */
  detect(config: Configuration): Ecosystem[] {
    const has = (name: string) => existsSync(join(this.workspace, name));
    const found: Ecosystem[] = [];
    if (has("package.json")) found.push("node");
    if (has("Cargo.toml")) found.push("cargo");
    const files = readdirSync(this.workspace);
    if (
      files.some((file) =>
        /^requirements.*\.txt$|^(?:pyproject\.toml|Pipfile|setup\.py|setup\.cfg|uv\.lock|poetry\.lock)$/u.test(
          file,
        ),
      )
    )
      found.push("python");
    if (has("go.mod")) found.push("go");
    return found.filter((id) => config.ecosystems.includes(id));
  }

  /** `npm`, `pnpm` or `yarn`: the setting, else package.json's `packageManager`, else the lockfile. */
  private manager(config: Configuration): "npm" | "pnpm" | "yarn" {
    if (config.packageManager !== "auto") return config.packageManager;
    try {
      const pin: unknown = JSON.parse(readFileSync(join(this.workspace, "package.json"), "utf8"));
      const manager: unknown =
        typeof pin === "object" && pin !== null ? Reflect.get(pin, "packageManager") : undefined;
      const name = typeof manager === "string" ? manager.split("@")[0] : "";
      if (name === "pnpm" || name === "yarn" || name === "npm") return name;
    } catch {
      // An unreadable package.json is reported by the tool itself.
    }
    if (existsSync(join(this.workspace, "pnpm-lock.yaml"))) return "pnpm";
    return existsSync(join(this.workspace, "yarn.lock")) ? "yarn" : "npm";
  }

  /** Forgets the cached scan: an upgrade changed what the tools will say. */
  invalidate(): void {
    this.cached = undefined;
  }

  /** The scan, from the cache while it is fresh and the settings that shape it have not changed. */
  scan(config: Configuration, options: Options = {}): Promise<Scan> {
    const { force = false, signal } = options;
    const key = JSON.stringify([
      config.ecosystems,
      config.packageManager,
      config.path,
      config.ignore,
      config.directOnly,
      config.audit,
      config.registryLookups,
      config.registryLimit,
      config.destinations,
      config.timeoutSeconds,
    ]);
    const known = this.cached;
    if (!force && known?.key === key && this.clock() - known.at < config.cacheSeconds * 1000)
      return known.scan;
    const scan = this.build(config, options);
    const mine = { key, at: this.clock(), scan };
    this.cached = mine;
    // A scan that was cancelled or failed must not be served again.
    void (async () => {
      try {
        await scan;
        if (signal?.aborted && this.cached === mine) this.cached = undefined;
      } catch {
        if (this.cached === mine) this.cached = undefined;
      }
    })();
    return scan;
  }

  private async build(config: Configuration, { signal, registry }: Options): Promise<Scan> {
    const env = commandEnv(config);
    const run = (argv: readonly string[]): Promise<Outcome> => {
      const started = launch(argv, {
        cwd: this.workspace,
        env,
        timeoutMs: config.timeoutSeconds * 1000,
        cap: SCAN_CAP,
      });
      signal?.addEventListener("abort", () => started.stop(), { once: true });
      return started.done;
    };
    const ecosystems = await Promise.all(
      this.detect(config).map((id) => {
        if (id === "node") return this.node(config, run);
        if (id === "cargo") return this.cargo(config, run, registry);
        if (id === "python") return this.python(run);
        return this.go(config, run);
      }),
    );
    return {
      at: this.clock(),
      ecosystems: ecosystems.map((one) => ({
        ...one,
        items: one.items
          .filter((item) => !ignored(config, item.name))
          .map((item) => ({ ...item, advisories: one.advisories.get(item.name) ?? [] }))
          .toSorted(
            (a, b) =>
              Number(b.advisories.length > 0) - Number(a.advisories.length > 0) ||
              RANK[b.jump] - RANK[a.jump] ||
              (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
          ),
      })),
    };
  }

  private async node(config: Configuration, run: Run): Promise<EcosystemScan> {
    const manager = this.manager(config);
    const outdated = {
      npm: ["npm", "outdated", "--json"],
      pnpm: ["pnpm", "outdated", "--format", "json"],
      yarn: ["yarn", "outdated", "--json"],
    }[manager];
    const audit = {
      npm: [["npm", "audit", "--json"], parseNpmAudit],
      pnpm: [["pnpm", "audit", "--json"], parsePnpmAudit],
      yarn: [["yarn", "audit", "--json"], parseYarnAudit],
    }[manager] as [string[], (output: string) => Advisories | undefined];
    const [checked, advisories] = await Promise.all([
      check(run, outdated, manager === "yarn" ? parseYarn : parseNode),
      config.audit ? audited(run, audit[0], audit[1]) : NONE,
    ]);
    return { id: "node", manager, command: [manager], source: "tool", advisories, ...checked };
  }

  private async go(config: Configuration, run: Run): Promise<EcosystemScan> {
    const checked = await check(run, ["go", "list", "-u", "-m", "-json", "all"], (output) =>
      parseGo(output, config.directOnly),
    );
    return {
      id: "go",
      manager: "go",
      command: ["go"],
      source: "tool",
      advisories: NONE,
      ...checked,
    };
  }

  private async python(run: Run): Promise<EcosystemScan> {
    const list = ["list", "--outdated", "--format", "json"];
    let checked = await check(run, ["pip", ...list], parsePython);
    let command = ["pip"];
    if (checked.status === "missing") {
      command = ["python3", "-m", "pip"];
      checked = await check(run, [...command, ...list], parsePython);
      if (checked.status === "missing") checked = { ...checked, note: "pip is not installed." };
    }
    return { id: "python", manager: "pip", command, source: "tool", advisories: NONE, ...checked };
  }

  private async cargo(
    config: Configuration,
    run: Run,
    registry?: Registry,
  ): Promise<EcosystemScan> {
    const base = { id: "cargo", manager: "cargo", command: ["cargo"] } as const;
    const [checked, advisories] = await Promise.all([
      check(run, ["cargo", "outdated", "--format", "json", "--root-deps-only"], parseCargo, true),
      config.audit ? audited(run, ["cargo", "audit", "--json"], parseCargoAudit) : NONE,
    ]);
    if (checked.status === "ok") return { ...base, source: "tool", advisories, ...checked };
    if (!config.registryLookups)
      return {
        ...base,
        source: "tool",
        advisories,
        status: "failed",
        note: "cargo outdated is not installed and registry lookups are turned off in the settings.",
        items: [],
      };
    return {
      ...base,
      source: "registry",
      advisories,
      ...(await this.fromRegistry(config, registry)),
    };
  }

  /** The crates Cargo.toml declares, asked of the registry a few at a time. */
  private async fromRegistry(config: Configuration, registry?: Registry) {
    const crates = declared(this.workspace);
    const asked = crates.slice(0, config.registryLimit);
    const items: Outdated[] = [];
    let problem = "";
    for (let at = 0; at < asked.length; at += REGISTRY_BATCH) {
      if (problem !== "") break;
      await Promise.all(
        asked.slice(at, at + REGISTRY_BATCH).map(async (crate) => {
          try {
            const latest = await (registry ?? noRegistry)(crate.name);
            const found = entry("cargo", { ...crate, latest });
            if (found) items.push(found);
          } catch (error) {
            problem ||= error instanceof Error ? error.message : String(error);
          }
        }),
      );
    }
    const note =
      problem !== ""
        ? `crates.io could not be asked: ${problem}`
        : `cargo outdated is not installed: asked crates.io for ${plural(asked.length, "crate")}${
            crates.length > asked.length
              ? ` of ${crates.length} (raise registryLimit for the rest)`
              : ""
          }.`;
    return { status: problem === "" ? ("ok" as const) : ("failed" as const), note, items };
  }
}

type Run = (argv: readonly string[]) => Promise<Outcome>;

/** One outdated command: its parsed items, or why there are none. */
async function check(
  run: Run,
  argv: readonly string[],
  parse: (output: string) => Outdated[] | undefined,
  subcommand = false,
): Promise<{ status: "ok" | "missing" | "failed"; note: string; items: Outdated[] }> {
  const result = await run(argv);
  const program = argv[0] ?? "";
  if (result.missing) return { status: "missing", note: `${program} is not installed.`, items: [] };
  // `cargo outdated` is a plugin of cargo: cargo itself answers that the subcommand does not exist.
  if (subcommand && /no such (?:sub)?command/iu.test(result.stderr))
    return {
      status: "missing",
      note: `${argv.slice(0, 2).join(" ")} is not installed.`,
      items: [],
    };
  if (result.timedOut) return { status: "failed", note: `${argv.join(" ")} timed out.`, items: [] };
  // A tool that lists nothing prints nothing (npm) and exits 0 or 1; a crash prints nothing and exits higher.
  const items =
    result.stdout.trim() === "" ? ((result.code ?? 2) <= 1 ? [] : undefined) : parse(result.stdout);
  if (items !== undefined) return { status: "ok", note: "", items };
  const why = firstLine(result.stderr) || firstLine(result.stdout) || result.error;
  return {
    status: "failed",
    note: `${argv.join(" ")} ${result.code === null ? "did not run" : `exited ${result.code}`}${why === "" ? "" : `: ${why}`}`,
    items: [],
  };
}

/** An audit's advisories; a missing tool or an unreadable answer is no advisories, not an error. */
async function audited(
  run: Run,
  argv: readonly string[],
  parse: (output: string) => Advisories | undefined,
): Promise<Advisories> {
  const result = await run(argv);
  return (!result.missing && parse(result.stdout)) || NONE;
}
