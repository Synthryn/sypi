import type {
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { Plane, PlaneError } from "./api.ts";
import type { Configuration } from "./config.ts";
import { viewDelivery } from "./delivery.ts";
import { IDLE, VIEW, root } from "./declarations.ts";
import type { Host } from "./host.ts";
import { format, type Links } from "./links.ts";
import { record } from "./models.ts";
import { mine, opened, read } from "./overview.ts";
import { interactionsOf, panelChildren } from "./panel.ts";
import type { Status } from "./status.ts";
import type { Session, WriteOutcome } from "./session.ts";
import { clip, readTool, str, type Args } from "./tools.ts";
import { describeWrite, WRITES, type Staged } from "./writes.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const IDENTIFIER = /^[A-Za-z0-9_]{1,16}-[1-9][0-9]{0,8}$/u;
type Json = PluginHostJson;

export class Consumer {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private serial = 0;
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
    private readonly links: Links,
    private readonly status: Status,
  ) {}

  private get instance(): PluginHostInstance {
    return this.host.instance;
  }
  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { notice: "", sections: undefined, opened: undefined, pending: new Map() };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Plane {
    return new Plane(config.baseUrl, config.workspace, (request) =>
      this.host.send(occurrenceId, config, request),
    );
  }

  /** The panel for this session, one publication at a time (each needs the revision the last one made). */
  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    workspace: string,
  ) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, session, workspace));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    workspace: string,
  ) {
    const children = panelChildren({
      workspace,
      notice: session.notice,
      link: this.links.get(scope.sessionId),
      opened: session.opened,
      sections: session.sections,
      waiting: [...session.pending.entries()].map(([id, entry]) => ({
        id,
        action: entry.staged.action,
        target: entry.staged.target,
        preview: entry.staged.preview,
      })),
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery = viewDelivery(this.instance, scope, VIEW, {
      requiredInteractions: interactionsOf(children),
      fallback: { kind: "text", text: clip(session.notice || IDLE, 1024) },
      root: { ...root, label: `Workspace ${workspace}`, children } as never,
    });
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    if (result.status !== "completed")
      throw new PlaneError(`presentation.publish: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
  /** The panel is a convenience: a failure to draw it never fails the tool that asked. */
  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
  ) {
    await this.publish(occurrenceId, scope, session, config.workspace).catch((error: unknown) => {
      process.stderr.write(`plane: panel: ${String(error).slice(0, 300)}\n`);
    });
  }

  /** Links the session to an item (or drops the link) and updates the status line. */
  private async link(
    occurrenceId: string,
    api: Plane,
    config: Configuration,
    scope: PluginHostScope,
    identifier: string | undefined,
  ): Promise<{ status: "linked" | "unlinked"; identifier: string; summary: string }> {
    if (identifier === undefined) {
      this.links.set(scope.sessionId, undefined);
      await this.status.show(occurrenceId, scope, "").catch(report);
      return { status: "unlinked", identifier: "", summary: "Unlinked this session." };
    }
    const found = await read(api, config, identifier.toUpperCase());
    const link = {
      identifier: found.identifier,
      title: found.item.title,
      state: found.item.state.name,
      linkedAt: Date.now(),
    };
    this.links.set(scope.sessionId, link);
    await this.status
      .show(occurrenceId, scope, config.statusSegment ? format(config.segmentFormat, link) : "")
      .catch(report);
    return {
      status: "linked",
      identifier: link.identifier,
      summary: `Linked this session to ${link.identifier} ${clip(link.title, 200)} (${link.state || "no state"}).`,
    };
  }

  /** Runs a tool or the /plane command; the host has already admitted this occurrence. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs = 60000,
  ): Promise<Json> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "plane") return this.command(occurrenceId, scope, input);
    const args = toolArguments(input);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const session = this.session(scope);
    if (WRITES.includes(handlerId))
      return this.stage(occurrenceId, scope, handlerId, args, api, config, remainingMs);
    if (handlerId === "plane.link") {
      try {
        const unlink = args["unlink"] === true;
        const identifier = str(args, "identifier");
        if (!unlink && !identifier)
          throw new PlaneError("Pass identifier to link, or unlink: true.");
        const done = await this.link(
          occurrenceId,
          api,
          config,
          scope,
          unlink ? undefined : identifier,
        );
        session.notice = done.summary;
        await this.show(occurrenceId, scope, session, config);
        return { ...done, note: "" };
      } catch (error) {
        return { status: "failed", identifier: "", summary: "", note: clip(String(error), 500) };
      }
    }
    const result = await readTool(handlerId, args, api, config);
    if (result.detail) {
      session.opened = await opened(api, config, result.detail).catch(() => undefined);
      await this.show(occurrenceId, scope, session, config);
    }
    return result.output as Json;
  }

  /** `/plane` shows my items; `/plane PROJ-12` opens one; `link` and `unlink` bind it to the session. */
  private async command(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<Json> {
    const said = record(record(input)["arguments"])["text"];
    if (said !== undefined && said !== null && (typeof said !== "string" || said.length > 256))
      throw new Error("Use /plane, /plane PROJ-12, /plane link PROJ-12 or /plane unlink");
    const session = this.session(scope);
    const config = await this.host.settings(occurrenceId, scope);
    if (!config) {
      session.notice = "Plane is not connected. Run the palette action “Connect a work tracker”.";
      return { status: session.notice };
    }
    const api = this.api(occurrenceId, config);
    const [first = "", second] = (typeof said === "string" ? said : "").trim().split(/\s+/u);
    try {
      if (first === "unlink")
        session.notice = (await this.link(occurrenceId, api, config, scope, undefined)).summary;
      else if (first === "link" && second && IDENTIFIER.test(second))
        session.notice = (await this.link(occurrenceId, api, config, scope, second)).summary;
      else if (IDENTIFIER.test(first)) {
        const detail = await read(api, config, first.toUpperCase());
        session.opened = await opened(api, config, detail);
        session.notice = "";
      } else if (first === "" || first === "refresh") {
        session.sections = await mine(api, config);
        session.opened = undefined;
        session.notice = "";
      } else
        throw new PlaneError("Use /plane, /plane PROJ-12, /plane link PROJ-12 or /plane unlink");
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, session, config.workspace);
    return { status: clip(session.notice || "shown", 256) };
  }

  /** Nothing leaves this process from a write tool until the user presses Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    api: Plane,
    config: Configuration,
    remainingMs: number,
  ): Promise<Json> {
    const staged = await describeWrite(tool, args, api, config);
    this.coverage(config, staged);
    const session = this.session(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // request that Post triggers. Nothing is sent unless Post is pressed before the deadline.
    const decided = new Promise<WriteOutcome>((resolve) => {
      session.pending.set(id, { staged, config, decide: resolve });
    });
    await this.publish(occurrenceId, scope, session, config.workspace);
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<WriteOutcome>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            status: "expired",
            message: "The user did not answer in time; nothing was sent.",
          }),
        Math.max(0, remainingMs - APPROVAL_MARGIN_MS),
      );
    });
    const outcome = await Promise.race([decided, expired]);
    clearTimeout(timer);
    if (outcome.status === "expired" && session.pending.delete(id)) {
      session.notice = `Expired: ${staged.action}. Nothing was sent.`;
      await this.publish(occurrenceId, scope, session, config.workspace).catch(report);
    }
    return {
      status: outcome.status,
      action: clip(staged.action, 128),
      target: clip(staged.target, 512),
      preview: staged.preview.slice(0, 2000),
      note: outcome.message.slice(0, 500),
    };
  }
  /** A proposal no write destination covers is refused up front, not after the user pressed Post. */
  private coverage(config: Configuration, staged: Staged) {
    if (!config.writes.some((w) => w.method === staged.method && staged.url.startsWith(w.url)))
      throw new PlaneError(
        `No ${staged.method} destination covers ${staged.url}. Run “Connect a work tracker” again, or add one under Destinations and list it under "writes" in the package settings.`,
      );
  }

  /** A press in the panel. Post sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const { occurrenceId, scope, nodeId } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (params.value.kind !== "press") throw new Error("Unsupported Plane action");
    const session = this.session(scope);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const [kind = "", first = "", second = ""] = nodeId.split(":");
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    let settle: (() => void) | undefined;
    try {
      if (approval?.[2])
        settle = await this.decide(occurrenceId, session, approval[1] === "approve", approval[2]);
      else if (nodeId === "refresh") {
        session.sections = await mine(api, config);
        session.notice = "";
      } else if (nodeId === "close") session.opened = undefined;
      else if (nodeId === "unlink")
        session.notice = (await this.link(occurrenceId, api, config, scope, undefined)).summary;
      else if (nodeId === "linked-open" || kind === "open") {
        const identifier =
          nodeId === "linked-open" ? this.links.get(scope.sessionId)?.identifier : first;
        if (!identifier) throw new PlaneError("Nothing is linked.");
        session.opened = await opened(api, config, await read(api, config, identifier));
        session.notice = "";
      } else if (kind === "link")
        session.notice = (await this.link(occurrenceId, api, config, scope, first)).summary;
      else if (kind === "move") {
        const state = session.opened?.moves[Number(second)];
        if (!state || session.opened?.identifier !== first)
          throw new PlaneError("That action is no longer available.");
        const staged = await describeWrite(
          "plane.item.update",
          { identifier: first, state },
          api,
          config,
        );
        this.coverage(config, staged);
        session.pending.set(`w${++this.serial}`, { staged, config, decide: undefined });
      } else throw new PlaneError("That action is no longer available.");
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    try {
      await this.publish(occurrenceId, scope, session, config.workspace);
    } finally {
      // The waiting tool call is released only once the panel shows the result.
      settle?.();
    }
    return { status: clip(session.notice || "ok", 256) };
  }

  /** Sends or drops a pending change; returns what releases the tool call waiting on it. */
  private async decide(
    occurrenceId: string,
    session: Session,
    post: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new PlaneError("Nothing to approve.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!post)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        const api = this.api(occurrenceId, pending.config);
        const done = await api.write(
          pending.staged.method,
          pending.staged.url,
          pending.staged.payload,
        );
        outcome = {
          status: "posted",
          message: `HTTP ${done.status}: ${pending.staged.after(done.body)}`,
        };
        // What the panel shows of an opened item is stale after a change to it.
        if (session.opened) {
          const detail = await read(api, pending.config, session.opened.identifier).catch(
            () => undefined,
          );
          if (detail)
            session.opened = await opened(api, pending.config, detail).catch(() => session.opened);
        }
      } catch (error) {
        outcome = {
          status: "failed",
          message: `Not confirmed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const label = {
      posted: "Done",
      discarded: "Discarded",
      failed: "Not confirmed",
      expired: "Expired",
    }[outcome.status];
    session.notice = `${label}: ${pending.staged.action} (${outcome.message})`;
    return () => pending.decide?.(outcome);
  }
}

const report = (error: unknown) =>
  void process.stderr.write(`plane: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new PlaneError("Invalid input");
  return input as Args;
}
