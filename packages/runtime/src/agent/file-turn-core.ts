import { closeUnknownOutcome } from "../context/request-conversation.ts";
import { exposeToolSurface, type ToolSurface } from "../plugins/nested-tools.ts";
import type { SelectedPluginTool, SelectedModelTool } from "../plugins/tools.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
import type { McpEnvEcho } from "../mcp/env-echo.ts";
import type { CurrentMcpCatalogue, CurrentMcpCatalogueEntry } from "../mcp/tool-catalogue.ts";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { Journal, JournalScope, OpenJournal } from "../storage/journal.ts";
import type { ManagedFileToolResult } from "../tools/managed-files/types.ts";
import type { TodoToolResult } from "./run-tools.ts";
import { todoSessionKey } from "../tools/todo.ts";
import type { HarCallResult } from "../tools/har/execute.ts";
import type { WaitToolResult } from "../tools/wait.ts";
import type { AskToolResult } from "../tools/ask.ts";
import type {
  CommandToolResult,
  McpToolResult,
  PluginModelToolResult,
} from "./file-tool-prepare.ts";
export {
  COMMAND_BACKGROUND_PROPERTY,
  COMMAND_INTERACTIVE_PROPERTY,
  COMMAND_OPTION_PROPERTIES,
  withSessionTools,
} from "./session-tool-definitions.ts";
export type { SelectedModelTool } from "../plugins/tools.ts";

export type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

export function hasExactKeys(value: ControlObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function assertFileTurnIdentitySecretFree(selection: {
  readonly apiKey: string;
  readonly accountId: string;
  readonly model: string;
  readonly region?: string;
}): void {
  if (
    selection.apiKey !== "" &&
    [selection.accountId, selection.model, selection.region].some((value) =>
      reflectsSelectedCredential(value, selection.apiKey),
    )
  ) {
    throw new TypeError("provider identity must not contain credential bytes");
  }
}

export interface SelectedMcpTool {
  readonly alias: string;
  readonly publication?: "always" | "pinned" | "discovered";
  readonly discoverySearch?: true;
  /** Set on the one tool a large server is folded into: the tools behind it, and the check that lists them. */
  readonly folded?: {
    readonly members: readonly SelectedMcpTool[];
    readonly authorizeList: NonNullable<SelectedMcpTool["authorizeInvocation"]>;
  };
  readonly catalogue: Pick<CurrentMcpCatalogue<"tools">, "entries" | "invokeTool"> & {
    readonly stale?: boolean;
  };
  readonly entry: CurrentMcpCatalogueEntry<"tools">;
  readonly execution: AdmittedSubmission["execution"];
  /** The configured server's name, for consent prompts; no grant is bound to it. */
  readonly serverName?: string;
  /** The stdio server's own env values; its results never carry them. */
  readonly envEcho?: McpEnvEcho;
  readonly authorizeInvocation?: (input: {
    readonly entry: CurrentMcpCatalogueEntry<"tools">;
    readonly arguments: ControlObject;
    readonly execution: AdmittedSubmission["execution"];
    readonly scope: JournalScope;
  }) => boolean;
}

export const selectedMcpCredentials = new WeakMap<SelectedMcpTool, readonly string[]>();

export function mcpValueReflectsCredential(value: ControlValue, credential: string): boolean {
  if (credential === "") return false;
  const serialized = JSON.stringify(value);
  if (reflectsSelectedCredential(serialized, credential)) return true;
  if (serialized === undefined) return false;
  const containsCredential = (current: ControlValue): boolean => {
    if (typeof current === "string") return reflectsSelectedCredential(current, credential);
    if (Array.isArray(current)) return current.some(containsCredential);
    if (current !== null && typeof current === "object") {
      return Object.entries(current).some(
        ([key, child]) =>
          reflectsSelectedCredential(key, credential) ||
          (child !== undefined && containsCredential(child)),
      );
    }
    return false;
  };
  return containsCredential(JSON.parse(serialized) as ControlValue);
}

export function captureSelectedMcpTools(
  input: readonly SelectedMcpTool[] | undefined,
  reservedNames: readonly string[],
  knownCredentials: readonly string[],
): readonly SelectedMcpTool[] {
  const names = new Set(reservedNames);
  const credentials = Object.freeze([...knownCredentials]);
  const tools = (input ?? []).map((tool) =>
    Object.freeze({
      ...tool,
      execution: Object.freeze({ ...tool.execution }),
    }),
  );
  for (const tool of tools) {
    if (!/^[A-Za-z0-9_-]{1,64}$/u.test(tool.alias) || names.has(tool.alias))
      throw new TypeError("MCP tool alias is invalid or duplicated");
    names.add(tool.alias);
    freezeFileTurnValue(tool.entry.descriptor);
    const declaration = { alias: tool.alias, descriptor: tool.entry.descriptor };
    if (credentials.some((credential) => mcpValueReflectsCredential(declaration, credential)))
      throw new TypeError("MCP tool declaration contains a selected credential");
    selectedMcpCredentials.set(tool, credentials);
  }
  return Object.freeze(tools);
}

export function captureSelectedModelTools(
  input: readonly SelectedModelTool[] | undefined,
  reservedNames: readonly string[],
  knownCredentials: readonly string[],
): readonly SelectedModelTool[] {
  const selectedMcp = captureSelectedMcpTools(
    input?.filter((tool): tool is SelectedMcpTool => !("plugin" in tool)),
    reservedNames,
    knownCredentials,
  );
  const names = new Set([...reservedNames, ...selectedMcp.map((tool) => tool.alias)]);
  const selectedPlugins = (input ?? [])
    .filter((tool): tool is SelectedPluginTool => "plugin" in tool)
    .map((tool) => {
      if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(tool.alias) || names.has(tool.alias))
        throw new TypeError("plugin tool alias is invalid or duplicated");
      names.add(tool.alias);
      if (
        knownCredentials.some((credential) =>
          mcpValueReflectsCredential(tool.entry.descriptor, credential),
        )
      )
        throw new TypeError("plugin tool declaration contains a selected credential");
      return Object.freeze({ ...tool, execution: Object.freeze({ ...tool.execution }) });
    });
  return Object.freeze([...selectedMcp, ...selectedPlugins]);
}

