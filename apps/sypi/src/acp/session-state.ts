import { mcpCapabilities, type McpPassthrough } from "./mcp.ts";
import { INVALID_PARAMS, RpcError } from "../../../../packages/runtime/src/acp/rpc.ts";
import { isRecord } from "../../../../packages/protocol/src/value-guards.ts";
import { listLoginProviders, signInKey } from "../runtime/login-core.ts";
import { inputOf, kindOf } from "./mapping.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

const PAGE = 50;
const REPLAY = 200;

const text = (value: string) => ({ type: "text", text: value });
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** Id of the package providing `/plan`, when one is eligible. */
export const planCommand = (session: RuntimeSession): string | undefined =>
  session.pluginViews
    ?.records()
    .find(
      (record) =>
        record.state === "eligible" &&
        record.descriptor.kind === "command" &&
        record.descriptor.name === "plan",
    )?.package.id;

async function configOptions(session: RuntimeSession): Promise<Record<string, unknown>[]> {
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

function isWorkspace(cwd: string, workspace: string): boolean {
  try {
    return realPath(cwd) === workspace;
  } catch {
    return false;
  }
}

const chunk = (role: "user" | "assistant", value: string) => ({
  sessionUpdate: role === "user" ? "user_message_chunk" : "agent_message_chunk",
  content: text(value),
});

/**
 * The whole saved session, oldest first, one turn's updates at a time so a long one is never held
 * whole. The runtime saves no order between a turn's reply and its calls, and no call output: the
 * finished calls go between the prompt and the reply.
 */
export async function* replayOf(
  session: RuntimeSession,
  id: string,
): AsyncGenerator<Record<string, unknown>> {
  const recorded = session.control.library?.recorded;
  if (recorded === undefined) return;
  if (recorded.turns === undefined) {
    for (const { role, text: said } of await recorded.recent(id, REPLAY)) yield chunk(role, said);
    return;
  }
  let call = 0;
  for (const turn of await recorded.turns(id)) {
    const read = await recorded.messages(id, turn.submissionId);
    const messages = read.ok ? read.messages : [];
    for (const { role, text: said } of messages) if (role === "user") yield chunk(role, said);
    for (const { tool, input } of turn.tools) {
      yield {
        sessionUpdate: "tool_call",
        toolCallId: `replay-${++call}`,
        title: tool,
        kind: kindOf(tool),
        status: "completed",
        rawInput: inputOf(input),
      };
    }
    // A step that only called a tool saves a reply with no text.
    let unended = false;
    for (const { role, text: said } of messages) {
      if (role === "user" || said === "") continue;
      yield chunk(role, unended ? `\n${said}` : said);
      unended = !said.endsWith("\n");
    }
  }
}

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
 * Only device-code sign-ins, since ACP cannot carry a pasted code; the terminal method covers
 * every provider.
 */
async function authMethodsOf(
  session: RuntimeSession,
  terminal: boolean,
): Promise<Record<string, unknown>[]> {
  const listed = await listLoginProviders(session.models);
  const providers = listed.ok
    ? listed.providers
        .filter((p) => p.refusal === undefined && p.flow === "device-code")
        .map((p) => ({ id: signInKey(p), name: `Sign in to ${p.label}` }))
    : [];
  return terminal ? [...providers, TERMINAL_LOGIN] : providers;
}

export const TERMINAL_LOGIN_ID = "terminal-login";
const TERMINAL_LOGIN = {
  id: TERMINAL_LOGIN_ID,
  name: "Sign in with the terminal",
  description: "Opens `sypi --login` in the editor's terminal.",
  type: "terminal",
  args: ["--login"],
};

export async function initializeResult(
  session: RuntimeSession,
  version: string,
  mcp: McpPassthrough,
  terminalLogin: boolean,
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
    authMethods: await authMethodsOf(session, terminalLogin),
  };
}

export function editorCapabilities(params: Record<string, unknown>): {
  reads: boolean;
  writes: boolean;
  terminalLogin: boolean;
} {
  const caps = params["clientCapabilities"];
  const fs = isRecord(caps) ? caps["fs"] : undefined;
  const auth = isRecord(caps) ? caps["auth"] : undefined;
  return {
    terminalLogin: isRecord(auth) && auth["terminal"] === true,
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
