import { oneLine } from "@synthryn/sypi/sdk/host";
import type { PluginMessageCollapse, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type { Checkpoints } from "./checkpoints.ts";
import type { Context } from "./context.ts";
import type { Configuration } from "./config.ts";

/** Setting resolved by the caller for the occurrence that runs the hook (cached per configuration revision). */
export type Settings = (
  occurrenceId: string,
  scope: PluginTransformInput["scope"],
) => Promise<Configuration>;

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "collapsed"; readonly value: readonly PluginMessageCollapse[] }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } }
  | { readonly status: "refused"; readonly reason: "policy"; readonly message: string };
const UNCHANGED: Outcome = { status: "unchanged" };
const LABEL_CHARS = 100;
const PROMPT_CHARS = 4000;
const FAILED = {
  settings: "could not read its settings",
  settle: "could not settle the previous change",
  snapshot: "could not keep this file's bytes",
} as const;

/**
 * The request hooks. They keep a file's bytes just before the agent edits or writes it, and read
 * the result once the change is done (the next request, or the next batch of tool calls). When an
 * edit or write cannot be checkpointed (settings unreadable, the previous change not settled, or
 * the bytes not kept) it is refused, naming the step: an edit with no checkpoint has no undo. A
 * failure in any other hook is reported on stderr and leaves the request unchanged.
 */
export class Hooks {
  private readonly prompts = new Map<string, { label: string; prompt: string }>();
  constructor(
    private readonly checkpoints: Checkpoints,
    private readonly context: Context,
    private readonly settings: Settings,
  ) {}

  /** Told in every request of the first run after the restore, then dropped. */
  private restoredNote(sessionId: string, runId: string): string[] {
    const { store } = this.checkpoints;
    const index = store.load(sessionId);
    const note = index.untold;
    if (!note) return [];
    if (note.runId !== runId) {
      if (note.runId === undefined) note.runId = runId;
      else delete index.untold;
      store.save(sessionId);
      if (!index.untold) return [];
    }
    const names = note.paths;
    return [
      `The user reverted or redid file changes with checkpoints: ${names.slice(0, 20).join(", ")}${names.length > 20 ? ", …" : ""}. What you last read or wrote there may be gone; read a file again before relying on it.`,
    ];
  }

  async handle(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    let step: keyof typeof FAILED = "settings";
    try {
      const { scope } = input;
      const config = await this.settings(occurrenceId, scope);
      step = "settle";
      if (!config.enabled) return UNCHANGED;
      if (input.phase === "message.before_request") {
        const said = input.messages.findLast((message) => message.role === "user")?.text ?? "";
        this.prompts.set(scope.sessionId, {
          label: oneLine(said).slice(0, LABEL_CHARS),
          prompt: said.slice(0, PROMPT_CHARS),
        });
        const value = this.context.collapses(scope.sessionId, input.messages);
        if (value.length > 0) return { status: "collapsed", value };
      } else if (input.phase === "model.before_request") {
        this.checkpoints.settle(scope.sessionId, config);
        const goal = this.context.goal(scope.sessionId);
        if (input.run.kind !== "root") return UNCHANGED;
        const added = [
          ...(goal === undefined
            ? []
            : [
                `A checkpoint is open (${goal}). When the exploration is done, call rewind with a short report: it replaces the work since the checkpoint in your context.`,
              ]),
          ...this.restoredNote(scope.sessionId, scope.runId),
        ];
        if (added.length > 0 && input.instructions.length + added.length <= 128)
          return {
            status: "replaced",
            value: { instructions: [...input.instructions, ...added] },
          };
      } else if (input.phase === "tool.before_effect") {
        this.checkpoints.settle(scope.sessionId, config, input.batchId);
        const { tool } = input;
        step = "snapshot";
        const said = config.rememberPrompts ? this.prompts.get(scope.sessionId) : undefined;
        const turn = {
          id: scope.runId,
          label: said?.label ?? "",
          ...(said?.prompt ? { prompt: said.prompt } : {}),
        };
        if (tool.kind === "command" && config.captureCommands)
          this.checkpoints.beforeCommand(
            scope.sessionId,
            turn,
            input.batchId,
            config.maxTotalBytes,
          );
        if (tool.kind === "edit" || tool.kind === "write")
          this.checkpoints.record(
            scope.sessionId,
            turn,
            tool.path,
            input.batchId,
            config,
            tool.callId,
          );
      }
    } catch (error) {
      const why = String(error).slice(0, 300);
      process.stderr.write(`checkpoints: ${why}\n`);
      if (
        input.phase === "tool.before_effect" &&
        (input.tool.kind === "edit" || input.tool.kind === "write")
      )
        return {
          status: "refused",
          reason: "policy",
          message: `Checkpoints ${FAILED[step]} (${why.slice(0, 120)}), so the change is refused`,
        };
    }
    return UNCHANGED;
  }
}
