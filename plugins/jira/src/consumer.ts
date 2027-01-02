import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clipLine,
} from "@synthryn/sypi/sdk/host";
import { Jira, JiraError, KEY } from "./api.ts";
import { MINE, type Configuration } from "./config.ts";
import { VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { coverage, Host } from "./host.ts";
import { branchName, format, toneOf, type Links } from "./links.ts";
import { record } from "./models.ts";
import { opened, read, run } from "./overview.ts";
import {
  CARD_BYTES,
  TOO_LONG,
  cardBytes,
  IDLE,
  interactionsOf,
  panelChildren,
  setupChildren,
} from "./panel.ts";
import type { Session, WriteOutcome } from "./session.ts";
import type { Status } from "./status.ts";
import { jqlOf, readTool, str, type Args } from "./tools.ts";
import { describeWrite, WRITES, type Staged } from "./writes.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const USAGE =
  "Use /jira, /jira ENG-12, /jira jql <query>, /jira search <words>, /jira preset <name>, /jira comment ENG-12 <text>, /jira move ENG-12 <status>, /jira create [ENG:] <summary>, /jira link ENG-12 or /jira unlink";
/** Longest command text: a comment may be a few paragraphs. */
const SAID_MAX = 4000;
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
      found = { notice: "", results: undefined, opened: undefined, pending: new Map() };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Jira {
    return new Jira(config.site, config.flavor === "cloud", (request) =>
      this.host.send(occurrenceId, config, request),
    );
  }

  /** The panel for this session, one publication at a time (each needs the revision the last one made). */
  private publish(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration | null,
  ) {
    const queued = this.queue.then(() => this.publishNow(occurrenceId, scope, session, config));
    this.queue = queued.catch(() => undefined);
    return queued;
  }
  private async publishNow(
    occurrenceId: string,
    scope: PluginHostScope,
    session: Session,
    config: Configuration | null,
  ) {
    const children = config
      ? panelChildren({
          notice: session.notice,
          link: this.links.get(scope.sessionId),
          opened: session.opened,
          results: session.results,
          queries: queries(config),
          waiting: [...session.pending.entries()].map(([id, entry]) => ({
            id,
            action: entry.staged.action,
            target: entry.staged.target,
            preview: entry.staged.preview,
          })),
          config,
        })
      : setupChildren();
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
      throw new JiraError(`presentation.publish: ${result.status}`);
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
      throw new JiraError(`${TOO_LONG} (${String(error)})`);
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
    api: Jira,
    config: Configuration,
    scope: PluginHostScope,
    key: string | undefined,
  ): Promise<{ status: "linked" | "unlinked"; key: string; summary: string; branch: string }> {
    if (key === undefined) {
      this.links.set(scope.sessionId, undefined);
      await this.status.show(occurrenceId, scope, "").catch(report);
      return { status: "unlinked", key: "", summary: "Unlinked this session.", branch: "" };
    }
    const { issue } = await read(api, config, key);
    const link = {
      identifier: issue.key,
      title: issue.summary,
      state: issue.status.name,
      stateType: issue.status.category,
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
    const branch = branchName(link);
    return {
      status: "linked",
      key: link.identifier,
      summary: `Linked this session to ${link.identifier} ${clipLine(link.title, 200)} (${link.state || "no status"}). Branch name for it: ${branch}.`,
      branch,
    };
  }

  private async search(
    api: Jira,
    config: Configuration,
    session: Session,
    jql: string,
    label: string,
  ) {
    session.results = await run(api, config, jql, label);
    session.opened = undefined;
    session.notice = "";
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs = 60000,
  ): Promise<Json> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "jira") return this.command(occurrenceId, scope, input);
    const args = toolArguments(input);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const session = this.session(scope);
    if (WRITES.includes(handlerId))
      return this.stage(occurrenceId, scope, handlerId, args, api, config, remainingMs);
    if (handlerId === "jira_link") {
      try {
        const unlink = args["unlink"] === true;
        const key = str(args, "key");
        if (!unlink && !key) throw new JiraError("Pass key to link, or unlink: true.");
        const done = await this.link(occurrenceId, api, config, scope, unlink ? undefined : key);
        session.notice = done.summary;
        await this.show(occurrenceId, scope, session, config);
        return { ...done, note: "" };
      } catch (error) {
        return {
          status: "failed",
          key: "",
          summary: "",
          branch: "",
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
    if (said !== undefined && said !== null && (typeof said !== "string" || said.length > SAID_MAX))
      throw new Error(USAGE);
    const session = this.session(scope);
    const config = await this.host.settings(occurrenceId, scope);
    if (!config) {
      session.notice = "Jira is not connected. Run the palette action “Connect an HTTP API”.";
      await this.publish(occurrenceId, scope, session, null);
      return { status: session.notice };
    }
    const api = this.api(occurrenceId, config);
    const line = (typeof said === "string" ? said : "").trim();
    const [first = "", second = ""] = line.split(/\s+/u);
    const rest = line.slice(first.length).trim();
    let card: string | undefined;
    try {
      if (first === "unlink")
        session.notice = (await this.link(occurrenceId, api, config, scope, undefined)).summary;
      else if (first === "link" && KEY.test(second))
        session.notice = (await this.link(occurrenceId, api, config, scope, second)).summary;
      else if (KEY.test(first)) {
        session.opened = await opened(api, config, await read(api, config, first.toUpperCase()));
        session.notice = "";
      } else if (first === "" || first === "refresh") {
        const again = first === "refresh" ? session.results : undefined;
        await this.search(
          api,
          config,
          session,
          again?.jql ?? MINE,
          again?.label ?? "My open issues",
        );
      } else if (first === "jql" && rest !== "") {
        const { jql, label } = jqlOf(config, { jql: rest });
        await this.search(api, config, session, jql, label);
      } else if (first === "search" && rest !== "") {
        const { jql, label } = jqlOf(config, { text: rest });
        await this.search(api, config, session, jql, label);
      } else if (first === "preset" && rest !== "") {
        const { jql, label } = jqlOf(config, { preset: rest });
        await this.search(api, config, session, jql, label);
      } else if (first === "comment" && KEY.test(second)) {
        const body = rest.slice(second.length).trim();
        card = await this.propose(session, api, config, "jira_comment", { key: second, body });
      } else if (first === "move" && KEY.test(second)) {
        const transition = rest.slice(second.length).trim();
        card = await this.propose(session, api, config, "jira_transition", {
          key: second,
          transition,
        });
      } else if (first === "create" && rest !== "") {
        const named = /^([A-Za-z][A-Za-z0-9_]*):\s+([\s\S]+)$/u.exec(rest);
        card = await this.propose(session, api, config, "jira_create", {
          ...(named ? { project: named[1] } : {}),
          summary: named ? named[2] : rest,
        });
      } else throw new JiraError(USAGE);
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    await this.publishCard(occurrenceId, scope, session, config, card);
    return { status: clipLine(session.notice || "shown", 256) };
  }

  /** Stages a change the panel itself proposed, by its card's id: it waits for Post or Discard in the panel. */
  private async propose(
    session: Session,
    api: Jira,
    config: Configuration,
    tool: string,
    args: Args,
  ) {
    const staged = await describeWrite(tool, args, api, config);
    this.covered(config, staged);
    const id = `w${++this.serial}`;
    session.pending.set(id, { staged, config, decide: undefined });
    return id;
  }

  /** Nothing leaves this process from a write tool until the user presses Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    args: Args,
    api: Jira,
    config: Configuration,
    remainingMs: number,
  ): Promise<Json> {
    const staged = await describeWrite(tool, args, api, config);
    this.covered(config, staged);
    const session = this.session(scope);
    if (cardBytes(staged.preview) > CARD_BYTES) throw new JiraError(TOO_LONG);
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
  private covered(config: Configuration, staged: Staged) {
    if (!Host.destination(config, "POST", staged.url))
      throw new JiraError(coverage("POST", staged.url));
  }

  /** A press in the panel. Post sends exactly the previewed request; Discard drops it. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    const { occurrenceId, scope, nodeId } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (params.value.kind !== "press") throw new Error("Unsupported Jira action");
    const session = this.session(scope);
    const config = await this.host.settings(occurrenceId, scope);
    if (!config) {
      await this.publish(occurrenceId, scope, session, null);
      return { status: "Jira is not connected." };
    }
    const api = this.api(occurrenceId, config);
    const [kind = "", first = "", second = ""] = nodeId.split(":");
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    let settle: (() => void) | undefined;
    let card: string | undefined;
    try {
      if (approval?.[2])
        settle = await this.decide(occurrenceId, session, approval[1] === "approve", approval[2]);
      else if (nodeId === "refresh") {
        const again = session.results;
        await this.search(
          api,
          config,
          session,
          again?.jql ?? MINE,
          again?.label ?? "My open issues",
        );
      } else if (kind === "query") {
        const [label = "", ...names] = queries(config);
        const at = Number(first);
        const preset = at === 0 ? undefined : names[at - 1];
        if (at !== 0 && preset === undefined) throw new JiraError("That query is gone.");
        const { jql } = preset === undefined ? { jql: MINE } : jqlOf(config, { preset });
        await this.search(api, config, session, jql, preset ?? label);
      } else if (nodeId === "close") session.opened = undefined;
      else if (nodeId === "unlink")
        session.notice = (await this.link(occurrenceId, api, config, scope, undefined)).summary;
      else if (nodeId === "linked-open" || kind === "open") {
        const key = nodeId === "linked-open" ? this.links.get(scope.sessionId)?.identifier : first;
        if (!key) throw new JiraError("Nothing is linked.");
        session.opened = await opened(api, config, await read(api, config, key));
        session.notice = "";
      } else if (kind === "link")
        session.notice = (await this.link(occurrenceId, api, config, scope, first)).summary;
      else if (kind === "move") {
        const name = session.opened?.moves[Number(second)];
        if (!name || session.opened?.identifier !== first)
          throw new JiraError("That action is no longer available.");
        card = await this.propose(session, api, config, "jira_transition", {
          key: first,
          transition: name,
        });
      } else if (kind === "client")
        // The client runs these itself; one that reaches the package means that setting is off.
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else throw new JiraError("That action is no longer available.");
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
    if (!pending) throw new JiraError("Nothing to approve.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!post)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        const api = this.api(occurrenceId, pending.config);
        const { staged } = pending;
        const done = await api.write("POST", staged.url, staged.payload);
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

/** The queries the panel offers: the built-in one, then the presets. */
const queries = (config: Configuration): string[] => [
  "My open issues",
  ...Object.keys(config.jqlPresets),
];

const report = (error: unknown) =>
  void process.stderr.write(`jira: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new JiraError("Invalid input");
  return input as Args;
}