export function filterCurrentModelTools(
  tools: readonly SelectedModelTool[],
): readonly SelectedModelTool[] {
  return tools.filter((tool) => tool.catalogue.entries?.some((entry) => entry === tool.entry));
}

/** Restricted MCP bindings must belong to the request that produced the call. */
export function isModelToolPublished(
  tool: SelectedModelTool,
  advertised: readonly SelectedModelTool[] | undefined,
): boolean {
  return (
    "plugin" in tool ||
    tool.publication === undefined ||
    tool.publication === "always" ||
    advertised?.some((binding) => binding.alias === tool.alias && binding.entry === tool.entry) ===
      true
  );
}

export interface FileTurnToolResult {
  readonly callId: string;
  readonly result:
    | ManagedFileToolResult
    | CommandToolResult
    | McpToolResult
    | PluginModelToolResult
    | TodoToolResult
    | HarCallResult
    | AskToolResult
    | WaitToolResult;
}

export const REVISION = /^sha256:[0-9a-f]{64}$/u;

interface ActiveTurn {
  readonly journal: Journal;
  readonly provider:
    | "responses"
    | "messages"
    | "generate-content"
    | "chat-completions"
    | "bedrock-converse"
    | "acp";
  readonly signature: readonly unknown[];
  readonly promise: Promise<unknown>;
}

interface SessionTurns {
  tail: Promise<void>;
  suspended: boolean;
  /** The turn that suspended the session, when it can still be closed (a full disk, for example). */
  unsettled?: AdmittedSubmission | undefined;
}

const activeTurns = new WeakMap<AdmittedSubmission["admission"], ActiveTurn>();
// Process-local FIFO only; cross-process ownership needs a durable admission owner.
const sessionTurns = new WeakMap<Journal, Map<string, SessionTurns>>();

export function freezeFileTurnValue<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeFileTurnValue(child);
  return Object.freeze(value);
}

function snapshotFileTurnScope(scope: JournalScope): JournalScope {
  return Object.freeze({
    identity: Object.freeze({ ...scope.identity }),
    clientId: scope.clientId,
    submissionId: scope.submissionId,
  });
}

export function sessionKey(scope: JournalScope): string {
  return todoSessionKey(scope.identity);
}

function sameSignature(left: readonly unknown[], right: readonly unknown[]): boolean {
  return (
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
  );
}

/** Whether only a tool's outcome is unknown; an uncertain model reply stays fenced. */
const endedOnTool = (turn: unknown): boolean =>
  typeof turn === "object" && turn !== null && "reason" in turn && turn.reason === "tool-outcome";

