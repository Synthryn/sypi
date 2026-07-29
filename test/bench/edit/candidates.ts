/**
 * Candidates: anything that can be asked to make an edit and scored on the tree
 * it leaves behind.
 *
 * Two shapes ship. `recorded` replays each case's recorded solution through the
 * real resolve-and-commit path with no model in the loop: it is deterministic,
 * spends nothing, and answers whether the corpus is solvable and the scorer
 * works. It cannot answer anything about kind selection - its kinds are correct
 * by construction, so its wrong-kind rate is zero for a reason that has nothing
 * to do with a model.
 *
 * `model` puts a real model in front of the tools and is the only candidate that
 * measures what the corpus was built for: how often a cheap model picks the
 * wrong member of a fat union, and how many round-trips a change costs. It makes
 * real API calls, so it runs only when explicitly asked for.
 */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { type ApplyDeps, applyEdits } from "../../../extensions/sypi-edit/apply.ts";
import type { AstRunner } from "../../../extensions/sypi-edit/ast-resolve.ts";
import { AST_PARSER_BINARY } from "../../../extensions/sypi-edit/ast-scope.ts";
import { EDIT_PARAMETERS, type Edit, type EditKind } from "../../../extensions/sypi-edit/schema.ts";
import type { EditCase } from "./corpus.ts";
import type { CandidateCall, CandidateRun } from "./score.ts";

const exec = promisify(execFile);

export type Availability = { ok: true } | { ok: false; reason: string };

export interface EditCandidate {
  readonly name: string;
  /** One line for the report header: what this candidate actually drives. */
  readonly describes: string;
  /** Checked once per case, so a case needing a missing binary skips alone. */
  supports(editCase: EditCase): Promise<Availability>;
  run(editCase: EditCase, workdir: string): Promise<CandidateRun>;
}

