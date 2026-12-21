import { renameSync } from "node:fs";
import { relative } from "node:path";
import {
  confirmDialog,
  expectDialogValue,
  plural,
  type PluginHostInstance,
  type PluginHostJson,
} from "@synthryn/sypi/sdk/host";
import type { Backend, Input } from "./backend.ts";
import { editsOf, type Edit } from "./edits.ts";
import { hostEffect, hostWriter, launchConsent } from "./host-effect.ts";
import { limitsOf } from "./limits.ts";
import type { Request } from "./panel.ts";
import { applyProposal, digest, type Proposal } from "./rewrite.ts";
import { Workspace } from "./shape.ts";

export const APPLY_ACTION = "code.apply-action";
export const RENAME_APPLY = "code.rename-apply";
export const RENAME_FILE = "code.rename-file";
export const APPLY_HANDLERS = [APPLY_ACTION, RENAME_APPLY, RENAME_FILE];

/** The edits as a one-shot proposal: each file pinned to the text the edits were computed from. */
function stage(edits: readonly Edit[], ws: Workspace): Proposal {
  const paths = [...new Set(edits.map((edit) => edit.path))].toSorted();
  return {
    id: "language-server",
    language: "",
    pattern: "",
    replacement: "",
    files: paths.map((path) => ({
      path,
      digest: digest(ws.source(path).text),
      edits: edits.filter((edit) => edit.path === path),
      diff: "",
      cut: false,
    })),
    skipped: [],
    applied: new Set(),
  };
}

/**
 * Edit tools backed by a language server: rename, a chosen code action, a file move. Every file
 * change goes through the host's approved write, one diff per file; nothing is written otherwise.
 */
export class Applier {
  constructor(
    private readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly backend: Backend,
  ) {}

  async invoke(
    occurrenceId: string,
    handlerId: string,
    input: Input,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    const end = Date.now() + remainingMs;
    const left = () => Math.max(1, end - Date.now());
    const instanceId = this.instance.instanceId;
    const saved = await this.request("host.configuration.read", { instanceId, occurrenceId });
    const limits = limitsOf(saved.configuration);
    const signal = AbortSignal.timeout(remainingMs);
    const ask = launchConsent(this.request, instanceId, occurrenceId, left());
    const ws = new Workspace(this.backend.workspace);
    const write = hostWriter(this.request, instanceId, occurrenceId, left());
    const run = (method: string, given: Input) =>
      this.backend.invoke(method, given, signal, limits, ask);

    if (handlerId === RENAME_APPLY) {
      if (!input.name) throw new Error("Name required");
      const edits = editsOf(await run("rename", input), ws);
      const done = await applyProposal(this.backend.workspace, stage(edits, ws), undefined, write);
      return {
        summary: `Renamed to ${input.name}: ${plural(done.applied.length, "file")} written`,
        ...done,
      };
    }
    if (handlerId === APPLY_ACTION) {
      if (!input.choose) throw new Error("Choose required: the title or number from code.actions");
      const chosen = (await run("code-actions", input)) as { title: string; edit: unknown };
      const edits = editsOf(chosen.edit, ws);
      const done = await applyProposal(this.backend.workspace, stage(edits, ws), undefined, write);
      return {
        summary: `${chosen.title}: ${plural(done.applied.length, "file")} written`,
        ...done,
      };
    }
    if (handlerId !== RENAME_FILE) throw new Error(`Unknown apply handler ${handlerId}`);
    const { from, to } = this.backend.moveTarget(input);
    const shown = {
      from: relative(this.backend.workspace, from),
      to: relative(this.backend.workspace, to),
    };
    const raw = await run("rename-file", input);
    const edits = raw === null || raw === undefined ? [] : editsOf(raw, ws);
    // The move is not a host effect: the person agrees to it here, and it happens only once every
    // import edit the server asked for is written.
    const asked = await hostEffect(
      this.request,
      instanceId,
      occurrenceId,
      confirmDialog(`Move ${shown.from} to ${shown.to}?`, {
        message: `Moves the file, after ${plural(edits.length, "import edit")} (each shown for approval).`,
        confirmLabel: "Move",
        declineLabel: "Don't move",
      }),
      left(),
    );
    if (asked.status !== "completed" || expectDialogValue(asked.value).confirmed !== true)
      return {
        summary: `Not moved: ${shown.from} stays`,
        applied: [],
        refused: [{ path: shown.from, reason: "move declined" }],
      };
    const done = await applyProposal(this.backend.workspace, stage(edits, ws), undefined, write);
    if (done.refused.length > 0)
      return {
        summary: `Not moved: ${plural(done.refused.length, "import edit")} not written`,
        ...done,
      };
    renameSync(from, to);
    return {
      summary: `Moved ${shown.from} to ${shown.to}; ${plural(done.applied.length, "file")} updated`,
      ...done,
      moved: shown,
    };
  }
}
