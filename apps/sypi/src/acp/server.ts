import type { Readable, Writable } from "node:stream";
import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import {
  INTERNAL_ERROR,
  INVALID_PARAMS,
  METHOD_NOT_FOUND,
  RpcError,
  RpcPeer,
} from "../../../../packages/runtime/src/acp/rpc.ts";
import { authenticate, rpcState } from "./authenticate.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ApprovalChoice } from "../runtime/control.ts";
import type { ClientStore } from "../state/client-store.ts";
import { createRpc, type RpcResult } from "../headless/rpc.ts";
import { prepareSession } from "../headless/session.ts";
import { watchRun, type HeadlessEvent } from "../headless/watch.ts";
import type { AcpOptions, Turn } from "./types.ts";
import { ContentError, promptOf } from "./content.ts";
import { planUpdates } from "./mapping.ts";
import { toolReporter } from "./tools.ts";
import { availableCommands, usageUpdate, watchSessionInfo } from "./updates.ts";
import { askQuestion, type AskEvent } from "./ask.ts";
import { peerFiles, writeSyncer } from "./write-sync.ts";
import { permissionRequest, picked } from "./permission.ts";
import {
  configOptions,
  initializeResult,
  checkCwd,
  listPage,
  editorCapabilities,
  planCommand,
  replayOf,
  sessionState,
  switchPlan,
} from "./session-state.ts";

const INVALID_REQUEST = -32600;
const str = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
const text = (value: string) => ({ type: "text", text: value });

/**
 * SyPi as an Agent Client Protocol server on `input`/`output` (newline-delimited JSON-RPC, see
 * docs/acp.md). One runtime session is served at a time; the ACP sessions this connection has
 * opened are switched in when a request names one. Every approval the runtime raises goes to the
 * editor as `session/request_permission`, and only an explicit allow answers it. Returns once the
 * editor closes `input`.
 */