async function astParserPresent(): Promise<boolean> {
  try {
    await exec(AST_PARSER_BINARY, ["--version"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * The parser seam wired to the real binary. It runs in the case's working
 * directory, not the repository's: the edit's `path` is relative to the tree
 * being edited, and a parser resolving it anywhere else reports a missing file.
 */
function parserIn(workdir: string): AstRunner {
  return async (binary, args, signal) => {
    try {
      const result = await exec(binary, [...args], {
        cwd: workdir,
        signal,
        maxBuffer: 32 * 1024 * 1024,
      });
      return { stdout: result.stdout, stderr: result.stderr, code: 0 };
    } catch (error) {
      const shape = error as { stdout?: string; stderr?: string; code?: number | string };
      return {
        stdout: shape.stdout ?? "",
        stderr: shape.stderr ?? String(error),
        code: typeof shape.code === "number" ? shape.code : 1,
      };
    }
  };
}

function depsFor(workdir: string): ApplyDeps {
  return {
    cwd: workdir,
    recoveryDir: join(workdir, ".sypi-edit-recovery"),
    run: parserIn(workdir),
  };
}

function kindsOf(edits: readonly Edit[]): EditKind[] {
  return edits.map((edit) => edit.kind);
}

/**
 * Replay the recorded solution as one call. This is the implementation under
 * test with the model removed: every case is expected to pass exactly, and a
 * case that stops passing means the resolvers or the transaction changed
 * behaviour, not that a model got worse.
 */
export function recordedCandidate(): EditCandidate {
  return {
    name: "recorded",
    describes: "the recorded solution replayed through resolve-and-commit, no model",
    async supports(editCase) {
      if (editCase.requires !== "ast-parser") return { ok: true };
      return (await astParserPresent())
        ? { ok: true }
        : { ok: false, reason: `${AST_PARSER_BINARY} is not installed` };
    },
    async run(editCase, workdir) {
      const started = performance.now();
      const result = await applyEdits(editCase.solution, depsFor(workdir));
      const call: CandidateCall = {
        tool: "edit",
        kinds: kindsOf(editCase.solution),
        ok: result.ok,
        ...(result.ok ? {} : { error: result.message }),
      };
      return {
        calls: [call],
        notes: result.ok ? result.receipts : [result.message],
        durationMs: Math.round(performance.now() - started),
      };
    },
  };
}

/**
 * What the model sees. The wording is the shipped schema's own, so a run
 * measures the union as it is described to a model rather than a friendlier
 * paraphrase written for the benchmark. It is built here rather than imported
 * because the domain is deliberately not registered yet; point this at the
 * registered tool once it is.
 */
export const BENCH_TOOL_NAME = "edit";
export const BENCH_TOOL_DESCRIPTION =
  "Edit files. One call is one transaction over any number of files: every anchor resolves " +
  "before anything is written, and any failure writes nothing.";

export interface ModelCandidateOptions {
  name: string;
  /** `provider/model-id`, e.g. the cheap model the plan declares for testing. */
  model: string;
  /** `unified` drives the one edit tool; `builtin` drives the host's own edit and write. */
  shape: "unified" | "builtin";
}

export function kindsFromArgs(args: unknown): EditKind[] {
  if (typeof args !== "object" || args === null) return [];
  const edits = (args as { edits?: unknown }).edits;
  if (!Array.isArray(edits)) return [];
  return edits
    .map((edit) =>
      typeof edit === "object" && edit !== null ? (edit as { kind?: unknown }).kind : undefined,
    )
    .filter((kind): kind is EditKind => typeof kind === "string");
}

/**
 * A live model driving the tools. Kept in one place and deliberately small: it
 * spends real credits, so it is never the default, and its numbers are the only
 * ones that say anything about kind selection.
 */
export function modelCandidate(options: ModelCandidateOptions): EditCandidate {
  return {
    name: options.name,
    describes: `${options.model} driving the ${options.shape} tools`,
    async supports(editCase) {
      if (editCase.requires === "ast-parser" && !(await astParserPresent())) {
        return { ok: false, reason: `${AST_PARSER_BINARY} is not installed` };
      }
      return { ok: true };
    },
    async run(editCase, workdir) {
      const started = performance.now();
      const { session, calls, dispose } = await openSession(options, workdir);
      try {
        await session.prompt(editCase.prompt);
        await session.waitForIdle();
      } finally {
        await dispose();
      }
      return { calls, notes: [], durationMs: Math.round(performance.now() - started) };
    },
  };
}

interface OpenSession {
  session: { prompt: (text: string) => Promise<void>; waitForIdle: () => Promise<void> };
  /** Filled by the session's own tool events, so both tool shapes record alike. */
  calls: CandidateCall[];
  dispose: () => Promise<void>;
}

/**
 * The host session, imported lazily so the deterministic candidate - and the
 * gate test that drives it - never load the model runtime at all.
 */
async function openSession(options: ModelCandidateOptions, workdir: string): Promise<OpenSession> {
  const { createAgentSession, ModelRegistry, ModelRuntime, SessionManager } =
    await import("@synthryn/sypi-coding-agent");
  const separator = options.model.indexOf("/");
  if (separator < 1) {
    throw new Error(`edit bench: model must be provider/model-id, got ${options.model}`);
  }
  const runtime = await ModelRuntime.create();
  const registry = new ModelRegistry(runtime);
  const provider = options.model.slice(0, separator);
  const modelId = options.model.slice(separator + 1);
  const model = registry.find(provider, modelId);
  if (model === undefined) {
    throw new Error(`edit bench: no model ${options.model} - check the provider and its auth`);
  }

  const unified = options.shape === "unified";
  const result = await createAgentSession({
    cwd: workdir,
    model,
    sessionManager: SessionManager.inMemory(workdir),
    tools: unified ? ["read"] : ["read", "edit", "write"],
    customTools: unified ? [benchEditTool(workdir)] : [],
  });

  // The session's own tool events are the record: they fire for a built-in tool
  // and a custom one alike, so the two shapes are counted the same way.
  const calls: CandidateCall[] = [];
  const pending = new Map<string, EditKind[]>();
  const unsubscribe = result.session.subscribe((event) => {
    if (event.type === "tool_execution_start") {
      pending.set(event.toolCallId, kindsFromArgs(event.args));
      return;
    }
    if (event.type !== "tool_execution_end") return;
    calls.push({
      tool: event.toolName,
      kinds: pending.get(event.toolCallId) ?? [],
      ok: !event.isError,
    });
    pending.delete(event.toolCallId);
  });

  return {
    session: result.session,
    calls,
    dispose: async () => {
      unsubscribe();
      await result.session.dispose();
    },
  };
}

function benchEditTool(workdir: string) {
  return {
    name: BENCH_TOOL_NAME,
    label: "Edit",
    description: BENCH_TOOL_DESCRIPTION,
    parameters: EDIT_PARAMETERS,
    async execute(_id: string, params: { edits: Edit[] }) {
      const result = await applyEdits(params.edits, depsFor(workdir));
      const text = result.ok ? result.receipts.join("\n") : result.message;
      return {
        content: [{ type: "text" as const, text }],
        details: undefined,
        isError: !result.ok,
      };
    },
  };
}
