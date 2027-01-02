import {
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostScope,
  clipLine,
} from "@synthryn/sypi/sdk/host";
import { Slack, SlackError } from "./api.ts";
import { UNCONNECTED, type Configuration } from "./config.ts";
import { VIEW, root } from "./declarations.ts";
import { viewDelivery } from "./delivery.ts";
import { coverage, Host } from "./host.ts";
import { record } from "./models.ts";
import { COMPOSE_BYTES, IDLE, TOO_LONG, interactionsOf, panelChildren } from "./panel.ts";
import type { Session, WriteOutcome } from "./session.ts";
import { label, readTool, type Args } from "./tools.ts";
import { describePost, THREAD } from "./writes.ts";

/** Time kept back from a tool call's deadline to answer the model after the wait. */
const APPROVAL_MARGIN_MS = 3000;
const SNOWFLAKE = /^[CGD][A-Z0-9]{8,}$/u;
const USAGE =
  "Use /slack, /slack #channel, /slack search words, /slack post #channel text, /slack reply #channel ts text, /slack share [#channel] text or /slack code [#channel] text";
const WRITES = ["slack_post"];

const isChannel = (word: string) => word.startsWith("#") || SNOWFLAKE.test(word);

export class Consumer {
  private readonly sessions = new Map<string, Session>();
  private readonly revisions = new Map<string, string>();
  private readonly users = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  private serial = 0;
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  private get instance(): PluginHostInstance {
    return this.host.instance;
  }
  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = {
        notice: "",
        channels: undefined,
        opened: undefined,
        draft: undefined,
        compose: "",
        pending: new Map(),
      };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }
  private api(occurrenceId: string, config: Configuration): Slack {
    return new Slack(
      (request) => this.host.send(occurrenceId, config, request),
      config.retryWaitSeconds * 1000,
      undefined,
      this.users,
    );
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
      channels: session.channels,
      opened: session.opened,
      draft: session.draft,
      compose: session.compose,
      waiting: [...session.pending.entries()].map(([id, entry]) => ({
        id,
        action: entry.staged.action,
        target: entry.staged.target,
        text: entry.staged.text,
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
      throw new SlackError(`presentation.publish: ${result.status}`);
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
      throw new SlackError(`${TOO_LONG} (${String(error)})`);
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

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: PluginHostJson,
    remainingMs = 60000,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === "slack") return this.command(occurrenceId, scope, input);
    const args = toolArguments(input);
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const session = this.session(scope);
    if (WRITES.includes(handlerId))
      return this.stage(occurrenceId, scope, args, api, config, remainingMs);
    const result = await readTool(handlerId, args, api, config);
    session.opened = result.opened;
    await this.show(occurrenceId, scope, session, config);
    return result.output;
  }

  private async open(
    api: Slack,
    config: Configuration,
    session: Session,
    channel: string,
    thread = "",
  ): Promise<void> {
    const args = { channel, limit: config.panelMessages, ...(thread ? { thread_ts: thread } : {}) };
    session.opened = (await readTool("slack_read_channel", args, api, config)).opened;
  }
  private async channels(api: Slack, config: Configuration, session: Session): Promise<void> {
    session.channels = (await api.channels(config.channelTypes)).items;
  }
  private async search(
    api: Slack,
    config: Configuration,
    session: Session,
    query: string | undefined,
  ): Promise<void> {
    const args = { query, limit: config.panelMessages };
    session.opened = (await readTool("slack_search", args, api, config)).opened;
  }

  private async command(
    occurrenceId: string,
    scope: PluginHostScope,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    const said = record(record(input)["arguments"])["text"];
    if (said !== undefined && said !== null && (typeof said !== "string" || said.length > 14_000))
      throw new Error(USAGE);
    const session = this.session(scope);
    const config = await this.host.settings(occurrenceId, scope);
    if (!config) {
      session.notice =
        "Slack is not connected. Run the palette action “Connect an HTTP API” with https://slack.com/api, then enter your token under Settings → Plugins → Package secrets.";
      await this.publish(occurrenceId, scope, session, UNCONNECTED);
      return { status: session.notice };
    }
    const api = this.api(occurrenceId, config);
    const words = (typeof said === "string" ? said : "").trim();
    const [first = "", ...rest] = words.split(/\s+/u);
    // What follows the first `count` words, as typed: a shared code block keeps its lines and indentation.
    const after = (count: number) => words.replace(new RegExp(`^(?:\\S+\\s+){${count}}`, "u"), "");
    const { draft } = session;
    let card: string | undefined;
    try {
      if (first === "" || first === "refresh") {
        await this.channels(api, config, session);
        session.opened = undefined;
        session.notice = "";
      } else if (isChannel(first) || first === "open") {
        const channel = first === "open" ? rest[0] : first;
        if (!channel) throw new SlackError(USAGE);
        await this.open(api, config, session, channel);
        session.notice = "";
      } else if (first === "thread" && rest[0] && rest[1] && THREAD.test(rest[1])) {
        await this.open(api, config, session, rest[0], rest[1]);
        session.notice = "";
      } else if (first === "search" && rest.length > 0) {
        await this.search(api, config, session, after(1));
        session.notice = "";
      } else if (first === "post" && rest[0] && rest.length > 1)
        card = await this.propose(session, api, config, { channel: rest[0], text: after(2) });
      else if (first === "reply" && rest[0] && rest[1] && THREAD.test(rest[1]) && rest.length > 2)
        card = await this.propose(session, api, config, {
          channel: rest[0],
          thread_ts: rest[1],
          text: after(3),
        });
      else if ((first === "share" || first === "code") && rest.length > 0) {
        const code = first === "code";
        const channel = rest[0] && isChannel(rest[0]) && rest.length > 1 ? rest[0] : undefined;
        const body = after(channel ? 2 : 1);
        if (channel)
          card = await this.propose(
            session,
            api,
            config,
            code ? { channel, text: "", code: body } : { channel, text: body },
          );
        else {
          session.draft = { text: body, code };
          await this.channels(api, config, session);
          session.notice = "";
        }
      } else throw new SlackError(USAGE);
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    try {
      await this.publishCard(occurrenceId, scope, session, config, card);
    } catch (error) {
      if (card !== undefined) session.draft = draft;
      throw error;
    }
    return { status: clipLine(session.notice || "shown", 256) };
  }

  /** Stages a message the panel proposes itself, by its card's id; nothing is sent until Post. */
  private async propose(session: Session, api: Slack, config: Configuration, args: Args) {
    const staged = await describePost(args, api, config);
    this.covered(config);
    const id = `w${++this.serial}`;
    session.pending.set(id, { staged, config, decide: undefined });
    session.draft = undefined;
    session.notice = "";
    return id;
  }

  /** Nothing leaves this process from slack_post until the user presses Post. */
  private async stage(
    occurrenceId: string,
    scope: PluginHostScope,
    args: Args,
    api: Slack,
    config: Configuration,
    remainingMs: number,
  ): Promise<PluginHostJson> {
    const staged = await describePost(args, api, config);
    this.covered(config);
    const session = this.session(scope);
    const id = `w${++this.serial}`;
    // The tool call waits for the user: the run is still active, so the host can consent to the
    // request that Post triggers. Nothing is sent unless Post is pressed before the deadline.
    const { promise: decided, resolve } = Promise.withResolvers<WriteOutcome>();
    session.pending.set(id, { staged, config, decide: resolve });
    await this.publishCard(occurrenceId, scope, session, config, id);
    const timer = setTimeout(
      () =>
        resolve({
          status: "expired",
          message: "The user did not answer in time; nothing was sent.",
        }),
      Math.max(0, remainingMs - APPROVAL_MARGIN_MS),
    );
    const outcome = await decided;
    clearTimeout(timer);
    if (outcome.status === "expired" && session.pending.delete(id)) {
      session.notice = `Expired: ${staged.action}. Nothing was sent.`;
      await this.publish(occurrenceId, scope, session, config).catch(report);
    }
    return {
      status: outcome.status,
      action: clipLine(staged.action, 128),
      target: clipLine(staged.target, 512),
      preview: staged.text.slice(0, 4000),
      note: outcome.message.slice(0, 500),
    };
  }
  /** A proposal no destination covers is refused up front, not after the user pressed Post. */
  private covered(config: Configuration) {
    if (!Host.destination(config, `${config.endpoint}/chat.postMessage`))
      throw new SlackError(coverage(config));
  }

  /** A press in the panel. Post sends exactly the previewed message; Discard drops it. */
  async action(
    params: PluginHostMethodMap["plugin.view.action"]["params"],
  ): Promise<PluginHostJson> {
    const { occurrenceId, scope, nodeId } = params;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const session = this.session(scope);
    // The message field sends its text when the person submits it (ctrl+enter, or the arrow beside it).
    const typed = params.value.kind === "input" ? params.value.text : undefined;
    if (typed !== undefined && (nodeId !== "compose" || Buffer.byteLength(typed) > COMPOSE_BYTES))
      throw new Error("Unsupported Slack field");
    if (typed === undefined && params.value.kind !== "press")
      throw new Error("Unsupported Slack action");
    const config = await this.host.required(occurrenceId, scope);
    const api = this.api(occurrenceId, config);
    const [kind = "", first = ""] = nodeId.split(":");
    const approval = /^(approve|discard)-(w\d+)$/u.exec(nodeId);
    const { opened, draft } = session;
    let settle: (() => void) | undefined;
    let card: string | undefined;
    try {
      if (typed !== undefined) {
        if (!opened?.channelId) throw new SlackError("Open a channel first.");
        session.compose = typed;
        card = await this.propose(session, api, config, {
          channel: opened.channelId,
          text: typed,
          ...(opened.thread ? { thread_ts: opened.thread } : {}),
        });
        // The text is now on the card; a refused proposal leaves it in the field.
        session.compose = "";
      } else if (approval?.[2])
        settle = await this.decide(occurrenceId, session, approval[1] === "approve", approval[2]);
      else if (nodeId === "refresh") {
        await this.channels(api, config, session);
        session.notice = "";
      } else if (nodeId === "close") session.opened = undefined;
      else if (nodeId === "draft-clear") session.draft = undefined;
      else if (nodeId === "reload" && opened) {
        if (opened.kind === "search") await this.search(api, config, session, opened.query);
        else await this.open(api, config, session, opened.channelId, opened.thread);
      } else if (nodeId === "back" && opened?.channelId)
        await this.open(api, config, session, opened.channelId);
      else if (kind === "open" && first) await this.open(api, config, session, first);
      else if (kind === "thread" && opened?.channelId) {
        const line = opened.lines[Number(first)];
        if (!line) throw new SlackError("That message is no longer shown.");
        await this.open(api, config, session, opened.channelId, line.thread);
      } else if (kind === "share" && session.draft) {
        const { text, code } = session.draft;
        card = await this.propose(
          session,
          api,
          config,
          code ? { channel: first, text: "", code: text } : { channel: first, text },
        );
      } else if (kind === "client")
        // The client runs these itself; one that reaches the package means that setting is off.
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else throw new SlackError("That action is no longer available.");
    } catch (error) {
      session.notice = error instanceof Error ? error.message : String(error);
    }
    try {
      await this.publishCard(occurrenceId, scope, session, config, card);
    } catch (error) {
      if (card !== undefined) {
        // The text goes back to where the card took it from.
        session.draft = draft;
        session.compose = typed ?? session.compose;
      }
      throw error;
    } finally {
      // The waiting tool call is released only once the panel shows the result.
      settle?.();
    }
    return { status: clipLine(session.notice || "ok", 256) };
  }

  /** Sends or drops a pending message; returns what releases the tool call waiting on it. */
  private async decide(
    occurrenceId: string,
    session: Session,
    post: boolean,
    id: string,
  ): Promise<() => void> {
    const pending = session.pending.get(id);
    if (!pending) throw new SlackError("Nothing to approve.");
    session.pending.delete(id);
    let outcome: WriteOutcome;
    if (!post)
      outcome = { status: "discarded", message: "The user discarded it; nothing was sent." };
    else {
      try {
        const api = this.api(occurrenceId, pending.config);
        const { staged } = pending;
        const done = await api.post(staged.channel.id, staged.text, staged.thread);
        outcome = {
          status: "posted",
          message: `sent to ${label(staged.channel)}${done.ts ? ` as ${done.ts}` : ""}`,
        };
        // What the panel shows of that channel is stale after a message to it.
        const shown = session.opened;
        if (shown && shown.kind !== "search" && shown.channelId === staged.channel.id)
          await this.open(api, pending.config, session, shown.channelId, shown.thread).catch(
            () => undefined,
          );
      } catch (error) {
        outcome = {
          status: "failed",
          message: `Not confirmed: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    const word = {
      posted: "Done",
      discarded: "Discarded",
      failed: "Not confirmed",
      expired: "Expired",
    }[outcome.status];
    session.notice = `${word}: ${pending.staged.action} (${outcome.message})`;
    return () => pending.decide?.(outcome);
  }
}

const report = (error: unknown) =>
  void process.stderr.write(`slack: ${String(error).slice(0, 300)}\n`);

function toolArguments(input: PluginHostJson): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new SlackError("Invalid input");
  return input as Args;
}
