import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clipLine,
} from "@synthryn/sypi/sdk/host";
import { Linear, LinearError } from "./api.ts";
import { UNCONNECTED, type Configuration } from "./config.ts";
import { VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { coverage, Host } from "./host.ts";
import { format, toneOf, type Links } from "./links.ts";
import { record } from "./models.ts";
import { mine, opened, read } from "./overview.ts";
import { CARD_BYTES, TOO_LONG, cardBytes, IDLE, interactionsOf, panelChildren } from "./panel.ts";
import type { Session, WriteOutcome } from "./session.ts";
import type { Status } from "./status.ts";
import { readTool, str, type Args } from "./tools.ts";
import { describeWrite, WRITES } from "./writes.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const IDENTIFIER = /^[A-Za-z0-9_]{1,16}-[1-9][0-9]{0,8}$/u;
const USAGE = "Use /linear, /linear ENG-12, /linear link ENG-12 or /linear unlink";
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
  private api(occurrenceId: string, config: Configuration): Linear {
    return new Linear((request) => this.host.send(occurrenceId, config, request));
  }

  /** The panel for this session, one publication at a time (each needs the revision the last one made). */
  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
  ) {
    const run = this.queue.then(() => this.publishNow(occurrenceId, scope, session, config));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async publishNow(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
  ) {
    const children = panelChildren({
      notice: session.notice,
      link: this.links.get(scope.sessionId),
      opened: session.opened,
      sections: session.sections,
      waiting: [...session.pending.entries()].map(([id, entry]) => ({
        id,
        action: entry.staged.action,
        target: entry.staged.target,
        preview: entry.staged.preview,
        diff: entry.staged.diff,
      })),
      config,
    });
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const delivery = viewDelivery(this.instance, scope, VIEW, {
      requiredInteractions: interactionsOf(children),
      fallback: { kind: "text", text: clipLine(session.notice || IDLE, 1024) },
      root: { ...root, children },
    });
    const result = await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    });
    if (result.status !== "completed")
      throw new LinearError(`presentation.publish: ${result.status}`);
    const revision = record(result.value)["revision"];
    if (typeof revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, revision);
  }
  /**
   * The panel with the card `id` in it. A card the host did not show is dropped: a later panel would
   * bring it up, and Post would send it, after the call was reported as failed.
   */
  private async publishCard(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
    id: string | undefined,
  ) {
    try {
      await this.publish(occurrenceId, scope, session, config);
    } catch (error) {
      if (id === undefined) throw error;
      // An earlier panel may have shown it already: then it was answered, and may have been sent.
      if (!session.pending.delete(id)) return;
      throw new LinearError(`${TOO_LONG} (${String(error)})`);
    }
  }
  /** The panel is a convenience: a failure to draw it never fails the tool that asked. */
  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration,
  ) {
    await this.publish(occurrenceId, scope, session, config).catch(report);
  }

  private async link(
    occurrenceId: string,
    api: Linear,
    config: Configuration,
    scope: PluginHostScope,
    identifier: string | undefined,
  ): Promise<{ status: "linked" | "unlinked"; identifier: string; summary: string }> {
    if (identifier === undefined) {
      this.links.set(scope.sessionId, undefined);
      await this.status.show(occurrenceId, scope, "").catch(report);
      return { status: "unlinked", identifier: "", summary: "Unlinked this session." };
    }
    const { issue } = await read(api, config, identifier.toUpperCase());
    const link = {
      identifier: issue.identifier,
      title: issue.title,
      state: issue.state.name,
      stateType: issue.state.type,
      url: issue.url,
      linkedAt: Date.now(),
    };
    this.links.set(scope.sessionId, link);
    await this.status
      .show(
        occurrenceId,
        scope,
        config.statusSegment ? format(config.segmentFormat, link) : "",
        toneOf(config, link.stateType),
      )
      .catch(report);
    return {
      status: "linked",
      identifier: link.identifier,
      summary: `Linked this session to ${link.identifier} ${clipLine(link.title, 200)} (${link.state || "no state"}).`,
    };
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs = 60000,
  ): Promise<Json> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "linear") return this.command(occurrenceId, scope, input);
    const args = toolArguments(input);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const session = this.session(scope);
    if (WRITES.includes(handlerId))
      return this.stage(occurrenceId, scope, handlerId, args, api, config, remainingMs);
    if (handlerId === "linear.link") {
      try {
        const unlink = args["unlink"] === true;
        const identifier = str(args, "identifier");
        if (!unlink && !identifier)
          throw new LinearError("Pass identifier to link, or unlink: true.");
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
        return {
          status: "failed",
          identifier: "",
          summary: "",
          note: clipLine(String(error), 500),
        };
      }
    }
    const result = await readTool(handlerId, args, api, config);
    if (result.detail) {
      session.opened = await opened(api, config, result.detail).catch(() => undefined);
      await this.show(occurrenceId, scope, session, config);
    }
    return result.output;
  }

  private async command(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<Json> {
    const said = record(record(input)["arguments"])["text"];
    if (said !== undefined && said !== null && (typeof said !== "string" || said.length > 256))
      throw new Error(USAGE);
    const session = this.session(scope);
    const config = await this.host.settings(occurrenceId, scope);
    if (!config) {
      session.notice = "Linear is not connected. Run the palette action “Connect an HTTP API”.";
      await this.publish(occurrenceId, scope, session, UNCONNECTED);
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
      } else throw new LinearError(USAGE);
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publish(occurrenceId, scope, session, config);
    return { status: clipLine(session.notice || "shown", 256) };
  }

  /** Nothing leaves this process from a write tool until the user presses Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    api: Linear,
    config: Configuration,
    remainingMs: number,
  ): Promise<Json> {
    const staged = await describeWrite(tool, args, api, config);
    this.covered(config);
    const session = this.session(scope);
    if (cardBytes(staged.preview, staged.diff) > CARD_BYTES) throw new LinearError(TOO_LONG);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // request that Post triggers. Nothing is sent unless Post is pressed before the deadline.
    const decided = new Promise<WriteOutcome>((resolve) => {
      session.pending.set(id, { staged, config, decide: resolve });
    });
    await this.publishCard(occurrenceId, scope, session, config, id);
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
      await this.publish(occurrenceId, scope, session, config).catch(report);
    }
    return {
      status: outcome.status,
      action: clipLine(staged.action, 128),
      target: clipLine(staged.target, 512),
      preview: staged.preview.slice(0, 2000),
      note: outcome.message.slice(0, 500),
    };
  }
  /** A proposal no destination covers is refused up front, not after the user pressed Post. */
  private covered(config: Configuration) {
    if (!Host.destination(config, config.endpoint)) throw new LinearError(coverage(config));
  }

  /** A press in the panel. Post sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const { occurrenceId, scope, nodeId } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (params.value.kind !== "press") throw new Error("Unsupported Linear action");
    const session = this.session(scope);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const [kind = "", first = "", second = ""] = nodeId.split(":");
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    let settle: (() => void) | undefined;
    let card: string | undefined;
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
        if (!identifier) throw new LinearError("Nothing is linked.");
        session.opened = await opened(api, config, await read(api, config, identifier));
        session.notice = "";
      } else if (kind === "link")
        session.notice = (await this.link(occurrenceId, api, config, scope, first)).summary;
      else if (kind === "move") {
        const state = session.opened?.moves[Number(second)];
        if (!state || session.opened?.identifier !== first)
          throw new LinearError("That action is no longer available.");
        const staged = await describeWrite(
          "linear.issue.update",
          { identifier: first, state },
          api,
          config,
        );
        this.covered(config);
        card = `w${++this.serial}`;
        session.pending.set(card, { staged, config, decide: undefined });
      } else if (kind === "client")
        // The client runs these itself; one that reaches the package means that setting is off.
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else throw new LinearError("That action is no longer available.");
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    try {
      await this.publishCard(occurrenceId, scope, session, config, card);
    } finally {
      // The waiting tool call is released only once the panel shows the result.
      settle?.();
    }
    return { status: clipLine(session.notice || "ok", 256) };
  }

  /** Sends or drops a pending change; returns what releases the tool call waiting on it. */
  private async decide(
    occurrenceId: string,
    session: Session,
    post: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new LinearError("Nothing to approve.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!post)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        const api = this.api(occurrenceId, pending.config);
        const { staged } = pending;
        const done = await api.mutate(staged.query, staged.variables, staged.field);
        outcome = { status: "posted", message: staged.after(done) };
        // What the panel shows of an opened issue is stale after a change to it.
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
  void process.stderr.write(`linear: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new LinearError("Invalid input");
  return input as Args;
}