export function runSharedFileTurn<Result>(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly provider:
    | "responses"
    | "messages"
    | "generate-content"
    | "chat-completions"
    | "bedrock-converse"
    | "acp";
  readonly signature: readonly unknown[];
  readonly prepare: () => Promise<void>;
  readonly execute: (scope: JournalScope) => Promise<Result>;
  /** The run's tools, which its packages may call from inside their own tool calls while it runs. */
  readonly surface?: () => ToolSurface;
  readonly shouldSuspend: (result: Result) => boolean;
  readonly suspendedResult: () => Result;
  readonly conflictResult: (input: {
    readonly sameProvider: boolean;
    readonly previous: unknown;
  }) => Result;
}): Promise<Result> {
  const { admitted, journal, provider } = input;
  const scope = snapshotFileTurnScope(admitted.admission.scope);
  const signature = Object.freeze([...input.signature]);
  const existing = activeTurns.get(admitted.admission);
  if (existing) {
    if (
      existing.journal === journal &&
      existing.provider === provider &&
      sameSignature(existing.signature, signature)
    ) {
      return existing.promise as Promise<Result>;
    }
    return existing.promise.then((previous) =>
      input.conflictResult({ sameProvider: existing.provider === provider, previous }),
    );
  }

  let sessions = sessionTurns.get(journal);
  if (!sessions) {
    sessions = new Map();
    sessionTurns.set(journal, sessions);
  }
  const key = sessionKey(scope);
  let session = sessions.get(key);
  if (!session) {
    session = { tail: Promise.resolve(), suspended: false };
    sessions.set(key, session);
  }

  const promise =
    session.suspended && session.unsettled === undefined
      ? Promise.resolve(input.suspendedResult())
      : session.tail.then(async () => {
          if (session.unsettled && (await closeUnknownOutcome(journal, session.unsettled))) {
            session.suspended = false;
            session.unsettled = undefined;
          }
          if (session.suspended) return input.suspendedResult();
          await input.prepare();
          const release = input.surface
            ? exposeToolSurface(admitted.execution.runId, input.surface())
            : undefined;
          try {
            const turn = await input.execute(scope);
            if (!input.shouldSuspend(turn)) return turn;
            if (endedOnTool(turn)) {
              if (await closeUnknownOutcome(journal, admitted))
                return Object.freeze({ ...turn, closed: true as const });
              session.unsettled = admitted;
            }
            session.suspended = true;
            return turn;
          } finally {
            release?.();
          }
        });
  const tail = promise.then(
    () => {
      if (session.tail === tail && !session.suspended) sessions.delete(key);
      return undefined;
    },
    () => {
      session.suspended = true;
      session.unsettled = admitted;
      return undefined;
    },
  );
  session.tail = tail;
  activeTurns.set(admitted.admission, { journal, provider, signature, promise });
  return promise;
}

/**
 * The person has seen a cut-off turn and chose to go on: later turns of the session (or of every
 * session, with no identity) may run again instead of answering "cut off" until the runtime restarts.
 */
export function resumeFileTurnSessions(journal: Journal, identity?: EventHistoryIdentity): void {
  const sessions = sessionTurns.get(journal);
  if (!sessions) return;
  const only = identity === undefined ? undefined : todoSessionKey(identity);
  for (const [key, session] of sessions) {
    if (only === undefined || key === only) session.suspended = false;
  }
}

/** Inert provider encoding only; this neither selects a tool nor authorizes invocation. */
export function selectedToolDefinition(
  provider: "responses" | "messages" | "generate-content" | "bedrock-converse" | "chat-completions",
  alias: string,
  descriptor: ControlObject,
): ControlObject {
  const schema = descriptor["inputSchema"];
  const description = descriptor["description"];
  const described = typeof description === "string" ? { description } : {};
  if (provider === "responses") {
    if (schema === null || typeof schema !== "object" || Array.isArray(schema))
      throw new TypeError("MCP tool input schema must be an object");
    return { type: "function", name: alias, ...described, parameters: schema };
  }
  if (provider === "messages") return { name: alias, ...described, input_schema: schema };
  if (provider === "generate-content") {
    if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(alias))
      throw new TypeError("Generate Content MCP function name is unsupported");
    if (
      schema === null ||
      typeof schema !== "object" ||
      Array.isArray(schema) ||
      (schema as ControlObject)["type"] !== "object"
    )
      throw new TypeError("Generate Content MCP parameters must have object type");
    return { name: alias, ...described, parametersJsonSchema: schema };
  }
  if (provider === "bedrock-converse") {
    if (
      schema === null ||
      typeof schema !== "object" ||
      Array.isArray(schema) ||
      (schema as ControlObject)["type"] !== "object" ||
      (description !== undefined && (typeof description !== "string" || description.length === 0))
    )
      throw new TypeError("MCP tool declaration is unsupported by Bedrock Converse");
    return { toolSpec: { name: alias, ...described, inputSchema: { json: schema } } };
  }
  return { type: "function", function: { name: alias, ...described, parameters: schema } };
}