export async function runAcp(
  session: RuntimeSession,
  client: ClientStore,
  options: AcpOptions,
  input: Readable,
  output: Writable,
): Promise<number> {
  const { control, models } = session;
  const known = new Set<string>();
  const modes = new Map<string, "agent" | "plan">();
  const planSent = new Map<string, string>();
  const awaiting = new Set<string>(); // approvals the editor has been asked about
  let [initialized, editorReads, editorWrites] = [false, false, false];
  const syncing = new Set<Promise<void>>(); // writes being pushed to the editor
  const asking = new Set<string>(); // questions the editor has been asked about
  let turn: Turn | undefined;
  let pending: Turn | undefined; // the prompt being admitted, until `turn` takes it
  let prompting = false; // a prompt is being admitted: `turn` is not set yet
  let watch: { readonly stop: () => void } | undefined;
  let armedFor: string | undefined;
  let finish!: () => void;
  const ended = new Promise<void>((resolve) => (finish = resolve));

  const peer = new RpcPeer(input, output, {
    request: (method, params) => dispatch(method, params),
    notification: (method, params) => {
      if (method !== "session/cancel" || !isRecord(params)) return;
      const id = str(params["sessionId"]);
      if (id !== undefined) void cancel(id);
    },
    closed: () => finish(),
  });

  const update = (sessionId: string, body: Record<string, unknown>): void =>
    peer.notify("session/update", { sessionId, update: body });
  const runsGoing = (): boolean => {
    client.flush();
    const active = client.get().activeSessionId;
    return Object.values(client.get().entities.runs).some(
      (run) => run.sessionId === active && run.status === "running",
    );
  };
  const busy = (): boolean => turn !== undefined || runsGoing();
  const tools = toolReporter(client, options.workspace, update);
  const files = peerFiles(peer, () => session.sessionId);
  const writer = writeSyncer(client, options.workspace, files);
  const syncsWrites = (): boolean => options.editorWrites && editorWrites && editorReads;
  const rpc = createRpc(session, client, rpcState(peer, busy, arm));

  function arm(): void {
    watch?.stop();
    armedFor = session.sessionId;
    watch = watchRun(client, onEvent, session.readback, true);
  }

  function onEvent(event: HeadlessEvent): void {
    const id = session.sessionId;
    if (id === undefined) return;
    switch (event.type) {
      case "text":
        return update(id, { sessionUpdate: "agent_message_chunk", content: text(event.text) });
      case "thinking":
        if (options.thoughts)
          update(id, { sessionUpdate: "agent_thought_chunk", content: text(event.text) });
        return;
      case "tool_started":
        return tools.started(id, event);
      case "tool_finished":
        tools.finished(id, event);
        if (syncsWrites()) {
          const sync = writer.finished(event).finally(() => syncing.delete(sync));
          syncing.add(sync);
        }
        return;
      case "approval_request":
        return void askEditor(id, event);
      case "ask_request":
        return void askUser(id, event);
      case "tool_update":
        return; // the finished call carries the whole output
      case "done": {
        const waiting = turn;
        turn = undefined;
        writer.clear();
        void usageUpdate(session).then((body) => body && update(id, body));
        waiting?.finish(event);
      }
    }
  }

  /** Routes one runtime approval to the editor; anything but an explicit allow denies it. */
  async function askEditor(
    id: string,
    event: Extract<HeadlessEvent, { type: "approval_request" }>,
  ): Promise<void> {
    client.flush();
    const approval = client.get().entities.approvals[event.approvalId];
    const callId = approval?.toolCallId ?? event.approvalId;
    if (syncsWrites()) writer.before(callId, event.scope);
    tools.describe(id, callId, true);
    awaiting.add(event.approvalId);
    let choice: ApprovalChoice = "deny";
    try {
      const request = permissionRequest(
        id,
        callId,
        event,
        approval?.detail,
        tools.diffed.has(callId),
      );
      const answer: unknown = await peer.request("session/request_permission", request);
      const chosen = picked(answer, request.options);
      if (chosen !== undefined && turn?.cancelled !== true && awaiting.has(event.approvalId))
        choice = chosen;
    } catch {
      // The editor went away or refused to answer: nothing is allowed.
    }
    awaiting.delete(event.approvalId);
    const result = await control.approve(event.approvalId, choice);
    // An approval the runtime would not take leaves the run waiting for ever: end the run.
    if (!result.ok && choice !== "deny") {
      // Another client may have answered first: the run is then fine.
      client.flush();
      if (client.get().entities.approvals[event.approvalId]?.status === "pending")
        void control.stop();
    }
  }

  /** Puts one question the agent asked to the editor; anything but an answer skips it. */
  async function askUser(id: string, event: AskEvent): Promise<void> {
    asking.add(event.askId);
    const send = (params: object) => peer.request("session/request_permission", params);
    const answer = options.askQuestions
      ? await askQuestion(id, event, send, () => !asking.has(event.askId))
      : null;
    // A cancel or close has already skipped it.
    if (asking.delete(event.askId))
      await control.answerAsk?.(event.askId, turn?.cancelled === true ? null : answer);
  }

  async function cancel(id: string): Promise<void> {
    const target = turn?.sessionId === id ? turn : pending?.sessionId === id ? pending : undefined;
    if (target === undefined) return;
    target.cancelled = true;
    for (const approvalId of awaiting) {
      awaiting.delete(approvalId);
      void control.approve(approvalId, "deny");
    }
    for (const askId of asking) {
      asking.delete(askId);
      void control.answerAsk?.(askId, null);
    }
    // A prompt not yet sent has no run to stop: it sees the flag before it sends.
    if (target === turn) await control.stop();
  }

  const owned = (id: string | undefined): string => {
    if (id === undefined || !known.has(id)) throw new RpcError(INVALID_PARAMS, "unknown session");
    return id;
  };
  const cwdOf = (params: Record<string, unknown>) => checkCwd(params, options.workspace);
  const idle = (): void => {
    if (busy()) throw new RpcError(INVALID_REQUEST, "a prompt is running; cancel it first");
  };

  /** Makes `id` the session the runtime serves; refuses while another session is running. */
  async function activate(id: string): Promise<void> {
    if (armedFor === id && session.sessionId === id) return;
    idle();
    const found = (await control.library?.list())?.find((entry) => entry.id === id);
    if (found === undefined) throw new RpcError(INVALID_PARAMS, `no session "${id}"`);
    const resumed = await control.library?.resume?.(found);
    if (resumed === undefined)
      throw new RpcError(INTERNAL_ERROR, "this runtime cannot switch sessions");
    if (!resumed.ok) throw new RpcError(INTERNAL_ERROR, resumed.reason);
    client.switchSession(resumed.sessionId);
    arm();
  }

  /** Runs one of the ndjson session commands; its refusal is the editor's error. */
  async function command(name: string, message: Record<string, unknown>) {
    const handler = rpc[name];
    if (handler === undefined) throw new RpcError(METHOD_NOT_FOUND, name);
    const result: RpcResult = await handler(message);
    if (!result.ok) throw new RpcError(INVALID_PARAMS, result.error);
    return result.data;
  }

  async function prompt(params: Record<string, unknown>): Promise<unknown> {
    if (turn !== undefined || prompting)
      throw new RpcError(INVALID_REQUEST, "a prompt is already running");
    const id = owned(str(params["sessionId"]));
    let done!: (event: Extract<HeadlessEvent, { type: "done" }>) => void;
    const finished = new Promise<Extract<HeadlessEvent, { type: "done" }>>(
      (resolve) => (done = resolve),
    );
    const mine: Turn = { sessionId: id, cancelled: false, finish: done };
    prompting = true;
    pending = mine;
    try {
      await activate(id);
      if (runsGoing())
        throw new RpcError(
          INVALID_REQUEST,
          "a background run is still going; try again when it is over",
        );
      const listing = await models.models();
      const current = listing.ok
        ? listing.models.find((entry) => entry.key === listing.current)
        : undefined;
      const parts = await promptOf(params["prompt"], {
        workspace: options.workspace,
        images: current?.vision !== false,
        readThroughEditor:
          editorReads && options.editorFiles
            ? (path) =>
                files.read(path).catch(() => {
                  throw new ContentError(`the editor could not read ${path}`);
                })
            : undefined,
      });
      if (mine.cancelled) return { stopReason: "cancelled" };
      turn = mine;
      const sent = await control.send(parts.text, parts.files, parts.images);
      if (!sent.ok) throw new RpcError(INTERNAL_ERROR, sent.reason);
      if (mine.cancelled) void control.stop();
    } catch (error) {
      if (turn === mine) turn = undefined;
      if (error instanceof ContentError) throw new RpcError(INVALID_PARAMS, error.message);
      throw error;
    } finally {
      prompting = false;
      pending = undefined;
    }
    const result = await finished;
    await Promise.all(syncing);
    if (mine.cancelled) return { stopReason: "cancelled" };
    if (!result.ok) throw new RpcError(INTERNAL_ERROR, result.error ?? "the run failed");
    return { stopReason: "end_turn" };
  }

  async function dispatch(method: string, raw: unknown): Promise<unknown> {
    const params = isRecord(raw) ? raw : {};
    if (method === "initialize") {
      ({ reads: editorReads, writes: editorWrites } = editorCapabilities(params));
      initialized = true;
      return initializeResult(session, options.version);
    }
    if (!initialized) throw new RpcError(INVALID_REQUEST, "initialize first");
    switch (method) {
      case "authenticate":
        return authenticate(session, peer, params);
      case "session/new": {
        cwdOf(params);
        idle();
        const prepared = await prepareSession(session, client, {
          continue: undefined,
          profile: options.profile,
          model: options.model,
          effort: undefined,
        }).catch((error: unknown) => {
          throw new RpcError(
            INTERNAL_ERROR,
            error instanceof Error ? error.message : String(error),
          );
        });
        known.add(prepared.sessionId);
        modes.set(prepared.sessionId, "agent");
        arm();
        setImmediate(() => update(prepared.sessionId, availableCommands(session))); // after the reply
        return { sessionId: prepared.sessionId, ...(await sessionState(session, "agent")) };
      }
      case "session/load":
      case "session/resume": {
        cwdOf(params);
        const id = str(params["sessionId"]);
        if (id === undefined) throw new RpcError(INVALID_PARAMS, "sessionId is required");
        await activate(id);
        known.add(id);
        if (method === "session/load")
          for (const body of await replayOf(session, id)) update(id, body);
        return sessionState(session, modes.get(id) ?? "agent");
      }
      case "session/list":
        return listPage(session, options.workspace, params);
      case "session/fork": {
        cwdOf(params);
        const id = owned(str(params["sessionId"]));
        await activate(id);
        idle();
        const fresh = str((await command("fork_session", { name: "fork" }))?.["sessionId"]);
        if (fresh === undefined) throw new RpcError(INTERNAL_ERROR, "the fork opened no session");
        known.add(fresh);
        modes.set(fresh, "agent");
        return { sessionId: fresh, ...(await sessionState(session, "agent")) };
      }
      case "session/close": {
        const id = owned(str(params["sessionId"]));
        await cancel(id);
        known.delete(id);
        modes.delete(id);
        planSent.delete(id);
        return {};
      }
      case "session/prompt":
        return prompt(params);
      case "session/set_mode": {
        const id = owned(str(params["sessionId"]));
        const mode = params["modeId"];
        const pkg = planCommand(session);
        if (pkg === undefined || (mode !== "agent" && mode !== "plan"))
          throw new RpcError(INVALID_PARAMS, "unknown mode");
        await activate(id);
        const failed = await switchPlan(session, pkg, mode);
        if (failed !== undefined) throw new RpcError(INTERNAL_ERROR, failed);
        modes.set(id, mode);
        update(id, { sessionUpdate: "current_mode_update", currentModeId: mode });
        return {};
      }
      case "session/set_config_option": {
        const id = owned(str(params["sessionId"]));
        const configId = params["configId"];
        const value = str(params["value"]);
        if (value === undefined) throw new RpcError(INVALID_PARAMS, "value is required");
        await activate(id);
        idle();
        if (configId === "model") await command("set_model", { model: value });
        else if (configId === "effort") await command("set_effort", { effort: value });
        else throw new RpcError(INVALID_PARAMS, `unknown option "${String(configId)}"`);
        const configs = await configOptions(session);
        update(id, { sessionUpdate: "config_option_update", configOptions: configs });
        return { configOptions: configs };
      }
      default:
        throw new RpcError(METHOD_NOT_FOUND, `method "${method}" is not supported`);
    }
  }

  const stops = [
    planUpdates(client, known, planSent, update),
    watchSessionInfo(session, client, known, update),
  ];

  await ended;
  for (const stop of stops) stop();
  watch?.stop();
  for (const approvalId of awaiting) void control.approve(approvalId, "deny");
  awaiting.clear();
  for (const askId of asking) void control.answerAsk?.(askId, null);
  asking.clear();
  if (turn !== undefined) await control.stop();
  return 0;
}
