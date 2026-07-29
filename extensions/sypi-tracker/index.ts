/**
 * sypi-tracker: a vendor-neutral issue tracker as ONE `tracker` tool
 * (`op:` param). Which tracker answers is a profile choice: `tracker.backend`
 * names a row in the roster below, and every op dispatches through the
 * TrackerBackend interface, so the tool's name, ops, and schema never change
 * with the vendor. The first row drives the user's own authenticated GitHub
 * CLI — no credential ever passes through this project. Read-only by default;
 * `tracker.readOnly: false` in the profile exposes the write ops.
 */
import { Type, type Static } from "typebox";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import {
  activeProfile,
  readExtConfig,
  readProfile,
  type ConfigCoercers,
  type ReadExtConfigOptions,
} from "../../core/profile.ts";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import {
  boundText,
  TrackerError,
  type BackendDeps,
  type BackendFactory,
  type TrackerBackend,
  type TrackerExec,
} from "./backend.ts";
import { buildGithubBackend } from "./github.ts";

/** Per-run CLI timeout (ms) — a safety cap, not a perf expectation. */
const EXEC_TIMEOUT_MS = 60_000;

/** Backend roster: the names `tracker.backend` may select, one row per vendor module. */
const BACKENDS: ReadonlyMap<string, BackendFactory> = new Map([["github", buildGithubBackend]]);

export function backendNames(): string[] {
  return [...BACKENDS.keys()];
}

export function resolveBackend(name: string, deps: BackendDeps): TrackerBackend {
  const factory = BACKENDS.get(name);
  if (factory === undefined) {
    throw new TrackerError(
      `unknown tracker backend "${name}" - set tracker.backend to one of: ` +
        backendNames().join(", "),
    );
  }
  return factory(deps);
}

/** The profile's `tracker` block, resolved to concrete values. */
export interface TrackerConfig {
  backend: string;
  /** Target repository/project; "" means the backend's own default (the cwd's repo). */
  repo: string;
  readOnly: boolean;
}

const CONFIG_DEFAULTS: TrackerConfig = { backend: "github", repo: "", readOnly: true };

const COERCERS: ConfigCoercers<TrackerConfig> = {
  backend: (raw) => (typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined),
  repo: (raw) => (typeof raw === "string" ? raw.trim() : undefined),
  readOnly: (raw) => (typeof raw === "boolean" ? raw : undefined),
};

/** Resolve the active profile's `tracker` block per key; bad values warn once and default. */
export function resolveTrackerConfig(onBadKey?: (message: string) => void): TrackerConfig {
  const profile = readProfile(activeProfile());
  const options: ReadExtConfigOptions = { scope: "tracker" };
  if (onBadKey !== undefined) options.onBadKey = (message) => onBadKey(message);
  return readExtConfig(profile?.tracker, COERCERS, CONFIG_DEFAULTS, options);
}

/** Read ops: always exposed. */
export const READ_OPS = ["search", "get_issue"] as const;
/** Write ops: hidden from the schema and rejected by dispatch in read-only mode. */
export const WRITE_OPS = ["create_issue", "update_issue", "transition", "comment"] as const;
const WRITE_OP_SET: ReadonlySet<string> = new Set(WRITE_OPS);

// Op literals are written out (not derived from READ_OPS/WRITE_OPS) so TypeBox
// preserves the string-literal union the exhaustive dispatch switch depends on.
const READ_OP_SCHEMAS = [Type.Literal("search"), Type.Literal("get_issue")] as const;
const WRITE_OP_SCHEMAS = [
  Type.Literal("create_issue"),
  Type.Literal("update_issue"),
  Type.Literal("transition"),
  Type.Literal("comment"),
] as const;

/** Optional args shared by every op: identical in read-only and full schemas. */
const commonProperties = {
  query: Type.Optional(Type.String({ description: "search text (op:search)" })),
  limit: Type.Optional(Type.Number({ description: "max results (op:search, default 10)" })),
  id: Type.Optional(Type.String({ description: "issue id, e.g. 42 or #42 (issue ops)" })),
  title: Type.Optional(Type.String({ description: "issue title (op:create_issue|update_issue)" })),
  body: Type.Optional(
    Type.String({
      description: "issue body (op:create_issue|update_issue) or comment text (op:comment)",
    }),
  ),
  state: Type.Optional(
    Type.String({ description: 'target state, "open" or "closed" (op:transition)' }),
  ),
};

const parameters = Type.Object({
  op: Type.Union([...READ_OP_SCHEMAS, ...WRITE_OP_SCHEMAS], {
    description: "which issue-tracker operation to run",
  }),
  ...commonProperties,
});

const readOnlyParameters = Type.Object({
  op: Type.Union([...READ_OP_SCHEMAS], {
    description: "which read-only issue-tracker operation to run",
  }),
  ...commonProperties,
});

