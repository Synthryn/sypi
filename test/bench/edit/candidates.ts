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
import { type CapClock, type CaseCaps, guardCase, realClock } from "./caps.ts";
import type { EditCase } from "./corpus.ts";
import { errorText, isRecord, precedingText, serializeArgs } from "./failures.ts";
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
        // No model, so no stream preceded the call; the recorded solution is
        // what a failure here needs explaining, and that is the arguments.
        ...(result.ok
          ? {}
          : {
              failure: {
                args: serializeArgs({ edits: editCase.solution }),
                error: result.message,
                context: "",
              },
            }),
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
  /** What one case may spend before it is stopped and reported as exhausted. */
  caps: CaseCaps;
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
 * The session a model candidate drives, reduced to what the bench asks of it.
 * `abort` is what a cap reaches for: it ends the turn in progress so a looping
 * model stops without the whole matrix being killed from outside.
 */
export interface BenchSession {
  prompt: (text: string) => Promise<void>;
  waitForIdle: () => Promise<void>;
  abort: () => Promise<void>;
}

export interface OpenSession {
  session: BenchSession;
  dispose: () => Promise<void>;
}

/**
 * How a candidate gets a session. The default opens a real one; a test passes a
 * fake, which is what lets the caps be asserted with no model and no credits.
 * `record` is called for each tool call the session makes.
 */
export type SessionOpener = (
  options: ModelCandidateOptions,
  workdir: string,
  record: (call: CandidateCall) => void,
) => Promise<OpenSession>;

async function drive(session: BenchSession, prompt: string): Promise<void> {
  await session.prompt(prompt);
  await session.waitForIdle();
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A live model driving the tools. Kept in one place and deliberately small: it
 * spends real credits, so it is never the default, and its numbers are the only
 * ones that say anything about kind selection.
 *
 * Every case runs under both caps. The call cap stops the session and waits for
 * it to unwind; the wall-time cap resolves the case regardless, so a session
 * that will not unwind costs its own budget and nothing beyond it.
 */
export function modelCandidate(
  options: ModelCandidateOptions,
  open: SessionOpener = openSession,
  clock: CapClock = realClock,
): EditCandidate {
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
      const calls: CandidateCall[] = [];
      const notes: string[] = [];
      // The guard exists only once the session does, because stopping is a
      // method on it; no tool call can land before `prompt`, which is later still.
      let guard: ReturnType<typeof guardCase> | undefined;
      const opened = await open(options, workdir, (call) => {
        calls.push(call);
        guard?.recordCall();
      });
      guard = guardCase(
        options.caps,
        () => {
          void opened.session.abort();
        },
        clock,
      );

      try {
        await Promise.race([
          drive(opened.session, editCase.prompt).catch((error: unknown) => {
            notes.push(`session ended: ${messageOf(error)}`);
          }),
          guard.deadline,
        ]);
      } finally {
        guard.release();
        await opened.dispose();
      }

      const exhausted = guard.reason();
      return {
        calls,
        notes,
        durationMs: Math.round(performance.now() - started),
        ...(exhausted === undefined ? {} : { exhausted }),
      };
    },
  };
}

interface PendingCall {
  kinds: EditKind[];
  args: string;
  context: string;
}

/**
 * Session events in, recorded calls out.
 *
 * Split out of `openSession` so the capture can be driven by hand-built events
 * with no model and no runtime import. The shapes it reads are the agent loop's
 * own: `tool_execution_start` carries the arguments as the model sent them -
 * emitted before validation, so a call that never reached a tool is still
 * visible as it was formed - and `tool_execution_end` carries the rejection as
 * its result. The assistant message the call came from has always ended by then,
 * which is what makes the preceding text readable off it.
 *
 * `unknown` rather than the session's event union: this is a supertype, so it
 * still satisfies `subscribe`, and it keeps the seam driveable without pulling
 * the runtime's types into the gate.
 */
export function sessionRecorder(record: (call: CandidateCall) => void): (event: unknown) => void {
  const pending = new Map<string, PendingCall>();
  let assistant: unknown;

  return (event: unknown): void => {
    if (!isRecord(event)) return;
    const type = event["type"];
    if (type === "message_end") {
      const message = event["message"];
      if (isRecord(message) && message["role"] === "assistant") assistant = message;
      return;
    }

    const id = event["toolCallId"];
    if (typeof id !== "string") return;
    if (type === "tool_execution_start") {
      const args = event["args"];
      pending.set(id, {
        kinds: kindsFromArgs(args),
        args: serializeArgs(args),
        context: precedingText(assistant, id),
      });
      return;
    }
    if (type !== "tool_execution_end") return;

    const started = pending.get(id);
    pending.delete(id);
    const failed = event["isError"] === true;
    const tool = event["toolName"];
    record({
      tool: typeof tool === "string" ? tool : "unknown",
      kinds: started?.kinds ?? [],
      ok: !failed,
      ...(failed
        ? {
            failure: {
              args: started?.args ?? "",
              error: errorText(event["result"]),
              context: started?.context ?? "",
            },
          }
        : {}),
    });
  };
}

/**
 * The host session, imported lazily so the deterministic candidate - and the
 * gate test that drives it - never load the model runtime at all.
 */
const openSession: SessionOpener = async (options, workdir, record) => {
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
  // and a custom one alike, so the two shapes are counted the same way. Each one
  // also counts against the call cap, which is why they go through `record`.
  const unsubscribe = result.session.subscribe(sessionRecorder(record));

  return {
    session: result.session,
    dispose: async () => {
      unsubscribe();
      await result.session.dispose();
    },
  };
};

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
