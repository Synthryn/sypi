import type { ModelControls } from "../../../../packages/protocol/src/model-controls.ts";
import type { HandoffConfig } from "../config/domains/handoff.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ClientStore } from "../state/client-store.ts";
import { accountsOf, listLoginProviders, startLogin, viewOf } from "../runtime/login-core.ts";
import { usageOf } from "./print.ts";
import { createRpcMore } from "./rpc-more.ts";
import { createRpcHandoff } from "./rpc-handoff.ts";
import { selectModel } from "./session.ts";

/** The version of the ndjson protocol this build speaks; `ready` lists every one it accepts. */
export const PROTOCOL_VERSIONS: readonly number[] = [1];

export type RpcResult =
  | { readonly ok: true; readonly data?: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

/** What the commands need to know of the run loop that owns the session. */
export interface RpcState {
  /** Whether a run is going or queued. */
  readonly busy: () => boolean;
  /** The connection now serves `sessionId`: the run watch must follow it. */
  readonly switched: (sessionId: string) => void;
  /** Send an event frame to the host (a sign-in finishing outside any command). */
  readonly emit: (event: Record<string, unknown>) => void;
}

type Message = Record<string, unknown>;
type Handler = (message: Message) => Promise<RpcResult>;

const MAX_MESSAGES = 500;
const refuse = (error: string): RpcResult => ({ ok: false, error });
const done = (data?: Record<string, unknown>): RpcResult => ({
  ok: true,
  ...(data === undefined ? {} : { data }),
});
const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const outcome = (result: { ok: boolean; reason?: string }): RpcResult =>
  result.ok ? done() : refuse(result.reason ?? "refused");

/**
 * The ndjson commands that read or change the session around the run loop: state, messages, model,
 * thinking and effort, compaction and session operations. Each resolves to `done` with the data the
 * `response` frame carries, or to the reason it was refused.
 */
export function createRpc(
  session: RuntimeSession,
  client: ClientStore,
  state: RpcState,
  handoff?: HandoffConfig,
): Readonly<Record<string, Handler>> {
  const { control, models } = session;
  const idle = (): RpcResult | undefined =>
    state.busy() ? refuse("a run is active; wait for done or send abort") : undefined;
  const sessionNow = (): Record<string, unknown> => ({ sessionId: session.sessionId ?? null });
  const switched = (id: string): RpcResult => {
    client.switchSession(id);
    state.switched(id);
    return done({ sessionId: id });
  };

  /** The model the session uses, with the controls it is set to now. */
  const current = async () => {
    const listing = await models.models();
    if (!listing.ok) return { reason: listing.reason };
    const entry = listing.models.find((candidate) => candidate.key === listing.current);
    return entry === undefined
      ? { reason: "no model is selected for this session" }
      : { entry, controls: await models.controls() };
  };
  const withControls = async (
    change: (before: ModelControls) => ModelControls,
  ): Promise<RpcResult> => {
    const now = await current();
    if (now.entry === undefined) return refuse(now.reason ?? "no model is selected");
    return outcome(await models.select(now.entry, change(now.controls ?? {}), false));
  };

  return {
    ...createRpcMore(session, state),
    ...createRpcHandoff(session, client, state, handoff),
    get_state: async () => {
      const [model, controls, usage, context] = await Promise.all([
        models.current(),
        models.controls(),
        control.usage?.(),
        control.context?.(),
      ]);
      return done({
        ...sessionNow(),
        model: model ?? null,
        controls: controls ?? null,
        running: state.busy(),
        queued: session.queue.view.get().rows.length,
        usage: usageOf(usage),
        context:
          context === undefined
            ? null
            : { phase: context.phase, ratio: context.ratio, reason: context.reason },
      });
    },
    get_messages: async (message) => {
      const asked = message["limit"];
      const limit =
        typeof asked === "number" && Number.isInteger(asked) && asked > 0
          ? Math.min(asked, MAX_MESSAGES)
          : 50;
      client.flush();
      const { entities, activeSessionId } = client.get();
      const active = activeSessionId === undefined ? undefined : entities.sessions[activeSessionId];
      const shown = (active?.messageIds ?? []).slice(-limit).flatMap((id) => {
        const entry = entities.messages[id];
        if (entry === undefined) return [];
        const blocks = entry.blockIds.map((blockId) => entities.blocks[blockId]);
        return {
          id: entry.id,
          role: entry.role,
          text: blocks.map((block) => (block?.kind === "text" ? block.text : "")).join(""),
          toolCalls: entry.toolCallIds.flatMap((callId) => {
            const call = entities.toolCalls[callId];
            return call === undefined ? [] : { id: call.id, name: call.name, status: call.status };
          }),
          ...(entry.failure === undefined ? {} : { failure: entry.failure.reason ?? "failed" }),
        };
      });
      return done({ messages: shown });
    },
    get_models: async () => {
      const listing = await models.models();
      if (!listing.ok) return refuse(listing.reason);
      return done({
        models: listing.models.map((entry) => ({
          key: entry.key,
          model: entry.model,
          name: entry.name,
          provider: entry.provider,
          efforts: entry.efforts,
          thinking: entry.thinking,
          current: entry.key === listing.current,
        })),
      });
    },
    get_login_providers: async () => {
      const listed = await listLoginProviders(models);
      return listed.ok ? done({ providers: listed.providers.map(viewOf) }) : refuse(listed.reason);
    },
    login: async (message) => {
      const provider = text(message["provider"]);
      if (provider === undefined) return refuse("login needs a provider");
      const started = await startLogin(models, {
        provider,
        account: text(message["account"]),
        model: text(message["model"]),
        key: text(message["key"]),
      });
      if (!started.ok) return refuse(started.reason);
      if (started.signedIn) return done({ signedIn: true });
      const { challenge, codeRequired } = started;
      const login = {
        loginId: challenge.loginId,
        url: challenge.url,
        ...(challenge.userCode === undefined ? {} : { userCode: challenge.userCode }),
        codeRequired,
      };
      // A device code finishes when the person approves it: the host learns of it by event.
      if (!codeRequired)
        void models.finish(challenge.loginId, "").then((finished) =>
          state.emit({
            type: "login_complete",
            loginId: challenge.loginId,
            ok: finished.ok,
            ...(finished.ok ? {} : { reason: finished.reason }),
          }),
        );
      return done({ signedIn: false, ...login });
    },
    login_finish: async (message) => {
      const loginId = text(message["loginId"]);
      const code = text(message["code"]);
      if (loginId === undefined || code === undefined)
        return refuse("login_finish needs a loginId and the code");
      return outcome(await models.finish(loginId, code));
    },
    login_cancel: async (message) => {
      const loginId = text(message["loginId"]);
      return loginId === undefined
        ? refuse("login_cancel needs a loginId")
        : outcome(await models.cancel(loginId));
    },
    get_logout_accounts: async () => {
      const listed = await listLoginProviders(models);
      return listed.ok ? done({ accounts: accountsOf(listed.providers) }) : refuse(listed.reason);
    },
    logout: async (message) => {
      const id = text(message["credentialId"]);
      if (id === undefined) return refuse("logout needs a credentialId from get_logout_accounts");
      return outcome(await models.signOut(id));
    },
    set_model: async (message) => {
      const name = text(message["model"]);
      if (name === undefined) return refuse("set_model needs a model");
      const effort = message["effort"];
      const thinking = message["thinking"];
      if (effort !== undefined && typeof effort !== "string") return refuse("effort is a string");
      if (thinking !== undefined && thinking !== "on" && thinking !== "off")
        return refuse("thinking is on or off");
      const controls: ModelControls = {
        ...(effort === undefined ? {} : { effort }),
        ...(thinking === undefined ? {} : { thinking }),
      };
      const selected = await selectModel(
        session,
        name,
        Object.keys(controls).length === 0 ? undefined : controls,
      );
      return selected.ok ? done({ model: (await models.current()) ?? null }) : outcome(selected);
    },
    set_thinking: async (message) => {
      const thinking = message["thinking"];
      if (thinking !== "on" && thinking !== "off") return refuse("thinking is on or off");
      return withControls(({ effort: _effort, budget: _budget, ...rest }) =>
        thinking === "off" ? { thinking } : { ...rest, thinking },
      );
    },
    set_effort: async (message) => {
      const effort = text(message["effort"]);
      if (effort === undefined) return refuse("set_effort needs an effort");
      // An effort only means something while thinking is on.
      return withControls(({ thinking: _thinking, ...rest }) => ({ ...rest, effort }));
    },
    compact: async (message) => {
      if (control.compact === undefined) return refuse("this runtime cannot compact");
      const instructions = message["instructions"];
      if (instructions !== undefined && typeof instructions !== "string")
        return refuse("instructions is a string");
      return outcome(
        await control.compact({
          ...(instructions === undefined ? {} : { instructions }),
          ...(message["cancel"] === true ? { cancel: true } : {}),
          ...(message["method"] === "shake" ? { method: "shake" as const } : {}),
        }),
      );
    },
    compaction_answer: async (message) => {
      const choice = message["choice"];
      if (choice !== "once" && choice !== "decline") return refuse("choice is once or decline");
      return control.decideCompaction === undefined
        ? refuse("this runtime cannot take a compaction answer")
        : outcome(await control.decideCompaction(choice));
    },
    list_sessions: async () => {
      const sessions = (await control.library?.list()) ?? [];
      return done({
        sessions: sessions.map((entry) => ({
          id: entry.id,
          title: entry.title,
          pinned: entry.pinned,
          archived: entry.archived,
          current: entry.id === session.sessionId,
        })),
      });
    },
    new_session: async () => {
      const busy = idle();
      if (busy !== undefined) return busy;
      if (control.newSession === undefined) return refuse("this runtime cannot start sessions");
      const fresh = await control.newSession();
      return fresh.ok ? switched(fresh.sessionId) : outcome(fresh);
    },
    switch_session: async (message) => {
      const id = text(message["sessionId"]);
      if (id === undefined) return refuse("switch_session needs a sessionId");
      const busy = idle();
      if (busy !== undefined) return busy;
      const found = (await control.library?.list())?.find((entry) => entry.id === id);
      if (found === undefined) return refuse(`no session "${id}"`);
      const resumed = await control.library?.resume?.(found);
      if (resumed === undefined) return refuse("this runtime cannot switch sessions");
      return resumed.ok ? switched(resumed.sessionId) : outcome(resumed);
    },
    fork_session: async (message) => {
      const busy = idle();
      if (busy !== undefined) return busy;
      if (control.fork === undefined) return refuse("this runtime cannot fork sessions");
      const forked = await control.fork.fork({
        ...(text(message["messageId"]) === undefined
          ? {}
          : { messageId: message["messageId"] as string }),
        name: text(message["name"]) ?? "fork",
        excerptChars: 120,
      });
      return forked.ok ? switched(forked.sessionId) : outcome(forked);
    },
  };
}
