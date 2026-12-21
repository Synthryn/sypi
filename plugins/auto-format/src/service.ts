import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { PluginHookTool, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import type { PluginHostJson, PluginHostScope } from "@synthryn/sypi/sdk/host";
import { HOOK_BUDGET_MS, type FileEvent } from "./config.ts";
import { digest, formatFiles, inside, type Report } from "./format.ts";
import { changedFiles } from "./git.ts";
import type { Host } from "./host.ts";
import type { Panel } from "./panel.ts";
import { card, note, summaryLine } from "./report.ts";
import { lexicallyInside, Sessions } from "./session.ts";

/** A refusal before any formatter ran. */
export class Refusal extends Error {}

export type Outcome =
  | { readonly status: "unchanged" }
  | { readonly status: "replaced"; readonly value: { readonly instructions: readonly string[] } };
const UNCHANGED: Outcome = { status: "unchanged" };

/** A tool call's arguments checked against what its schema allows. */
export function checkedInput(input: PluginHostJson): readonly string[] {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  const { paths, ...rest } = input as Record<string, PluginHostJson>;
  if (Object.keys(rest).length > 0) throw new Refusal("Invalid input");
  if (paths === undefined) return [];
  if (
    !Array.isArray(paths) ||
    paths.length > 50 ||
    paths.some(
      (path) => typeof path !== "string" || path === "" || path.length > 512 || path.includes("\0"),
    )
  )
    throw new Refusal("paths must be a list of up to 50 workspace-relative file paths");
  return paths as string[];
}

/** The change an edit or write call is about to make, when it is one this setting watches. */
const fileChange = (tool: PluginHookTool): { path: string; event: FileEvent } | undefined =>
  tool.kind === "edit" || tool.kind === "write" ? { path: tool.path, event: tool.kind } : undefined;

export class AutoFormat {
  /** The workspace by its real path, so a path the model spells either way compares equal. */
  private readonly workspace: string;

  constructor(
    private readonly host: Host,
    private readonly panel: Panel,
    workspace: string,
    readonly sessions = new Sessions(),
  ) {
    this.workspace = realpathSync(workspace);
  }

  /**
   * The request hooks. They never fail a request: anything unexpected leaves it unchanged. A file
   * change is only noted before it happens; the format runs on the next request, once the change is
   * on disk, and tells that request what the formatter did.
   */
  async hook(occurrenceId: string, input: PluginTransformInput): Promise<Outcome> {
    try {
      if (input.phase === "tool.before_effect") return await this.watch(occurrenceId, input);
      if (input.phase === "model.before_request") return await this.settle(occurrenceId, input);
    } catch {
      // A broken setting or a failed read is reported by /format; the request must not suffer.
    }
    return UNCHANGED;
  }

  private async watch(
    occurrenceId: string,
    input: Extract<PluginTransformInput, { phase: "tool.before_effect" }>,
  ): Promise<Outcome> {
    const change = fileChange(input.tool);
    if (!change) return UNCHANGED;
    const config = await this.host.settings(occurrenceId, input.scope);
    const relative = lexicallyInside(this.workspace, change.path);
    if (relative === undefined) return UNCHANGED;
    const file = resolve(this.workspace, relative);
    this.sessions.watch(
      input.scope,
      file,
      digest(file),
      config.enabled && config.events.includes(change.event),
    );
    return UNCHANGED;
  }

  /** The note computed for each request id: one request asks its hooks more than once (planning, then sending). */
  private readonly notes = new Map<string, string>();

  private async settle(
    occurrenceId: string,
    input: Extract<PluginTransformInput, { phase: "model.before_request" }>,
  ): Promise<Outcome> {
    const key = JSON.stringify([input.scope.sessionId, input.scope.runId, input.requestId]);
    let text = this.notes.get(key);
    if (text === undefined) {
      text = await this.formatPending(occurrenceId, input.scope);
      this.notes.set(key, text);
      if (this.notes.size > 32) this.notes.delete(this.notes.keys().next().value as string);
    }
    return text === "" || input.instructions.length >= 128
      ? UNCHANGED
      : { status: "replaced", value: { instructions: [...input.instructions, text] } };
  }

  /** Formats what this run changed since its last request; returns the note for the model ("" for none). */
  private async formatPending(occurrenceId: string, scope: PluginHostScope): Promise<string> {
    const waiting = this.sessions.take(scope);
    if (waiting.size === 0) return "";
    const config = await this.host.settings(occurrenceId, scope);
    if (!config.enabled) return "";
    // A change that was refused or failed left the file as it was: nothing to format.
    const files = [...waiting]
      .filter(([file, before]) => {
        const now = digest(file);
        return now !== null && now !== before;
      })
      .flatMap(([file]) => inside(this.workspace, file) ?? []);
    if (files.length === 0) return "";
    const report = await formatFiles(this.workspace, files, config, HOOK_BUDGET_MS);
    this.sessions.record(scope.sessionId, { report, trigger: "automatic" });
    return note(report, config.report, config.reportChars);
  }

  /** What to format when no paths are given: the agent's changes in this session, else git's. */
  private async targets(sessionId: string, given: readonly string[]): Promise<string[]> {
    if (given.length > 0)
      return given.map((path) => {
        const real = inside(this.workspace, path);
        if (real === undefined) throw new Refusal(`${path} is not a file inside the workspace`);
        if (!statSync(real).isFile()) throw new Refusal(`${path} is not a file`);
        return real;
      });
    const touched = this.sessions
      .touchedIn(sessionId)
      .flatMap((file) => inside(this.workspace, file) ?? [])
      .filter((file) => statSync(file, { throwIfNoEntry: false })?.isFile() === true);
    if (touched.length > 0) return touched;
    return (await changedFiles(this.workspace))
      .flatMap((file) => inside(this.workspace, file) ?? [])
      .filter((file) => statSync(file, { throwIfNoEntry: false })?.isFile() === true);
  }

  private async run(
    occurrenceId: string,
    scope: PluginHostScope,
    given: readonly string[],
    trigger: "command" | "tool",
    signal?: AbortSignal,
  ): Promise<{ report: Report; chars: number }> {
    const config = await this.host.settings(occurrenceId, scope);
    const files = await this.targets(scope.sessionId, given);
    const report = await formatFiles(this.workspace, files, config, 50_000, signal);
    this.sessions.record(scope.sessionId, { report, trigger });
    return { report, chars: config.reportChars };
  }

  /** `format.run`: the result as the typed card the client draws with its diff. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const paths = checkedInput(input);
    const { report } = await this.run(occurrenceId, scope, paths, "tool", signal);
    return card(report) as PluginHostJson;
  }

  /** `/format [paths]`: formats and shows the panel. */
  async command(occurrenceId: string, scope: PluginHostScope, text: string, signal?: AbortSignal) {
    const given = text.split(/\s+/u).filter(Boolean);
    const { report } = await this.run(occurrenceId, scope, given, "command", signal);
    await this.panel.show(occurrenceId, scope, this.sessions.history(scope.sessionId));
    return { status: summaryLine(report) };
  }
}
