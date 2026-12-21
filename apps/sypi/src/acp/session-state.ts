import { mcpCapabilities, type McpPassthrough } from "./mcp.ts";
import { realpathSync } from "node:fs";
import { INVALID_PARAMS, RpcError } from "../../../../packages/runtime/src/acp/rpc.ts";
import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import { listLoginProviders, providerKey } from "../runtime/login-core.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";

const PAGE = 50;
const REPLAY = 200;

const text = (value: string) => ({ type: "text", text: value });
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** The package that provides the `/plan` command, when plan mode is installed and eligible. */
export const planCommand = (session: RuntimeSession): string | undefined =>
  session.pluginViews
    ?.records()
    .find(
      (record) =>
        record.state === "eligible" &&
        record.descriptor.kind === "command" &&
        record.descriptor.name === "plan",
    )?.package.id;

/** The model and reasoning effort the session can be set to, as ACP config options. */
export async function configOptions(session: RuntimeSession): Promise<Record<string, unknown>[]> {
  const { models } = session;
  const listing = await models.models();
  if (!listing.ok || listing.models.length === 0) return [];
  const found: Record<string, unknown>[] = [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: listing.current ?? "",
      options: listing.models.map((entry) => ({
        value: entry.key,
        name: entry.name,
        description: entry.providerLabel,
      })),
    },
  ];
  const entry = listing.models.find((candidate) => candidate.key === listing.current);
  if (entry !== undefined && entry.efforts.length > 0) {
    const controls = await models.controls();
    found.push({
      id: "effort",
      name: "Reasoning effort",
      category: "thought_level",
      type: "select",
      currentValue: controls?.effort ?? entry.efforts[0],
      options: entry.efforts.map((effort) => ({ value: effort, name: effort })),
    });
  }
  return found;
}

/** What `session/new`, `load`, `resume` and `fork` answer with besides the id: options, and modes when plan mode exists. */
export async function sessionState(
  session: RuntimeSession,
  mode: "agent" | "plan",
): Promise<Record<string, unknown>> {
  return {
    configOptions: await configOptions(session),
    ...(planCommand(session) === undefined
      ? {}
      : {
          modes: {
            currentModeId: mode,
            availableModes: [
              { id: "agent", name: "Agent", description: "Works through the task with its tools." },
              { id: "plan", name: "Plan", description: "Drafts a plan for you to approve first." },
            ],
          },
        }),
  };
}

/** Whether `cwd` is the directory the server works in. */
export function isWorkspace(cwd: string, workspace: string): boolean {
  try {
    return realpathSync(cwd) === workspace;
  } catch {
    return false;
  }
}

/** The saved messages of a session as the updates that replay it, oldest first. */
export async function replayOf(
  session: RuntimeSession,
  id: string,
): Promise<Record<string, unknown>[]> {
  const recent = (await session.control.library?.recorded?.recent(id, REPLAY)) ?? [];
  return recent.map((message) => ({
    sessionUpdate: message.role === "user" ? "user_message_chunk" : "agent_message_chunk",
    content: text(message.text),
  }));
}

/** One page of `session/list`: the sessions that are not archived, newest first. */
export async function listPage(
  session: RuntimeSession,
  workspace: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const cwd = str(params["cwd"]);
  if (cwd !== undefined && !isWorkspace(cwd, workspace)) return { sessions: [] };
  const all = ((await session.control.library?.list()) ?? [])
    .filter((entry) => !entry.archived)
    .toSorted((a, b) => (BigInt(b.sequence) > BigInt(a.sequence) ? 1 : -1));
  const start = Number(str(params["cursor"]) ?? 0);
  const from = Number.isInteger(start) && start > 0 ? start : 0;
  return {
    sessions: all
      .slice(from, from + PAGE)
      .map((entry) => ({ sessionId: entry.id, cwd: workspace, title: entry.title })),
    ...(from + PAGE < all.length ? { nextCursor: String(from + PAGE) } : {}),
  };
}

