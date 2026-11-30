import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { COMMAND, VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { CHOICES, type Choice } from "./markers.ts";
import { EDIT_BYTES, IDLE, interactionsOf, panelChildren, prefill } from "./panel.ts";
import { Conflicts, type Listing, type Shown } from "./service.ts";
import { toolOutput, type Args } from "./tools.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  notice: string;
  listing: Listing | undefined;
  /** The open file, and the 0-based conflict being looked at. */
  file: string | undefined;
  at: number;
  open: Shown | undefined;
  /** What the person typed in the edit box; kept until they move on. */
  draft: string | undefined;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const WORDS: Record<string, string> = {
  ours: "ours",
  theirs: "theirs",
  both: "both, ours first",
  "both-theirs-first": "both, theirs first",
};

export class Consumer {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly service: Conflicts;
  constructor(
    private readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
    workspace: string,
  ) {
    this.service = new Conflicts(workspace, (occurrenceId, effect, remainingMs) =>
      this.write(occurrenceId, effect, remainingMs),
    );
  }

  /** Admits and runs one effect. */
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
  private async write(
    occurrenceId: string,
    effect: Extract<PluginHostEffectSpec, { kind: "workspace.write" }>,
    remainingMs: number,
  ) {
    const result = await this.effect(occurrenceId, effect, remainingMs);
    if (result.status !== "completed")
      throw new Error(
        `Not written (${result.status}${result.reason ? `: ${result.reason}` : ""}).`,
      );
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        notice: "",
        listing: undefined,
        file: undefined,
        at: 0,
        open: undefined,
        draft: undefined,
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  /** The panel for this session, one publication at a time (each needs the revision the last one made). */
  private publish(occurrenceId: string, scope: PluginHostScope, session: Session) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, session));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(occurrenceId: string, scope: PluginHostScope, session: Session) {
    const children = panelChildren(session);
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery = viewDelivery(this.instance, scope, VIEW, {
      requiredInteractions: interactionsOf(children),
      // What a client that cannot draw the panel shows: its first line, the notice or the status.
      fallback: {
        kind: "text",
        text: (
          (children.find((node) => node.kind === "text") as { text: string } | undefined)?.text ??
          IDLE
        ).slice(0, 1024),
      },
      root: { ...root, children } as never,
    });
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

  /** Reads the repository again: the list, and the open conflict when a file is open. */
  private async refresh(session: Session) {
    session.listing = await this.service.list();
    session.open = undefined;
    if (session.file === undefined) return;
    const info = session.listing.files.find((item) => item.path === session.file);
    if (!info?.text) {
      session.notice ||= `${session.file} is no longer in conflict.`;
      [session.file, session.draft] = [undefined, undefined];
      return;
    }
    session.at = Math.max(0, Math.min(session.at, info.hunks - 1));
    session.open = await this.service.show(info.path, 0, session.at + 1);
  }

  /** Runs a tool or the /conflicts command; the host has already admitted this occurrence. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId !== COMMAND)
      return toolOutput(this.service, occurrenceId, handlerId, input as Args, remainingMs);
    const session = this.session(scope);
    [session.file, session.at, session.draft, session.notice] = [undefined, 0, undefined, ""];
    try {
      await this.refresh(session);
    } catch (error) {
      session.notice = message(error);
    }
    await this.publish(occurrenceId, scope, session);
    return { status: (session.notice || "shown").slice(0, 256) };
  }

  /** A press or the edit box in the panel. Every file change goes through the host's write approval. */
  async action(
    params: PluginHostMethodMap["plugin.view.action"]["params"],
  ): Promise<PluginHostJson> {
    const { occurrenceId, scope, nodeId, value, remainingMs } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const session = this.session(scope);
    if (value.kind === "input") {
      if (nodeId !== "edit" || Buffer.byteLength(value.text) > EDIT_BYTES)
        throw new Error("Unsupported field");
      session.draft = value.text;
      return { status: "ok" };
    }
    if (value.kind !== "press") throw new Error("Unsupported action");
    session.notice = "";
    try {
      await this.pressed(occurrenceId, session, nodeId, remainingMs);
      await this.refresh(session);
    } catch (error) {
      session.notice = message(error);
      await this.refresh(session).catch(() => undefined);
    }
    await this.publish(occurrenceId, scope, session);
    return { status: (session.notice || "ok").slice(0, 256) };
  }

  private async pressed(
    occurrenceId: string,
    session: Session,
    nodeId: string,
    remainingMs: number,
  ) {
    const [kind = "", ...rest] = nodeId.split(":");
    const path = rest.join(":");
    if (nodeId === "refresh") return;
    if (nodeId === "back") [session.file, session.draft] = [undefined, undefined];
    else if (kind === "open") [session.file, session.at, session.draft] = [path, 0, undefined];
    else if (kind === "stage" || nodeId === "stage") {
      const target = path || session.file;
      if (!target) throw new Error("Open a file first.");
      await this.service.stage(target);
      session.notice = `Marked resolved: ${target}`;
      if (target === session.file) [session.file, session.draft] = [undefined, undefined];
    } else if (nodeId === "prev" || nodeId === "next") {
      const total = session.open?.total ?? 1;
      session.at = (session.at + (nodeId === "next" ? 1 : total - 1)) % total;
      session.draft = undefined;
    } else if (kind === "take" || nodeId === "edit-apply") {
      await this.resolveOpen(
        occurrenceId,
        session,
        nodeId === "edit-apply" ? "text" : path,
        remainingMs,
      );
    } else throw new Error("That action is no longer available.");
  }

  /** The conflict on screen, resolved: one write the person approves, refused if the file moved since it was drawn. */
  private async resolveOpen(
    occurrenceId: string,
    session: Session,
    choice: string,
    remainingMs: number,
  ) {
    const { open, file } = session;
    const shown = open?.hunks[0];
    if (!open || !shown || !file || !CHOICES.includes(choice as Choice))
      throw new Error("Open a conflict first.");
    const text = choice === "text" ? (session.draft ?? prefill(shown)) : undefined;
    const done = await this.service.resolve(
      occurrenceId,
      file,
      [{ hunk: shown.hunk, choice: choice as Choice, ...(text === undefined ? {} : { text }) }],
      { allowMarkers: true, digest: open.digest, remainingMs },
    );
    session.draft = undefined;
    session.notice = `${choice === "text" ? "Used your text" : `Took ${WORDS[choice] ?? choice}`} for conflict ${shown.hunk}. ${
      done.remaining === 0
        ? "No conflicts left: mark the file resolved."
        : `${plural(done.remaining, "conflict")} left.`
    }`;
  }
}
