import type { Configuration } from "./config.ts";
import { commandEnv, launch } from "./exec.ts";
import type { Entry, State } from "./files.ts";
import { databaseTarget, productionReason, type Target } from "./guard.ts";
import { Refusal } from "./jobs.ts";
import { ALL, kindOf, URL_ARG, type Detection, type Kind, type Migration } from "./kinds.ts";

/** What the files and the tool say about the project's migrations. */
export interface Scan {
  readonly kind: Kind | undefined;
  readonly det: Detection | undefined;
  readonly migrations: readonly Migration[];
  readonly notes: readonly string[];
  /** Whether the tool said which migrations are applied. */
  readonly known: boolean;
  readonly target: Target | undefined;
  /** Why the database looks like production, "" when it does not or the guard is off. */
  readonly production: string;
}

/** A command ready to run: `display` is safe to show, `argv` has the database address filled in. */
export interface Command {
  readonly display: readonly string[];
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

/** The text with the database address (and its password) hidden. */
export function mask(text: string, target: Target | undefined): string {
  if (!target) return text;
  const password = /:\/\/[^:/@]*:([^@/]+)@/u.exec(target.url)?.[1];
  const hidden = text.replaceAll(target.url, "[redacted]");
  return password !== undefined && password.length >= 4
    ? hidden.replaceAll(password, "[redacted]")
    : hidden;
}

export function build(
  kind: Kind,
  det: Detection,
  args: readonly string[],
  target: Target | undefined,
  config: Configuration,
  root: string,
): Command {
  const display = [...kind.program(root, det), ...args];
  const needsUrl = kind.env !== undefined || display.includes(URL_ARG);
  if (needsUrl && !target)
    throw new Refusal(
      `${kind.label} needs the database address and ${config.urlVariable} is not set in ${config.envFiles.join(" or ")}.`,
    );
  const url = target?.url ?? "";
  return {
    display,
    argv: display.map((part) => (part === URL_ARG ? url : part)),
    env: commandEnv(config, {
      ...(target ? { [config.urlVariable]: url } : {}),
      ...(target ? kind.env?.(url) : undefined),
    }),
  };
}

/** The tool the project uses: the one the setting names, else the first whose files show up. */
export function detect(root: string, config: Configuration) {
  const found = ALL.flatMap((kind) => {
    if (config.tool !== "auto" && kind.id !== config.tool) return [];
    const det = kind.detect(root);
    return det
      ? [{ kind, det: config.directory === "" ? det : { ...det, dir: config.directory } }]
      : [];
  });
  return { chosen: found[0], others: found.slice(1).map((one) => one.kind.label) };
}

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

async function states(
  kind: Kind,
  det: Detection,
  entries: readonly Entry[],
  target: Target | undefined,
  config: Configuration,
  root: string,
  signal?: AbortSignal,
) {
  if (!kind.status || !kind.parse)
    return { marks: [], note: `${kind.label} cannot list which migrations are applied.` };
  let command: Command;
  try {
    command = build(kind, det, kind.status(det), target, config, root);
  } catch (error) {
    return { marks: [], note: error instanceof Error ? error.message : String(error) };
  }
  const launched = launch(command.argv, {
    cwd: root,
    env: command.env,
    timeoutMs: config.timeoutSeconds * 1000,
    cap: config.outputBytes,
  });
  const abort = () => launched.stop();
  signal?.addEventListener("abort", abort, { once: true });
  const outcome = await launched.done;
  signal?.removeEventListener("abort", abort);
  if (outcome.missing)
    return {
      marks: [],
      note: `${command.display[0]} is not installed here, so the status is unknown.`,
    };
  if (outcome.error !== "") return { marks: [], note: clip(mask(outcome.error, target), 300) };
  if (outcome.timedOut)
    return { marks: [], note: `The status command took longer than ${config.timeoutSeconds} s.` };
  const text = `${outcome.stdout}\n${outcome.stderr}`;
  const marks = kind.parse(text, entries);
  if (marks.length > 0 || entries.length === 0) return { marks, note: "" };
  const why = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line !== "");
  return {
    marks,
    note: `The status command ${outcome.code === 0 ? "printed nothing it could read" : `failed (exit ${outcome.code})`}${why ? `: ${clip(mask(why, target), 200)}` : "."}`,
  };
}

/** Looks at the workspace; a scan is reused for `cacheSeconds` and shared by calls made meanwhile. */
export class Scanner {
  private cached: { at: number; key: string; scan: Scan } | undefined;
  private inflight: { key: string; scan: Promise<Scan> } | undefined;

  constructor(
    private readonly root: string,
    private readonly clock: () => number = Date.now,
  ) {}

  invalidate(): void {
    this.cached = undefined;
  }

  scan(
    config: Configuration,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<Scan> {
    const key = JSON.stringify(config);
    const fresh =
      this.cached?.key === key && this.clock() - this.cached.at < config.cacheSeconds * 1000;
    if (!options.force && fresh && this.cached) return Promise.resolve(this.cached.scan);
    if (this.inflight?.key === key && !options.force) return this.inflight.scan;
    const scan = this.run(config, options.signal).then((result) => {
      this.cached = { at: this.clock(), key, scan: result };
      return result;
    });
    const mine = { key, scan };
    this.inflight = mine;
    void scan.then(
      () => this.inflight === mine && (this.inflight = undefined),
      () => this.inflight === mine && (this.inflight = undefined),
    );
    return scan;
  }

  private async run(config: Configuration, signal?: AbortSignal): Promise<Scan> {
    const { chosen, others } = detect(this.root, config);
    const target = databaseTarget(this.root, config);
    const reason = target && config.guard === "refuse" ? productionReason(target.url, config) : "";
    if (!chosen)
      return {
        kind: undefined,
        det: undefined,
        migrations: [],
        notes: [
          config.tool === "auto"
            ? "No migration tool found: no Prisma schema, Drizzle/Knex config, alembic.ini, manage.py and so on."
            : `${kindOf(config.tool)?.label ?? config.tool} is not set up in this workspace.`,
        ],
        known: false,
        target,
        production: reason,
      };
    const { kind, det } = chosen;
    const entries = kind.entries(this.root, det);
    const { marks, note } = await states(kind, det, entries, target, config, this.root, signal);
    const byId = new Map<string, State>(marks.map((mark) => [mark.id, mark.state]));
    const order = new Map(marks.map((mark, at) => [mark.id, at]));
    const migrations = entries
      .map((entry): Migration => ({ ...entry, state: byId.get(entry.id) ?? "unknown" }))
      .toSorted((a, b) =>
        kind.planOrder ? (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9) : 0,
      );
    return {
      kind,
      det,
      migrations,
      notes: [
        ...(note === "" ? [] : [note]),
        ...(others.length > 0
          ? [`Also found: ${others.join(", ")}. Set the tool in the package settings to use one.`]
          : []),
        ...(target ? [] : [`${config.urlVariable} is not set in ${config.envFiles.join(" or ")}.`]),
      ],
      known: marks.length > 0,
      target,
      production: reason,
    };
  }
}
