import type { ActionRegistry } from "../../actions/registry.ts";
import type { McpContextConfig } from "../../config/domains/mcp-context.ts";
import type { McpContextSource, McpPromptCommand } from "../../runtime/mcp-context.ts";
import { createStore, type Store } from "../../state/store.ts";
import { parseSlash } from "../composer/model.ts";
import { fill } from "../extensions/kit.tsx";
import { parseStringArgs, type McpContext } from "./context.ts";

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

  /** Puts the hold in front of the send action; the returned function takes it away. */
  const guardSend = (): (() => void) => {
    const send = actions.get(SEND);
    if (send === undefined) return () => undefined;
    return actions.provide({
      id: SEND,
      title: send.title,
      run(argument, context) {
        const text = argument ?? "";
        const held = deps.config().hold
          ? promptHold(text, status(), deps.config(), deps.slashPrefix())
          : undefined;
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
