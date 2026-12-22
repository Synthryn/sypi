import type { PublicParams } from "../../../../packages/protocol/src/public-session-methods.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ControlResult } from "../runtime/control.ts";
import { pluginCommands } from "./plugin-commands.ts";
import { queueFrame, subagentFrame } from "./push.ts";
import type { RpcResult, RpcState } from "./rpc.ts";

type Message = Record<string, unknown>;
type Handler = (message: Message) => Promise<RpcResult>;

const MAX_MESSAGES = 500;
export const refuse = (error: string): RpcResult => ({ ok: false, error });
export const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const outcome = (result: ControlResult): RpcResult =>
  result.ok ? { ok: true } : refuse(result.reason);
export const limitOf = (value: unknown): number =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? Math.min(value, MAX_MESSAGES)
    : 50;
/** The most messages one saved-history page carries; the runtime refuses larger pages. */
const MAX_PAGE = 8;

/**
 * The ndjson commands that reach what the runtime already offers a surface: the queue, the child
 * runs, package commands and views, the session's name, saved history pages, the user's shell and
 * the side question. Each is a thin pass-through; the runtime decides what is allowed.
 */
export function createRpcMore(
  session: RuntimeSession,
  state: RpcState,
): Readonly<Record<string, Handler>> {
  const { control, queue, subagents, pluginViews } = session;
  let sideCount = 0;
  const child = (message: Message): string | undefined => {
    const id = text(message["agentId"]);
    return id !== undefined && subagents.agents.get().some((agent) => agent.id === id)
      ? id
      : undefined;
  };

  return {
    get_queue: () => Promise.resolve({ ok: true, data: queueFrame(queue.view.get()) }),
    remove_queued_message: async (message) => {
      const id = text(message["messageId"]);
      return id === undefined
        ? refuse("remove_queued_message needs the messageId of a queued message")
        : outcome(await queue.remove(id));
    },
    get_available_commands: () =>
      Promise.resolve({
        ok: true,
        data: { commands: pluginCommands(session) },
      }),
    run_plugin_command: async (message) => {
      const name = text(message["name"]);
      const found = pluginCommands(session).find(
        (entry) =>
          entry.name === name &&
          (message["package"] === undefined || entry.package === message["package"]),
      );
      if (found === undefined || pluginViews === undefined)
        return refuse("run_plugin_command needs the name of a command from get_available_commands");
      const argument = message["text"];
      if (argument !== undefined && typeof argument !== "string") return refuse("text is a string");
      return outcome(await pluginViews.run(found.package, found.name, argument));
    },
    extension_ui_response: async (message) => {
      const deliveryId = text(message["deliveryId"]);
      const nodeId = text(message["nodeId"]);
      const shown = pluginViews?.deliveries().find((entry) => entry.deliveryId === deliveryId);
      const handle = shown?.binding?.actions.find((action) => action.nodeId === nodeId)?.handle;
      if (
        pluginViews === undefined ||
        shown === undefined ||
        shown.delivery.kind === "notification" ||
        nodeId === undefined ||
        handle === undefined ||
        handle === null
      )
        return refuse("no such control is waiting; see extension_ui_request");
      const value = message["value"] ?? { kind: "press" };
      return outcome(
        await pluginViews.action({
          target: shown.delivery.view.target,
          execution: shown.delivery.view.execution,
          scope: shown.delivery.view.scope,
          nodeId,
          ...handle,
          value,
        } as Omit<PublicParams<"client.view.action">, "attachmentId">),
      );
    },
    get_subagents: () =>
      Promise.resolve({
        ok: true,
        data: { agents: subagents.agents.get().map(subagentFrame) },
      }),
    get_subagent_messages: (message) => {
      const id = child(message);
      const agent = subagents.agents.get().find((entry) => entry.id === id);
      return Promise.resolve(
        agent === undefined
          ? refuse("no such subagent; see get_subagents")
          : {
              ok: true,
              data: {
                messages: agent.transcript.slice(-limitOf(message["limit"])).map((entry) => ({
                  id: entry.id,
                  kind: entry.kind,
                  status: entry.status,
                  text: entry.content,
                  tool: entry.tool ?? null,
                })),
              },
            },
      );
    },
    cancel_subagent: async (message) => {
      const id = child(message);
      return id === undefined
        ? refuse("no such subagent; see get_subagents")
        : outcome(await subagents.stop(id));
    },
    steer_subagent: async (message) => {
      const id = child(message);
      const note = text(message["message"]);
      if (id === undefined) return refuse("no such subagent; see get_subagents");
      if (note === undefined) return refuse("steer_subagent needs a message");
      return outcome(await subagents.steer(id, note));
    },
    revive_subagent: async (message) => {
      const id = child(message);
      return id === undefined
        ? refuse("no such subagent; see get_subagents")
        : outcome(await subagents.revive(id));
    },
    set_session_name: async (message) => {
      const name = text(message["name"]);
      if (name === undefined) return refuse("set_session_name needs a name");
      const found = (await control.library?.list())?.find(
        (entry) => entry.id === session.sessionId,
      );
      if (found === undefined || control.library === undefined)
        return refuse("this session is not in the library yet");
      const updated = await control.library.update(found, { title: name });
      return updated.ok ? { ok: true, data: { name } } : refuse(updated.reason);
    },
    get_messages_page: async (message) => {
      if (control.history === undefined) return refuse("this runtime keeps no saved history");
      const cursor = message["cursor"];
      if (cursor !== undefined && typeof cursor !== "string") return refuse("cursor is a string");
      try {
        // The caller keeps no transcript, so the first page is the newest of the whole history; an
        // anchor on what the client happens to show would make it depend on event timing.
        const page = await control.history.page(
          cursor,
          Math.min(limitOf(message["limit"]), MAX_PAGE),
          "newest",
        );
        return {
          ok: true,
          data: {
            cursor: page.cursor,
            next: page.next,
            messages: page.entries,
          },
        };
      } catch (error) {
        return refuse(error instanceof Error ? error.message : String(error));
      }
    },
    bash: async (message) => {
      const command = text(message["command"]);
      return command === undefined
        ? refuse("bash needs a command")
        : outcome(await control.shell(command, message["excludeFromContext"] !== true));
    },
    abort_bash: async () => outcome(await control.stop()),
    btw: async (message) => {
      const question = text(message["question"]);
      if (question === undefined || control.side === undefined)
        return refuse(
          question === undefined ? "btw needs a question" : "this runtime has no side questions",
        );
      sideCount += 1;
      const askId = `btw-${sideCount}`;
      // The answer takes a model request: it arrives as an event so `btw_cancel` stays possible.
      void control.side
        .ask(askId, question)
        .then((answer) => state.emit({ type: "btw_answer", askId, ...answer }));
      return { ok: true, data: { askId } };
    },
    btw_cancel: async (message) => {
      const askId = text(message["askId"]);
      return askId === undefined || control.side === undefined
        ? refuse("btw_cancel needs an askId")
        : outcome(await control.side.cancel(askId));
    },
  };
}
