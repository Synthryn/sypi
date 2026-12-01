import { randomUUID } from "node:crypto";
import type { ContributionDelivery } from "sypi/sdk/contributions";
import {
  type PluginHostEffectSpec,
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  plural,
} from "sypi/sdk/host";
import { BUDGET, size } from "./shape.ts";
import { IDLE, interactionsOf, pages, panelChildren, pending } from "./rewrite-panel.ts";
import { VIEW, root } from "./declarations.ts";
import {
  applyProposal,
  propose,
  type Limits,
  type Proposal,
  type RewriteInput,
  type Write,
} from "./rewrite.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

export const REWRITE = "code.ast-rewrite";
export const REWRITE_APPLY = "code.ast-rewrite-apply";
const DEFAULTS: Limits = { maxFiles: 50, maxMatches: 500 };
const RANGES = { maxFiles: [1, 100], maxMatches: [1, 2000] } as const;
const KEPT_PROPOSALS = 8;
const MODEL_DIFF_CHARS = 6000;

/** The package settings that bound a proposal; an absent one keeps its default. */
export function limitsOf(value: unknown): Limits {
  const given = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const limits = { ...DEFAULTS };
  for (const key of Object.keys(RANGES) as (keyof Limits)[]) {
    const item = given[key];
    if (item === undefined) continue;
    const [min, max] = RANGES[key];
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item < min || item > max)
      throw new Error(`${key} must be a whole number from ${min} to ${max}`);
    limits[key] = item;
  }
  return limits;
}

interface Session {
  proposal: Proposal | undefined;
  selected: Set<string>;
  page: number;
  notice: string;
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Structural rewrites: a staged proposal the model or the person applies, one approved write at a time. */
export class Rewriter {
  private readonly sessions = new Map<string, Session>();
  private readonly proposals = new Map<string, Proposal>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    private readonly workspace: string,
  ) {}

