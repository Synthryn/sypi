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
import type { ClientStore } from "../state/client-store.ts";
import { createRpc, type RpcResult } from "../headless/rpc.ts";
import type { HostToolsGate } from "../headless/host-tools.ts";
import { prepareSession } from "../headless/session.ts";
import { watchRun, type HeadlessEvent } from "../headless/watch.ts";
import { editorConsent } from "./consent.ts";
import type { AcpOptions, Turn } from "./types.ts";
import { ContentError, promptOf } from "./content.ts";
import { planUpdates } from "./mapping.ts";
import { toolReporter } from "./tools.ts";
import { availableCommands, sendUsageThen, until, watchSessionInfo } from "./updates.ts";
import { acpMcp } from "./mcp.ts";
import { peerFiles, writeSyncer } from "./write-sync.ts";
import {
  setConfigOption,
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
 * Serves the Agent Client Protocol on `input`/`output` (docs/acp.md), one runtime session at a
 * time. Only an explicit allow from the editor answers an approval.
 */
export async function runAcp(
  session: RuntimeSession & HostToolsGate,
  client: ClientStore,
  options: AcpOptions,
  input: Readable,
  output: Writable,
): Promise<number> {
  const { control, models } = session;
  const known = new Set<string>();
  const modes = new Map<string, "agent" | "plan">();
  const planSent = new Map<string, string>();
  let [initialized, editorReads, editorWrites] = [false, false, false];
  const syncing = new Set<Promise<void>>(); // writes being pushed to the editor
  let turn: Turn | undefined;
  let pending: Turn | undefined; // the prompt being admitted, until `turn` takes it
  let prompting = false; // a prompt is being admitted: `turn` is not set yet
  let unended = false; // the answer text sent last did not end its line
  let watch: ReturnType<typeof watchRun> | undefined;
  let armedFor: string | undefined;
  let finish!: () => void;
  const ended = new Promise<void>((resolve) => (finish = resolve));

  const peer = new RpcPeer(input, output, {
    request: (method, params, requestId) => dispatch(method, params, requestId),
    replied: (params) => mcp.replied(params),
    notification: (method, params) => {
      if (!isRecord(params)) return;
      // `$/cancel_request` names the request; only a prompt takes long enough to cancel.
      const asked =
        method === "$/cancel_request"
          ? [turn, pending].find((one) => one?.requestId === params["requestId"])?.sessionId
          : undefined;
      const id = method === "session/cancel" ? str(params["sessionId"]) : asked;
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
  const mcp = acpMcp(session, options.mcpPassthrough, peer, update);
  const rpc = createRpc(session, client, rpcState(peer, busy, arm), session.handoff);
  const consent = editorConsent({
    client,
    control,
    peer,
    tools,
    update,
    askQuestions: options.askQuestions,
    sessionId: () => session.sessionId,
    owns: (runId) => watch?.owns(runId) === true,
    cancelled: () => turn?.cancelled === true,
    before: (callId, scope) => {
      if (syncsWrites()) writer.before(callId, scope);
    },
  });

  function arm(): void {
    watch?.stop();
    armedFor = session.sessionId;
    watch = watchRun(client, onEvent, session.readback, true);
  }

  function onEvent(event: HeadlessEvent, isNew?: boolean): void {
    const id = session.sessionId;
    if (id === undefined) return;
    switch (event.type) {
      case "text": {
        // Another block or round: an editor joins chunks, so it must not run into the one before.
        const lead = isNew && unended ? "\n" : "";
        unended = !event.text.endsWith("\n");
        return update(id, {
          sessionUpdate: "agent_message_chunk",
          content: text(lead + event.text),
        });
      }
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
        return void consent.approval(id, event);
      case "ask_request":
        return void consent.question(id, event);
      case "tool_update":
        return tools.running(id, event.id);
      case "done": {
        const waiting = turn;
        turn = undefined;
        unended = false;
        writer.clear();
        sendUsageThen(session, id, update, () => waiting?.finish(event));
      }
    }
  }

  async function cancel(id: string): Promise<void> {
    const target = turn?.sessionId === id ? turn : pending?.sessionId === id ? pending : undefined;
    if (target === undefined) return;
    target.cancelled = true;
    target.abort.abort();
    void consent.refuseAll();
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

  async function command(name: string, message: Record<string, unknown>) {
    const handler = rpc[name];
    if (handler === undefined) throw new RpcError(METHOD_NOT_FOUND, name);
    const result: RpcResult = await handler(message);
    if (!result.ok) throw new RpcError(INVALID_PARAMS, result.error);
    return result.data;
  }

  async function prompt(
    params: Record<string, unknown>,
    requestId: number | string,
  ): Promise<unknown> {
    if (turn !== undefined || prompting)
      throw new RpcError(INVALID_REQUEST, "a prompt is already running");
    const id = owned(str(params["sessionId"]));
    let done!: (event: Extract<HeadlessEvent, { type: "done" }>) => void;
    const finished = new Promise<Extract<HeadlessEvent, { type: "done" }>>(
      (resolve) => (done = resolve),
    );
    const mine: Turn = {
      sessionId: id,
      requestId,
      cancelled: false,
      abort: new AbortController(),
      finish: done,
    };
    prompting = true;
    pending = mine;
    try {
      // Before `activate`: another session may be opened during the wait.
      await mcp.connected(id, mine.abort.signal);
      if (mine.cancelled) return { stopReason: "cancelled" };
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

  async function dispatch(
    method: string,
    raw: unknown,
    requestId: number | string,
  ): Promise<unknown> {
    const params = isRecord(raw) ? raw : {};
    if (method === "initialize") {
      const caps = editorCapabilities(params);
      ({ reads: editorReads, writes: editorWrites } = caps);
      initialized = true;
      return initializeResult(session, options.version, options.mcpPassthrough, caps.terminalLogin);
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
        mcp.attachAfterReply(prepared.sessionId, params);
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
        mcp.attachAfterReply(id, params);
        if (method === "session/load")
          for await (const body of replayOf(session, id)) update(id, body);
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
        await mcp.detach(id);
        return {};
      }
      case "session/prompt":
        return prompt(params, requestId);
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
        await activate(id);
        idle();
        return { configOptions: await setConfigOption(session, command, update, id, params) };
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
  if (pending !== undefined) {
    // A prompt still being admitted must not start a run for an editor that left.
    pending.cancelled = true;
    pending.abort.abort();
  }
  for (const stop of stops) stop();
  await mcp.detachAll();
  consent.stop();
  watch?.stop();
  const running = busy();
  await consent.refuseAll();
  if (running) {
    await control.stop();
    // The next editor must not find this run still going.
    await until(client, () => !runsGoing());
  }
  return 0;
}
