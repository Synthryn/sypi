import type { ActionRegistry } from "../../actions/registry.ts";
import type { McpContextConfig } from "../../config/domains/mcp-context.ts";
import type { McpContextSource, McpPromptCommand } from "../../runtime/mcp-context.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import { parseSlash } from "../composer/model.ts";
import { parseStringArgs, type McpContext } from "./context.ts";
import { fill } from "../../text/template.ts";

export type MappingsStatus = "loading" | "failed" | "ready";

export interface MappingsState {
  readonly status: MappingsStatus;
  readonly commands: readonly McpPromptCommand[];
  /** The profile the mappings were read for. */
  readonly owner: string | undefined;
}

const OWNER = "plugin:mcp-prompts";
const SEND = "session.send";

/** Unknown mappings must not turn a possible prompt command into model input. */
export function promptHold(
  text: string,
  status: MappingsStatus,
  labels: Pick<McpContextConfig, "holdLoading" | "holdFailed">,
  prefix: string,
): string | undefined {
  if (status === "ready" || parseSlash(text, prefix) === undefined) return undefined;
  return status === "loading" ? labels.holdLoading : labels.holdFailed;
}

/**
 * The mapped prompts of the MCP servers as slash commands. A mapping is read for the profile that
 * is active; until it is known (or when it could not be read) a slash message that no command
 * claims is held back instead of going to the model, and a resolved empty mapping holds nothing.
 */
export function createMcpPrompts(deps: {
  readonly source: McpContextSource;
  readonly context: McpContext;
  readonly actions: ActionRegistry;
  readonly config: () => McpContextConfig;
  readonly slashPrefix: () => string;
}) {
  const { source, actions } = deps;
  const state: Store<MappingsState> = createStore<MappingsState>({
    status: "loading",
    commands: [],
    owner: undefined,
  });
  let token = 0;

  const register = (commands: readonly McpPromptCommand[]): void => {
    actions.unregisterOwner(OWNER);
    for (const entry of commands) {
      const names = `${deps.config().slashPrefix}${entry.command}`;
      actions.register({
        id: `mcp.prompt.${entry.serverId}.${entry.command}`,
        title: `${entry.command} · ${fill(deps.config().promptNote, { prompt: entry.prompt })}`,
        slash: [names],
        owner: OWNER,
        run(argument) {
          const args = parseStringArgs(argument ?? "");
          if (args === undefined) return { ok: false, reason: deps.config().argumentsInvalid };
          void deps.context.runCommand(entry.serverId, entry.command, args);
          return { ok: true };
        },
      });
    }
  };

  const reload = async (): Promise<void> => {
    const mine = ++token;
    const owner = source.owner();
    state.set({ status: "loading", commands: [], owner });
    actions.unregisterOwner(OWNER);
    const result = await source.mappings();
    if (mine !== token) return;
    if (result.ok) register(result.commands);
    state.set(
      result.ok
        ? { status: "ready", commands: result.commands, owner }
        : { status: "failed", commands: [], owner },
    );
  };

  /** What the mappings are for the profile that is active now; another profile's are not trusted. */
  const status = (): MappingsStatus => {
    const now = state.get();
    if (now.owner !== source.owner()) {
      void reload();
      return "loading";
    }
    return now.status;
  };

  /** Resolves once the mappings are no longer loading (ready or failed). */
  const settled = (): Promise<void> =>
    new Promise((done) => {
      const stop = state.subscribe(() => {
        if (state.get().status === "loading") return;
        stop();
        done();
      });
      if (state.get().status !== "loading") {
        stop();
        done();
      }
    });

  /**
   * Puts the hold in front of the send action; the returned function takes it away. A possible
   * prompt command typed while the mappings load waits for them (the person's Enter is neither
   * lost nor answered with a refusal), then runs as the command it turned out to be, or goes on
   * as the message it is. Failed mappings still refuse it.
   */
  const guardSend = (): (() => void) => {
    const send = actions.get(SEND);
    if (send === undefined) return () => undefined;
    return actions.provide({
      id: SEND,
      title: send.title,
      async run(argument, context) {
        const text = argument ?? "";
        const hold = (): string | undefined =>
          deps.config().hold
            ? promptHold(text, status(), deps.config(), deps.slashPrefix())
            : undefined;
        let held = hold();
        if (held !== undefined && state.get().status === "loading") {
          await settled();
          held = hold();
          const slash = parseSlash(text, deps.slashPrefix());
          const name = slash?.name.toLowerCase();
          const command =
            held === undefined && name !== undefined
              ? actions.list().find((a) => a.slash?.some((n) => n.toLowerCase() === name))
              : undefined;
          if (command !== undefined) {
            return actions.run(command.id, slash?.argument === "" ? undefined : slash?.argument);
          }
        }
        if (held !== undefined) return { ok: false, reason: held };
        return send.run(argument, context);
      },
    });
  };

  return {
    state,
    reload,
    guardSend,
    dispose: (): void => void actions.unregisterOwner(OWNER),
  };
}