const FULL_DESCRIPTION =
  "Issue tracker over the backend the profile selects (tracker.backend). " +
  "op:search, op:get_issue, op:create_issue, op:update_issue, op:transition, " +
  "op:comment. Returns compact summaries, not raw JSON.";

const READ_ONLY_DESCRIPTION =
  "Issue tracker over the backend the profile selects (tracker.backend) — " +
  "READ-ONLY (no writes). op:search, op:get_issue. Returns compact summaries, not raw JSON.";

type Params = Static<typeof parameters>;

function need(value: string | undefined, op: string, name: string): string {
  if (value === undefined || value === "") {
    throw new TrackerError(`op:${op} requires ${name}`);
  }
  return value;
}

async function dispatch(
  backend: TrackerBackend,
  params: Params,
  readOnly: boolean,
  signal: AbortSignal | undefined,
): Promise<string> {
  // Defense in depth: the read-only schema already hides write ops from the
  // model, but the schema is only advisory — reject them here too.
  if (readOnly && WRITE_OP_SET.has(params.op)) {
    throw new TrackerError(
      `op:${params.op} is a write operation, blocked: tracker is read-only - ` +
        "set tracker.readOnly to false in the profile to allow writes",
    );
  }
  switch (params.op) {
    case "search":
      return backend.search(need(params.query, params.op, "query"), params.limit ?? 10, signal);
    case "get_issue":
      return backend.getIssue(need(params.id, params.op, "id"), signal);
    case "create_issue":
      return backend.createIssue(
        {
          title: need(params.title, params.op, "title"),
          ...(params.body !== undefined ? { body: params.body } : {}),
        },
        signal,
      );
    case "update_issue":
      return backend.updateIssue(
        need(params.id, params.op, "id"),
        {
          ...(params.title !== undefined ? { title: params.title } : {}),
          ...(params.body !== undefined ? { body: params.body } : {}),
        },
        signal,
      );
    case "transition":
      return backend.transition(
        need(params.id, params.op, "id"),
        need(params.state, params.op, "state"),
        signal,
      );
    case "comment":
      return backend.comment(
        need(params.id, params.op, "id"),
        need(params.body, params.op, "body"),
        signal,
      );
  }
}

/** Header target: `<op>` alone, or `<op> <detail>` when a concrete target exists. */
function target(args: unknown): string {
  const op = strArg(args, "op") ?? "";
  const detail = strArg(args, "query") ?? strArg(args, "id") ?? strArg(args, "title") ?? "";
  if (op === "") return detail;
  return detail === "" ? op : `${op} ${detail}`;
}

/** The default runner: real argv spawn through `pi.exec`; an unspawnable binary is a 127. */
export function trackerExec(pi: ExtensionAPI): TrackerExec {
  return async (command, args, signal) => {
    const options: { signal?: AbortSignal; timeout?: number } = { timeout: EXEC_TIMEOUT_MS };
    if (signal !== undefined) options.signal = signal;
    try {
      const result = await pi.exec(command, [...args], options);
      return { stdout: result.stdout, stderr: result.stderr, code: result.code };
    } catch (error) {
      return {
        stdout: "",
        stderr: error instanceof Error ? error.message : String(error),
        code: 127,
      };
    }
  };
}

/** Injectable seam so tests run fully offline (scripted exec, no binaries). */
export interface TrackerDeps {
  exec?: TrackerExec;
}

export function setup(pi: ExtensionAPI, deps?: TrackerDeps): void {
  const exec = deps?.exec ?? trackerExec(pi);
  // The readOnly flag captured at registration decides the schema; a widening
  // mid-session waits for the next session, a narrowing applies per call.
  const registeredReadOnly = resolveTrackerConfig().readOnly;
  pi.registerTool({
    name: "tracker",
    label: "Tracker",
    description: registeredReadOnly ? READ_ONLY_DESCRIPTION : FULL_DESCRIPTION,
    parameters: registeredReadOnly ? readOnlyParameters : parameters,
    ...toolCardRenderers("tracker", genericToolCard({ target })),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const config = resolveTrackerConfig((message) => {
        ctx.ui.notify(message, "warning");
      });
      try {
        const backendDeps: BackendDeps = { exec };
        if (config.repo !== "") backendDeps.repo = config.repo;
        const backend = resolveBackend(config.backend, backendDeps);
        const readOnly = registeredReadOnly || config.readOnly;
        const text = boundText(await dispatch(backend, params, readOnly, signal));
        return { content: [{ type: "text", text }], details: { op: params.op } };
      } catch (error) {
        const message = boundText(error instanceof Error ? error.message : String(error));
        return {
          content: [{ type: "text", text: message }],
          details: { op: params.op },
          isError: true,
        };
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  setup(pi);
}