  private async effect(occurrenceId: string, effect: PluginHostEffectSpec, remainingMs: number) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs,
      effect,
    });
    return this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
  }

  /** The host shows the change as a diff and writes it only once the person approves. */
  private writer(occurrenceId: string, remainingMs: number) {
    const end = Date.now() + remainingMs;
    return async ({ oldText, ...rest }: Write) => {
      const result = await this.effect(
        occurrenceId,
        { kind: "workspace.write", ...rest, ...(oldText === undefined ? {} : { oldText }) },
        Math.max(1, end - Date.now()),
      );
      if (result.status !== "completed")
        throw new Error(
          `not written (${result.status}${result.reason ? `: ${result.reason}` : ""})`,
        );
    };
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { proposal: undefined, selected: new Set(), page: 0, notice: "" };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** One publication at a time: each needs the revision the last one made. */
  private publish(occurrenceId: string, scope: PluginHostScope, session: Session) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, session));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(occurrenceId: string, scope: PluginHostScope, session: Session) {
    const children = panelChildren(session);
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: interactionsOf(children),
        fallback: {
          kind: "text",
          text: (
            (children.find((node) => node.kind === "text") as { text: string } | undefined)?.text ??
            IDLE
          ).slice(0, 1024),
        },
        root: { ...root, children },
      },
    };
    const result = await this.effect(
      occurrenceId,
      {
        kind: "presentation.publish",
        registrationId: this.view.registrationId,
        expectedRevision: this.revisions.get(key) ?? this.view.revision,
        delivery,
      },
      5000,
    );
    if (result.status !== "completed") throw new Error(`presentation.publish: ${result.status}`);
    const revision = (result.value as { revision?: unknown } | null)?.revision;
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }

  private remember(proposal: Proposal) {
    this.proposals.set(proposal.id, proposal);
    for (const old of this.proposals.keys()) {
      if (this.proposals.size <= KEPT_PROPOSALS) break;
      this.proposals.delete(old);
    }
  }

  /** Runs one of the two tools; the host has already admitted this occurrence. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const session = this.session(scope);
    if (handlerId === REWRITE) {
      // Read afresh each time so a changed setting applies to the next proposal.
      const { configuration } = await this.request("host.configuration.read", {
        instanceId: this.instance.instanceId,
        occurrenceId,
      });
      const proposal = await propose(
        this.workspace,
        input as RewriteInput,
        limitsOf(configuration),
        new AbortController().signal,
      );
      this.remember(proposal);
      Object.assign(session, {
        proposal,
        selected: new Set(proposal.files.map((file) => file.path)),
        page: 0,
        notice: "",
      });
      // The panel is the person's way to apply; a proposal still stands without it.
      await this.publish(occurrenceId, scope, session).catch((error: unknown) => {
        process.stderr.write(`${message(error)}\n`);
      });
      return proposalOutput(proposal);
    }
    const { proposalId, paths } = input as { proposalId?: string; paths?: string[] };
    const proposal = proposalId === undefined ? undefined : this.proposals.get(proposalId);
    if (!proposal) throw new Error("Unknown proposal; propose the rewrite again.");
    const done = await applyProposal(
      this.workspace,
      proposal,
      paths,
      this.writer(occurrenceId, remainingMs),
    );
    if (session.proposal === proposal) {
      session.notice = noticeOf(done);
      await this.publish(occurrenceId, scope, session).catch(() => undefined);
    }
    return {
      summary: noticeOf(done),
      applied: done.applied,
      refused: done.refused.map((item) => ({ path: item.path, reason: item.reason.slice(0, 500) })),
    };
  }

  /** A press in the panel. Every file change goes through the host's write approval. */
  async action(
    params: PluginHostMethodMap["plugin.view.action"]["params"],
  ): Promise<PluginHostJson> {
    const { occurrenceId, scope, nodeId, value, remainingMs } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (value.kind !== "press") throw new Error("Unsupported action");
    const session = this.session(scope);
    const { proposal } = session;
    session.notice = "";
    const [kind = "", id = ""] = nodeId.split(":");
    if (!proposal) session.notice = "There is no proposal.";
    else if (nodeId === "discard") {
      this.proposals.delete(proposal.id);
      session.proposal = undefined;
    } else if (nodeId === "prev" || nodeId === "next") {
      const total = pages(proposal);
      session.page = (session.page + (nodeId === "next" ? 1 : total - 1)) % total;
    } else if (kind === "toggle") {
      const path = proposal.files[Number(id)]?.path;
      if (path === undefined) session.notice = "That file is no longer listed.";
      else if (!session.selected.delete(path)) session.selected.add(path);
    } else if (nodeId === "apply") {
      const chosen = pending(proposal)
        .filter((file) => session.selected.has(file.path))
        .map((file) => file.path);
      if (chosen.length === 0) session.notice = "Select at least one file.";
      else {
        const done = await applyProposal(
          this.workspace,
          proposal,
          chosen,
          this.writer(occurrenceId, remainingMs),
        );
        session.notice = noticeOf(done);
        for (const path of done.applied) session.selected.delete(path);
        session.page = Math.min(session.page, pages(proposal) - 1);
      }
    } else session.notice = "That action is no longer available.";
    await this.publish(occurrenceId, scope, session);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}

function noticeOf({
  applied,
  refused,
}: {
  applied: string[];
  refused: { path: string; reason: string }[];
}) {
  const parts = [applied.length > 0 ? `Wrote ${plural(applied.length, "file")}.` : ""];
  for (const item of refused.slice(0, 3)) parts.push(`${item.path}: ${item.reason}.`);
  if (refused.length > 3) parts.push(`${refused.length - 3} more were not written.`);
  return parts.filter(Boolean).join(" ") || "Nothing to write.";
}

/** The model's view of a proposal: counts and a size-capped diff; the edits stay in the plugin. */
function proposalOutput(proposal: Proposal): PluginHostJson {
  const count = proposal.files.reduce((sum, file) => sum + file.edits.length, 0);
  const base = {
    proposalId: proposal.id,
    language: proposal.language,
    summary:
      proposal.message ??
      (count === 0
        ? "No matches: nothing to rewrite."
        : `${plural(count, "match", "matches")} in ${plural(proposal.files.length, "file")}. Nothing is written until the proposal is applied.`),
    count,
    files: proposal.files.map((file) => ({
      path: file.path.slice(0, 1024),
      matches: file.edits.length,
    })),
    skipped: proposal.skipped.map((item) => ({
      path: item.path.slice(0, 1024),
      reason: item.reason,
    })),
  };
  const room = Math.min(MODEL_DIFF_CHARS, Math.floor((BUDGET - size(base)) / 2));
  const parts: string[] = [];
  let length = 0;
  let cut = false;
  for (const file of proposal.files) {
    const head = `--- ${file.path}\n`;
    if (length + head.length + file.diff.length > room) {
      cut = true;
      break;
    }
    parts.push(head + file.diff);
    length += head.length + file.diff.length + 1;
    cut ||= file.cut;
  }
  return { ...base, truncated: cut, diff: parts.join("\n") };
}