/**
 * One ACP auth method per provider that signs in by device code (a browser round trip needs a pasted
 * code ACP cannot carry); the id is the provider key. The last choice runs `sypi --login` in the
 * editor's terminal, which can take any provider.
 */
async function authMethodsOf(session: RuntimeSession): Promise<Record<string, unknown>[]> {
  const listed = await listLoginProviders(session.models);
  const providers = listed.ok
    ? listed.providers
        .filter((p) => p.refusal === undefined && p.flow === "device-code")
        .map((p) => ({ id: providerKey(p), name: `Sign in to ${p.label}` }))
    : [];
  return [...providers, TERMINAL_LOGIN];
}

/** The terminal auth method: the editor runs the agent with `--login` in its own terminal. */
export const TERMINAL_LOGIN_ID = "terminal-login";
const TERMINAL_LOGIN = {
  id: TERMINAL_LOGIN_ID,
  name: "Sign in with the terminal",
  description: "Opens `sypi --login` in the editor's terminal.",
  type: "terminal",
  args: ["--login"],
};

/** The `initialize` answer: protocol version 1, what SyPi takes in prompts and which session methods it has. */
export async function initializeResult(
  session: RuntimeSession,
  version: string,
  mcp: McpPassthrough,
): Promise<Record<string, unknown>> {
  const listing = await session.models.models();
  return {
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: {
        image: listing.ok && listing.models.some((entry) => entry.vision !== false),
        audio: false,
        embeddedContext: true,
      },
      mcpCapabilities: mcpCapabilities(mcp),
      sessionCapabilities: { list: {}, resume: {}, fork: {}, close: {} },
    },
    agentInfo: { name: "sypi", title: "SyPi", version },
    authMethods: await authMethodsOf(session),
  };
}

/** Which file methods the editor offered in `initialize`. */
export function editorCapabilities(params: Record<string, unknown>): {
  reads: boolean;
  writes: boolean;
} {
  const caps = params["clientCapabilities"];
  const fs = isRecord(caps) ? caps["fs"] : undefined;
  return {
    reads: isRecord(fs) && fs["readTextFile"] === true,
    writes: isRecord(fs) && fs["writeTextFile"] === true,
  };
}

/** Turns plan mode on or off through the plan command of `pkg`; the refusal, or `undefined` when it ran. */
export async function switchPlan(
  session: RuntimeSession,
  pkg: string,
  mode: "agent" | "plan",
): Promise<string | undefined> {
  const ran = await session.pluginViews?.run(pkg, "plan", mode === "plan" ? undefined : "off");
  if (ran?.ok === true) return undefined;
  return ran === undefined ? "plan mode is unavailable" : ran.reason;
}

/** Refuses a `cwd` that is not an absolute path inside this server's workspace. */
export function checkCwd(params: Record<string, unknown>, workspace: string): void {
  const cwd = str(params["cwd"]);
  if (cwd === undefined || !cwd.startsWith("/"))
    throw new RpcError(INVALID_PARAMS, "cwd must be an absolute path");
  if (!isWorkspace(cwd, workspace))
    throw new RpcError(
      INVALID_PARAMS,
      `this server works in ${workspace}; start one for ${cwd} with sypi --acp --workspace`,
    );
}

/** Sets the model or the effort through the session command `command`; the refreshed options. */
export async function setConfigOption(
  session: RuntimeSession,
  command: (name: string, message: Record<string, unknown>) => Promise<unknown>,
  update: (sessionId: string, body: Record<string, unknown>) => void,
  sessionId: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const { configId, value } = params;
  if (typeof value !== "string" || value === "")
    throw new RpcError(INVALID_PARAMS, "value is required");
  if (configId === "model") await command("set_model", { model: value });
  else if (configId === "effort") await command("set_effort", { effort: value });
  else throw new RpcError(INVALID_PARAMS, `unknown option "${String(configId)}"`);
  const configs = await configOptions(session);
  update(sessionId, { sessionUpdate: "config_option_update", configOptions: configs });
  return configs;
}
