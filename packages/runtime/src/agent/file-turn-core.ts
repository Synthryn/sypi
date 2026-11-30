import type { PluginHookTool } from "../../../protocol/src/plugin-hooks-contract.ts";
import { mcpHookTool } from "./mcp-hook-tool.ts";
import {
  hasRequestTransforms,
  RequestTransformRefusal,
  transformToolCall,
} from "../plugins/request-transforms.ts";
import { isReadOnlySubmission } from "../sessions/admission-ceiling.ts";
import { exposeToolSurface } from "../plugins/nested-tools.ts";
import { createToolSurface } from "./nested-surface.ts";
import type { SelectedPluginTool, SelectedModelTool } from "../plugins/tools.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";
import type { CurrentMcpCatalogue, CurrentMcpCatalogueEntry } from "../mcp/tool-catalogue.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { Journal, JournalScope, OpenJournal } from "../storage/journal.ts";
import { MAX_FILE_READ_BYTES, type FileReadRange } from "../tools/file-read.ts";
import {
  validateFileSearchQuery,
  validateFileSearchRange,
  validateFileSearchResultLimit,
} from "../tools/file-search.ts";
import { validateWorkspaceSearch, type WorkspaceSearchInput } from "../tools/workspace-search.ts";
import {
  validateManagedFileReadRange,
  validateManagedFilePath,
  validateManagedFileRelativePath,
  validateManagedFileReplacement,
  type ManagedFileToolResult,
} from "../tools/managed-files.ts";
import type { OwnedCommandCleanup } from "../commands/process-runner.ts";
import {
  BatchActivity,
  batchIntentsOf,
  cleanIntent,
  executeTodo,
  rememberBatchIntents,
  runToolsFor,
  type TodoToolResult,
} from "./run-tools.ts";
import { parseTodoArguments, todoSessionKey, type TodoArguments } from "../tools/todo.ts";
import type { HarCallResult } from "../tools/har/execute.ts";
import { builtinRedact } from "../tools/har/query.ts";
import { parseHarArguments, type HarArguments } from "../tools/har/tool.ts";
import {
  executeWait,
  parseWaitArguments,
  type WaitArguments,
  type WaitToolResult,
} from "../tools/wait.ts";
import {
  executeAsk,
  parseAskArguments,
  type AskArguments,
  type AskToolResult,
} from "../tools/ask.ts";
export { COMMAND_BACKGROUND_PROPERTY, withSessionTools } from "./session-tool-definitions.ts";
export type { SelectedModelTool } from "../plugins/tools.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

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
  readonly catalogue: Pick<CurrentMcpCatalogue<"tools">, "entries" | "invokeTool">;
  readonly entry: CurrentMcpCatalogueEntry<"tools">;
  readonly execution: AdmittedSubmission["execution"];
  readonly authorizeInvocation?: (input: {
    readonly entry: CurrentMcpCatalogueEntry<"tools">;
    readonly arguments: ControlObject;
    readonly execution: AdmittedSubmission["execution"];
    readonly scope: JournalScope;
  }) => boolean;
}

const selectedMcpCredentials = new WeakMap<SelectedMcpTool, readonly string[]>();

function mcpValueReflectsCredential(value: ControlValue, credential: string): boolean {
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

export type McpToolResult =
  | { readonly status: "completed"; readonly operation: "mcp-tool"; readonly value: ControlObject }
  | { readonly status: "denied"; readonly reason: "policy" | "stopped" }
  | { readonly status: "reconcile"; readonly reason: "outcome-unknown" | "prior-effect" };
export type PluginModelToolResult =
  | {
      readonly status: "completed";
      readonly operation: "plugin-tool";
      readonly value: ControlValue;
      readonly trust: "untrusted";
      readonly provenance: ControlValue;
    }
  | {
      readonly status: "failed";
      readonly operation: "plugin-tool";
      readonly reason: string;
      readonly trust: "untrusted";
    }
  | { readonly status: "denied"; readonly reason: "policy" | "stopped" }
  | {
      readonly status: "reconcile";
      readonly reason: "outcome-unknown";
      readonly diagnostic?: string;
    };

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

export interface CommandToolCall {
  readonly kind: "command";
  readonly callId: string;
  readonly executable: string;
  readonly argv: readonly string[];
  /** Workspace-relative directory; the runtime resolves and checks it against trusted grants. */
  readonly cwd: string;
  /** Trusted launchers only (MCP stdio servers); model tool calls never carry one. */
  readonly environment?: Readonly<Record<string, string>>;
  /**
   * Stored secret values for trusted launchers. Reviews, approvals, the journal and events only
   * ever see `NAME = [stored]`; the values reach the spawn alone and are bound by name, so
   * rotating a stored value does not need a fresh approval.
   */
  readonly secretEnvironment?: Readonly<Record<string, string>>;
  readonly why: string;
  /** Start the command as a background job and answer with its id instead of its output. */
  readonly background?: true;
}

export type CommandToolResult =
  | {
      readonly status: "completed";
      readonly operation: "command";
      readonly exitCode: number | null;
      readonly signal: NodeJS.Signals | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly stdoutRedacted: boolean;
      readonly stderrRedacted: boolean;
      readonly stdoutTransformed: boolean;
      readonly stderrTransformed: boolean;
      readonly stdoutTruncated: boolean;
      readonly stderrTruncated: boolean;
      readonly cleanup: {
        readonly status: "complete";
        readonly scope: "posix-process-group-only";
        readonly groupEmpty: true;
        readonly stdioClosed: true;
        readonly detachedDescendants: "not_certified";
        readonly signalSent: "SIGTERM" | "SIGKILL" | null;
      };
      readonly decision: {
        readonly mode: "always-ask" | "auto-approve" | "approve-all";
        readonly source: "mode" | "user" | "review";
        readonly binding: string;
        readonly actionBinding: string;
        readonly contextBinding: string;
        readonly policyBinding: string;
        readonly reviewer?: {
          readonly provider: string;
          readonly model: string;
          readonly decision: "allow" | "deny";
        };
      };
    }
  | {
      /** A background command is running; `wait` and the client's jobs panel follow it. */
      readonly status: "started";
      readonly operation: "command";
      readonly jobId: string;
      readonly startedAt: number;
      readonly decision: {
        readonly mode: "always-ask" | "auto-approve" | "approve-all";
        readonly source: "mode" | "user" | "review";
      };
    }
  | {
      readonly status: "failed";
      readonly operation: "command";
      readonly reason: "spawn-error" | "runner-rejected";
      readonly stdout: string;
      readonly stderr: string;
      readonly stdoutRedacted: boolean;
      readonly stderrRedacted: boolean;
      readonly stdoutTransformed: boolean;
      readonly stderrTransformed: boolean;
      readonly stdoutTruncated: boolean;
      readonly stderrTruncated: boolean;
      readonly cleanup: { readonly status: "not_started"; readonly scope: "none" };
      readonly decision: {
        readonly mode: "always-ask" | "auto-approve" | "approve-all";
        readonly source: "mode" | "user" | "review";
      };
    }
  | {
      readonly status: "denied";
      readonly reason: "policy" | "revoked";
    }
  | {
      readonly status: "reconcile";
      readonly operation: "command";
      readonly reason: "result-unavailable" | "prior-effect" | "outcome-unknown";
      readonly partial?: {
        readonly stdout: string;
        readonly stderr: string;
        readonly stdoutRedacted: boolean;
        readonly stderrRedacted: boolean;
        readonly stdoutTransformed: boolean;
        readonly stderrTransformed: boolean;
        readonly stdoutTruncated: boolean;
        readonly stderrTruncated: boolean;
        readonly cleanup: OwnedCommandCleanup;
      };
    };

export interface CommandToolExecutor {
  /** The wall-clock limit the executor enforces, reported on tool events. */
  readonly timeoutMs?: number;
  execute(input: {
    readonly call: CommandToolCall;
    readonly requestId: string;
    readonly signal?: AbortSignal;
  }): Promise<CommandToolResult>;
}

function capturedCommandCall(value: unknown): CommandToolCall | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (!hasExactKeys(value as ControlObject, [
      "kind",
      "callId",
      "executable",
      "argv",
      "cwd",
      "why",
    ]) &&
      !hasExactKeys(value as ControlObject, [
        "kind",
        "callId",
        "executable",
        "argv",
        "cwd",
        "why",
        "background",
      ]))
  ) {
    return undefined;
  }
  const call = value as ControlObject;
  const callId = call["callId"];
  const executable = call["executable"];
  const argv = call["argv"];
  const cwd = call["cwd"];
  const why = call["why"];
  if (
    call["kind"] !== "command" ||
    typeof callId !== "string" ||
    callId.length === 0 ||
    callId.length > 256 ||
    callId.includes("\0") ||
    typeof executable !== "string" ||
    executable.length === 0 ||
    executable.length > 8 * 1024 ||
    executable.includes("\0") ||
    !Array.isArray(argv) ||
    argv.length > 256 ||
    Reflect.ownKeys(argv).length !== argv.length + 1 ||
    argv.some(
      (argument) =>
        typeof argument !== "string" ||
        Buffer.byteLength(argument, "utf8") > 8 * 1024 ||
        argument.includes("\0"),
    ) ||
    typeof cwd !== "string" ||
    cwd.length === 0 ||
    cwd.length > 8 * 1024 ||
    cwd.includes("\0") ||
    typeof why !== "string" ||
    Buffer.byteLength(why, "utf8") > 4 * 1024 ||
    why.includes("\0") ||
    (Object.hasOwn(call, "background") && call["background"] !== true)
  ) {
    return undefined;
  }
  return Object.freeze({
    kind: "command",
    callId,
    executable,
    argv: Object.freeze([...argv]) as readonly string[],
    cwd,
    why,
    ...(call["background"] === true ? { background: true as const } : {}),
  });
}

export type FileToolCall =
  | {
      readonly kind: "mcp-tool";
      readonly callId: string;
      readonly binding: SelectedModelTool;
      readonly arguments: ControlObject;
    }
  | {
      readonly kind: "skill-resource";
      readonly callId: string;
      readonly skillId: string;
      readonly path: string;
    }
  | {
      readonly kind: "read";
      readonly callId: string;
      readonly path: string;
      readonly range?: FileReadRange;
    }
  | {
      readonly kind: "workspace-search";
      readonly input: WorkspaceSearchInput;
      readonly callId: string;
    }
  | {
      readonly kind: "search";
      readonly callId: string;
      readonly path: string;
      readonly query: string;
      readonly range: FileReadRange;
      readonly maxResults: number;
    }
  | {
      readonly kind: "edit";
      readonly callId: string;
      readonly path: string;
      readonly expectedRevision: string;
      readonly replacement: string;
    }
  | {
      readonly kind: "write";
      readonly callId: string;
      readonly path: string;
      readonly mode: "create" | "replace";
      readonly expectedRevision: string | null;
      readonly content: string;
    }
  | CommandToolCall
  | { readonly kind: "todo"; readonly callId: string; readonly args: TodoArguments }
  | { readonly kind: "har"; readonly callId: string; readonly args: HarArguments }
  | { readonly kind: "ask"; readonly callId: string; readonly args: AskArguments }
  | { readonly kind: "wait"; readonly callId: string; readonly args: WaitArguments };

export interface ProviderFileToolCall {
  readonly callId: string;
  readonly itemId: string;
  readonly name: string;
  readonly arguments: string | ControlObject;
}

export type FileToolBatch =
  | { readonly status: "valid"; readonly calls: readonly FileToolCall[] }
  | {
      readonly status: "invalid";
      readonly reason: "malformed-call" | "duplicate-call" | "unsupported-tool";
    };

export type FileToolBatchExecution =
  | { readonly status: "completed"; readonly toolResults: readonly FileTurnToolResult[] }
  /**
   * A stop ended the batch with every call settled: ran, or provably never ran and answered with
   * a no-effect refusal so the provider history stays paired.
   */
  | { readonly status: "stopped"; readonly toolResults: readonly FileTurnToolResult[] }
  | { readonly status: "reconcile"; readonly toolResults: readonly FileTurnToolResult[] };

const RESERVED_CALL_IDS = new Set([
  "__sypi_file_turn_provider_initial__",
  "__sypi_file_turn_provider_continuation__",
]);
const RESERVED_CALL_PREFIXES = [
  "__sypi_file_loop_provider_round_",
  "__sypi_bedrock_converse_file_loop_round_",
  "__sypi_messages_file_loop_round_",
  "__sypi_generate_content_file_loop_round_",
  "__sypi_chat_completions_file_loop_round_",
];
const REVISION = /^sha256:[0-9a-f]{64}$/u;

interface ActiveTurn {
  readonly journal: Journal;
  readonly provider:
    | "responses"
    | "messages"
    | "generate-content"
    | "chat-completions"
    | "bedrock-converse";
  readonly signature: readonly unknown[];
  readonly promise: Promise<unknown>;
}

interface SessionTurns {
  tail: Promise<void>;
  suspended: boolean;
}

const activeTurns = new WeakMap<AdmittedSubmission["admission"], ActiveTurn>();
// ponytail: process-local FIFO only; cross-process ownership needs a durable admission owner.
const sessionTurns = new WeakMap<Journal, Map<string, SessionTurns>>();

function isObject(value: ControlValue): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: ControlObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function argumentsObject(value: string | ControlObject): ControlObject | undefined {
  let source: string | undefined;
  try {
    source = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (source === undefined) return undefined;
  try {
    const parsed = parseControlFrame(new TextEncoder().encode(`${source}\n`)).value;
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function prepareFileToolBatch(
  calls: readonly ProviderFileToolCall[],
  completedCallIds: ReadonlySet<string> = new Set(),
  allowSearch = false,
  allowWrite = false,
  allowCommand = false,
  allowSkillResources = false,
  mcpTools: readonly SelectedModelTool[] = [],
  advertisedMcpTools?: readonly SelectedModelTool[],
): FileToolBatch {
  const ids = new Set<string>();
  const items = new Set<string>();
  const parsed: FileToolCall[] = [];
  const intents = new Map<string, string>();
  for (const call of calls) {
    if (
      call.callId.length === 0 ||
      call.callId.length > 256 ||
      call.callId.includes("\0") ||
      call.itemId.length === 0 ||
      call.itemId.length > 256 ||
      call.itemId.includes("\0")
    ) {
      return { status: "invalid", reason: "malformed-call" };
    }
    if (
      ids.has(call.callId) ||
      items.has(call.itemId) ||
      completedCallIds.has(call.callId) ||
      RESERVED_CALL_IDS.has(call.callId) ||
      RESERVED_CALL_PREFIXES.some((prefix) => call.callId.startsWith(prefix))
    ) {
      return { status: "invalid", reason: "duplicate-call" };
    }
    ids.add(call.callId);
    items.add(call.itemId);

    const argumentsValue = argumentsObject(call.arguments);
    if (!argumentsValue) return { status: "invalid", reason: "malformed-call" };
    const selected = mcpTools.filter((tool) => tool.alias === call.name);
    if (selected.length > 1) return { status: "invalid", reason: "unsupported-tool" };
    if (selected[0]) {
      if (!isModelToolPublished(selected[0], advertisedMcpTools))
        return { status: "invalid", reason: "unsupported-tool" };
      parsed.push(
        Object.freeze({
          kind: "mcp-tool",
          callId: call.callId,
          binding: selected[0],
          arguments: freezeFileTurnValue(argumentsValue),
        }),
      );
      continue;
    }
    // The optional intent is presentation only; it never reaches the validators below.
    const { intent: rawIntent, ...value } = argumentsValue;
    const intent = cleanIntent(rawIntent);
    if (intent) intents.set(call.callId, intent);
    if (call.name === "todo") {
      const args = parseTodoArguments(value);
      if ("error" in args) return { status: "invalid", reason: "malformed-call" };
      parsed.push(Object.freeze({ kind: "todo", callId: call.callId, args }));
      continue;
    }
    if (call.name === "har") {
      const args = parseHarArguments(value);
      if (!args) return { status: "invalid", reason: "malformed-call" };
      parsed.push(Object.freeze({ kind: "har", callId: call.callId, args }));
      continue;
    }
    if (call.name === "ask") {
      const args = parseAskArguments(value);
      if (!args) return { status: "invalid", reason: "malformed-call" };
      parsed.push(Object.freeze({ kind: "ask", callId: call.callId, args }));
      continue;
    }
    if (call.name === "wait") {
      if (!allowCommand) return { status: "invalid", reason: "unsupported-tool" };
      const args = parseWaitArguments(value);
      if (!args) return { status: "invalid", reason: "malformed-call" };
      parsed.push(Object.freeze({ kind: "wait", callId: call.callId, args }));
      continue;
    }
    if (call.name === "command") {
      if (!allowCommand) return { status: "invalid", reason: "unsupported-tool" };
      // Strict schemas send `background` every time (null for a foreground command); older shapes omit it.
      const { background = null, ...command } = value;
      if (
        !hasExactKeys(command, ["executable", "argv", "cwd", "why"]) ||
        (background !== null && typeof background !== "boolean")
      ) {
        return { status: "invalid", reason: "malformed-call" };
      }
      const executable = value["executable"];
      const argv = value["argv"];
      const cwd = value["cwd"];
      const why = value["why"];
      if (
        typeof executable !== "string" ||
        executable.length === 0 ||
        executable.length > 8 * 1024 ||
        executable.includes("\0") ||
        !Array.isArray(argv) ||
        argv.length > 256 ||
        argv.some(
          (argument) =>
            typeof argument !== "string" ||
            Buffer.byteLength(argument, "utf8") > 8 * 1024 ||
            argument.includes("\0"),
        ) ||
        typeof cwd !== "string" ||
        cwd.length === 0 ||
        cwd.length > 8 * 1024 ||
        cwd.includes("\0") ||
        typeof why !== "string" ||
        Buffer.byteLength(why, "utf8") > 4 * 1024 ||
        why.includes("\0")
      ) {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "command",
          callId: call.callId,
          executable,
          argv: Object.freeze([...argv]),
          cwd,
          why,
          ...(background === true ? { background: true as const } : {}),
        }),
      );
      continue;
    }
    if (call.name === "read_skill_resource") {
      if (!allowSkillResources) return { status: "invalid", reason: "unsupported-tool" };
      if (
        !hasExactKeys(value, ["skillId", "path"]) ||
        typeof value["skillId"] !== "string" ||
        value["skillId"].length === 0 ||
        value["skillId"].length > 256 ||
        typeof value["path"] !== "string"
      )
        return { status: "invalid", reason: "malformed-call" };
      try {
        validateManagedFileRelativePath(value["path"], "Skill resource path");
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "skill-resource",
          callId: call.callId,
          skillId: value["skillId"],
          path: value["path"],
        }),
      );
      continue;
    }
    if (call.name === "workspace_search") {
      if (!hasExactKeys(value, ["query", "excludes", "maxFiles", "maxBytes", "maxResults"]))
        return { status: "invalid", reason: "malformed-call" };
      const request = { ...value, callId: call.callId } as unknown as WorkspaceSearchInput;
      try {
        validateWorkspaceSearch(request);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "workspace-search",
          callId: call.callId,
          input: freezeFileTurnValue(request),
        }),
      );
      continue;
    }
    if (
      call.name !== "read" &&
      call.name !== "edit" &&
      call.name !== "search" &&
      call.name !== "write"
    ) {
      return { status: "invalid", reason: "unsupported-tool" };
    }
    const path = value["path"];
    if (typeof path !== "string") return { status: "invalid", reason: "malformed-call" };
    if (
      call.name === "read" &&
      (hasExactKeys(value, ["path"]) || hasExactKeys(value, ["path", "range"]))
    ) {
      let range: FileReadRange | undefined;
      try {
        if (Object.hasOwn(value, "range") && value["range"] !== null)
          range = validateManagedFileReadRange(value["range"]);
        validateManagedFilePath(path, "file path");
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({ kind: "read", callId: call.callId, path, ...(range ? { range } : {}) }),
      );
      continue;
    }
    if (call.name === "edit" && hasExactKeys(value, ["path", "expectedRevision", "replacement"])) {
      const expectedRevision = value["expectedRevision"];
      const replacement = value["replacement"];
      if (
        typeof expectedRevision !== "string" ||
        !REVISION.test(expectedRevision) ||
        typeof replacement !== "string"
      ) {
        return { status: "invalid", reason: "malformed-call" };
      }
      try {
        validateManagedFilePath(path, "file path");
        validateManagedFileReplacement(replacement);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "edit",
          callId: call.callId,
          path,
          expectedRevision,
          replacement,
        }),
      );
      continue;
    }
    if (call.name === "write") {
      if (!allowWrite) return { status: "invalid", reason: "unsupported-tool" };
      if (!hasExactKeys(value, ["path", "mode", "expectedRevision", "content"])) {
        return { status: "invalid", reason: "malformed-call" };
      }
      const modeValue = value["mode"];
      const expectedRevisionValue = value["expectedRevision"];
      const content = value["content"];
      let mode: "create" | "replace";
      let expectedRevision: string | null;
      if (modeValue === "create" && expectedRevisionValue === "target-absent") {
        mode = "create";
        expectedRevision = null;
      } else if (
        modeValue === "replace" &&
        typeof expectedRevisionValue === "string" &&
        REVISION.test(expectedRevisionValue)
      ) {
        mode = "replace";
        expectedRevision = expectedRevisionValue;
      } else {
        return { status: "invalid", reason: "malformed-call" };
      }
      if (typeof content !== "string") {
        return { status: "invalid", reason: "malformed-call" };
      }
      try {
        validateManagedFilePath(path, "file path");
        validateManagedFileReplacement(content);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "write",
          callId: call.callId,
          path,
          mode,
          expectedRevision,
          content,
        }),
      );
      continue;
    }
    if (call.name === "search") {
      if (!allowSearch) return { status: "invalid", reason: "unsupported-tool" };
      if (!hasExactKeys(value, ["path", "query", "range", "maxResults"])) {
        return { status: "invalid", reason: "malformed-call" };
      }
      const query = value["query"];
      const rangeValue = value["range"];
      if (
        typeof query !== "string" ||
        rangeValue === undefined ||
        !isObject(rangeValue) ||
        !hasExactKeys(rangeValue, ["offset", "length"])
      ) {
        return { status: "invalid", reason: "malformed-call" };
      }
      const offset = rangeValue["offset"];
      const length = rangeValue["length"];
      if (offset === undefined || length === undefined) {
        return { status: "invalid", reason: "malformed-call" };
      }
      let range: FileReadRange;
      let maxResults: number;
      try {
        validateManagedFilePath(path, "file path");
        validateFileSearchQuery(query);
        range = validateFileSearchRange({ offset, length });
        if (range.length > MAX_FILE_READ_BYTES) {
          throw new RangeError(`file search range must not exceed ${MAX_FILE_READ_BYTES} bytes`);
        }
        maxResults = validateFileSearchResultLimit(value["maxResults"]);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "search",
          callId: call.callId,
          path,
          query,
          range: Object.freeze(range),
          maxResults,
        }),
      );
      continue;
    }
    return { status: "invalid", reason: "malformed-call" };
  }
  rememberBatchIntents(parsed, intents);
  return { status: "valid", calls: Object.freeze(parsed) };
}

type TransformableCall = Exclude<
  FileToolCall,
  { readonly kind: "mcp-tool" | "todo" | "har" | "ask" | "wait" }
>;

function hookTool(call: TransformableCall): PluginHookTool {
  if (call.kind === "read")
    return { kind: "read", callId: call.callId, path: call.path, range: call.range ?? null };
  // Hooks see the command itself; whether it runs in the background is not theirs to read or change.
  if (call.kind === "command") {
    const { background: _background, ...rest } = call;
    return rest as PluginHookTool;
  }
  return call as PluginHookTool;
}

function fileToolCall(tool: PluginHookTool): TransformableCall {
  if (tool.kind === "read") {
    const { range, ...rest } = tool;
    return Object.freeze(range === null ? rest : { ...rest, range });
  }
  return Object.freeze(tool) as TransformableCall;
}

/** Runs a validated batch, announcing intent, start, heartbeats and finish for each call. */
export async function executeFileToolBatch(
  admitted: AdmittedSubmission,
  calls: readonly FileToolCall[],
  signal?: AbortSignal,
  commandExecutor?: CommandToolExecutor,
  requestId?: string,
  journal?: Journal,
): Promise<FileToolBatchExecution> {
  const tools = runToolsFor(journal);
  const sink = tools?.sinkFor(admitted.admission.scope);
  if (!tools || !sink)
    return runFileToolBatch(admitted, calls, [], signal, commandExecutor, requestId, journal);
  const activity = new BatchActivity(tools, admitted.admission.scope, sink);
  const given = batchIntentsOf(calls);
  for (const call of calls) activity.intent(call.callId, call, given?.get(call.callId));
  try {
    return await runFileToolBatch(
      admitted,
      calls,
      activity.results as FileTurnToolResult[],
      signal,
      commandExecutor,
      requestId,
      journal,
      activity,
    );
  } finally {
    activity.close();
  }
}

async function runFileToolBatch(
  admitted: AdmittedSubmission,
  calls: readonly FileToolCall[],
  toolResults: FileTurnToolResult[],
  signal?: AbortSignal,
  commandExecutor?: CommandToolExecutor,
  requestId?: string,
  journal?: Journal,
  activity?: BatchActivity,
): Promise<FileToolBatchExecution> {
  const batchId = calls[0]?.callId ?? "batch";
  for (const [index, original] of calls.entries()) {
    let call = original;
    if (
      call.kind !== "todo" &&
      call.kind !== "har" &&
      call.kind !== "ask" &&
      call.kind !== "wait" &&
      hasRequestTransforms(admitted, "tool.before_effect")
    ) {
      try {
        if (call.kind === "mcp-tool") {
          // Hooks may refuse an MCP or plugin call; the contract never lets them rewrite it.
          const redactor = runToolsFor(journal)?.redactor;
          await transformToolCall(
            admitted,
            batchId,
            mcpHookTool(call, (text) => {
              const safe = builtinRedact(text);
              return redactor?.text("transcript", safe) ?? safe;
            }),
            signal,
          );
        } else {
          // Authorization and approval below bind to the transformed operation.
          const transformed = fileToolCall(
            await transformToolCall(admitted, batchId, hookTool(call), signal),
          );
          call =
            original.kind === "command" &&
            original.background === true &&
            transformed.kind === "command"
              ? Object.freeze({ ...transformed, background: true as const })
              : transformed;
        }
      } catch (error) {
        if (!(error instanceof RequestTransformRefusal)) throw error;
        if (error.by) activity?.refuse(call.callId, error.by.packageId, error.by.message);
        // Nothing started, so the no-effect refusal keeps provider history paired.
        toolResults.push(
          Object.freeze({
            callId: call.callId,
            result: { status: "denied", reason: "policy" } as const,
          }),
        );
        continue;
      }
    }
    if (
      isReadOnlySubmission(admitted) &&
      call.kind !== "read" &&
      call.kind !== "search" &&
      call.kind !== "workspace-search" &&
      call.kind !== "skill-resource"
    ) {
      toolResults.push({ callId: call.callId, result: { status: "denied", reason: "policy" } });
      continue;
    }
    if (signal?.aborted) {
      // Calls that never started have no journal effect; the only result the journal accepts for
      // them is the no-effect refusal shape.
      for (const unrun of calls.slice(index)) {
        toolResults.push(Object.freeze({ callId: unrun.callId, result: notRunResult() }));
      }
      return { status: "stopped", toolResults: Object.freeze(toolResults) };
    }
    activity?.start(
      call.callId,
      call.kind === "command" ? (commandExecutor?.timeoutMs ?? null) : null,
      admitted.execution.runId,
    );
    let toolResult:
      | ManagedFileToolResult
      | CommandToolResult
      | McpToolResult
      | PluginModelToolResult
      | TodoToolResult
      | HarCallResult
      | AskToolResult
      | WaitToolResult;
    // Set as a plugin call advances: whether it is one, whether it may have run, how to record why not.
    let pluginCall = false;
    let pluginInvoked = false;
    let retainPluginFailure:
      | ((outcome: "failed" | "unknown", reason: string) => Promise<void>)
      | undefined;
    try {
      if (call.kind === "mcp-tool") {
        const binding = call.binding;
        const execution = admitted.execution;
        const authorizeInvocation = binding.authorizeInvocation;
        if ("plugin" in binding) {
          pluginCall = true;
          if (
            !journal ||
            !binding.authorizeInvocation() ||
            binding.execution.profileId !== execution.profileId ||
            binding.execution.runId !== execution.runId ||
            binding.execution.generation !== execution.generation ||
            binding.execution.configRevision !== execution.configRevision
          ) {
            toolResults.push({
              callId: call.callId,
              result: { status: "denied", reason: "policy" },
            });
            continue;
          }
          const scope = admitted.admission.scope;
          const operation = {
            kind: "plugin-tool",
            alias: binding.alias,
            binding: binding.plugin as unknown as ControlValue,
            execution: { ...execution },
            arguments: call.arguments,
          };
          const intent = await journal.recordIntent(scope, call.callId, operation);
          if (!intent.created)
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          const { effect } = intent;
          if (effect)
            retainPluginFailure = (outcome, reason) => {
              retainPluginFailure = undefined; // one original per effect
              return binding.retainFailure(effect, operation, outcome, reason);
            };
          pluginInvoked = true;
          const invocation = await binding.invoke(call.arguments, signal, call.callId);
          if (invocation.status === "completed" && intent.effect) {
            retainPluginFailure = undefined;
            await binding.retain(intent.effect, operation, invocation.output ?? null);
          }
          if (invocation.status === "unknown") {
            const diagnostic =
              invocation.reason === undefined
                ? undefined
                : failureReason(journal, invocation.reason);
            await retainPluginFailure?.("unknown", diagnostic ?? "The outcome is unknown");
            toolResults.push({
              callId: call.callId,
              result: {
                status: "reconcile",
                reason: "outcome-unknown",
                ...(diagnostic === undefined ? {} : { diagnostic }),
              },
            });
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          }
          const failure =
            invocation.status === "failed"
              ? failureReason(journal, invocation.reason ?? "")
              : undefined;
          if (failure !== undefined) await retainPluginFailure?.("failed", failure);
          const settled = await journal.recordResult(
            scope,
            call.callId,
            invocation.status === "completed"
              ? "completed"
              : failure === undefined
                ? "cancelled"
                : "failed",
          );
          // The dispatcher settles admitted work under its lease and live consent, not discovery.
          if (!settled.created)
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          toolResults.push({
            callId: call.callId,
            result:
              invocation.status === "completed"
                ? {
                    status: "completed",
                    operation: "plugin-tool",
                    value: invocation.output ?? null,
                    trust: "untrusted",
                    provenance: {
                      key: { ...binding.plugin.key },
                      version: { ...binding.plugin.package.version },
                      registrationId: binding.plugin.registrationId,
                      registrationRevision: binding.plugin.registrationRevision,
                    },
                  }
                : failure === undefined
                  ? { status: "denied", reason: "policy" }
                  : {
                      status: "failed",
                      operation: "plugin-tool",
                      reason: failure,
                      trust: "untrusted",
                    },
          });
          continue;
        }
        if (
          !journal ||
          !authorizeInvocation ||
          binding.execution.profileId !== execution.profileId ||
          binding.execution.runId !== execution.runId ||
          binding.execution.generation !== execution.generation ||
          binding.execution.configRevision !== execution.configRevision
        ) {
          toolResult = { status: "denied", reason: "policy" };
        } else {
          const scope = admitted.admission.scope;
          const operation = argumentsObject(
            JSON.stringify({
              source: binding.entry.provenance.source,
              context: binding.entry.provenance.context,
              account: binding.entry.provenance.account,
              kind: "mcp-tool",
              alias: binding.alias,
              descriptor: binding.entry.descriptor,
              version: binding.entry.provenance.version,
              generation: binding.entry.provenance.generation,
              execution: { ...execution },
              arguments: call.arguments,
            }),
          );
          if (
            !operation ||
            !["source", "context", "account"].every((key) => Object.hasOwn(operation, key))
          )
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          const receipt = await journal.recordIntent(scope, call.callId, operation);
          if (!receipt.created)
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          const invocation = await binding.catalogue.invokeTool({
            entry: binding.entry,
            arguments: call.arguments,
            ...(signal ? { signal } : {}),
            authorizeInvocation: () =>
              authorizeInvocation({
                entry: binding.entry,
                arguments: call.arguments,
                execution,
                scope,
              }),
          });
          if (invocation.status === "unknown") {
            if (invocation.diagnostic !== undefined)
              toolResults.push({
                callId: call.callId,
                result: {
                  status: "reconcile",
                  reason: "outcome-unknown",
                  diagnostic: invocation.diagnostic,
                },
              });
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          }
          const settled = await journal.recordResult(
            scope,
            call.callId,
            invocation.status === "completed" ? "completed" : "cancelled",
          );
          if (!settled.created)
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          if (invocation.status === "completed") {
            const authorization: unknown = authorizeInvocation({
              entry: binding.entry,
              arguments: call.arguments,
              execution,
              scope,
            });
            const projectable =
              authorization === true &&
              binding.catalogue.entries?.includes(binding.entry) === true &&
              !signal?.aborted;
            if (
              !projectable ||
              (selectedMcpCredentials.get(binding) ?? []).some((credential) =>
                mcpValueReflectsCredential(invocation.value, credential),
              )
            ) {
              return { status: "reconcile", toolResults: Object.freeze(toolResults) };
            }
          }
          toolResult =
            invocation.status === "completed"
              ? { status: "completed", operation: "mcp-tool", value: invocation.value }
              : { status: "denied", reason: "policy" };
        }
      } else if (call.kind === "command") {
        if (!commandExecutor || !requestId) {
          toolResult = { status: "denied", reason: "policy" };
        } else {
          const checkedCall = capturedCommandCall(call);
          if (!checkedCall) {
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          }
          toolResult = await commandExecutor.execute({
            call: checkedCall,
            requestId,
            ...(signal ? { signal } : {}),
          });
        }
      } else if (call.kind === "todo") {
        toolResult = await executeTodo({
          journal,
          scope: admitted.admission.scope,
          sessionKey: sessionKey(admitted.admission.scope),
          callId: call.callId,
          args: call.args,
          sink: runToolsFor(journal)?.sinkFor(admitted.admission.scope),
        });
      } else if (call.kind === "har") {
        toolResult = admitted.tools.har
          ? await admitted.tools.har({ callId: call.callId, args: call.args })
          : { status: "denied", reason: "policy" };
      } else if (call.kind === "ask") {
        const tools = runToolsFor(journal);
        toolResult =
          journal && tools
            ? await executeAsk({
                journal,
                scope: admitted.admission.scope,
                callId: call.callId,
                args: call.args,
                broker: tools.asks,
                sink: tools.sinkFor(admitted.admission.scope),
                originals: admitted.tools.originals,
                redact: (text) => tools.redactor.text("transcript", builtinRedact(text)),
                signal,
              })
            : { status: "denied", reason: "policy" };
      } else if (call.kind === "wait") {
        const tools = runToolsFor(journal);
        toolResult =
          journal && tools && commandExecutor
            ? await executeWait({
                journal,
                scope: admitted.admission.scope,
                sessionKey: sessionKey(admitted.admission.scope),
                callId: call.callId,
                args: call.args,
                jobs: tools.jobs,
                originals: admitted.tools.originals,
                redact: (text) => tools.redactor.text("transcript", builtinRedact(text)),
                signal,
              })
            : { status: "denied", reason: "policy" };
      } else if (call.kind === "skill-resource") {
        toolResult = admitted.skillResources
          ? await admitted.skillResources.read({
              callId: call.callId,
              skillId: call.skillId,
              path: call.path,
            })
          : { status: "denied", reason: "policy" };
      } else if (call.kind === "read") {
        toolResult = await admitted.tools.read({
          callId: call.callId,
          path: call.path,
          ...(call.range ? { range: call.range } : {}),
        });
      } else if (call.kind === "workspace-search") {
        toolResult = await admitted.tools.workspaceSearch(call.input, signal);
      } else if (call.kind === "search") {
        toolResult = await admitted.tools.search({
          callId: call.callId,
          path: call.path,
          query: call.query,
          range: call.range,
          maxResults: call.maxResults,
        });
      } else if (call.kind === "edit") {
        toolResult = await admitted.tools.edit({
          callId: call.callId,
          path: call.path,
          expectedRevision: call.expectedRevision,
          replacement: call.replacement,
        });
      } else {
        const write = admitted.tools.write;
        toolResult = write
          ? await write({
              callId: call.callId,
              path: call.path,
              mode: call.mode,
              expectedRevision: call.expectedRevision,
              content: call.content,
            })
          : { status: "denied", reason: "policy" };
      }
    } catch (error) {
      if (pluginCall) {
        const reason = failureReason(journal, error);
        // Only a call that was handed to the plugin may have run; anything earlier provably did not.
        await retainPluginFailure?.(pluginInvoked ? "unknown" : "failed", reason);
        if (pluginInvoked) {
          toolResults.push({
            callId: call.callId,
            result: { status: "reconcile", reason: "outcome-unknown", diagnostic: reason },
          });
          return { status: "reconcile", toolResults: Object.freeze(toolResults) };
        }
        try {
          await journal?.recordResult(admitted.admission.scope, call.callId, "failed");
        } catch {
          // Without a recorded intent there is nothing to settle.
        }
        toolResults.push({
          callId: call.callId,
          result: { status: "failed", operation: "plugin-tool", reason, trust: "untrusted" },
        });
        continue;
      }
      return { status: "reconcile", toolResults: Object.freeze(toolResults) };
    }
    if (
      toolResult.status === "reconcile" &&
      signal?.aborted &&
      journal &&
      (await effectCancelled(journal, admitted.admission.scope, call.callId))
    ) {
      // The stop cancelled this call before it ran (for example at its approval prompt).
      toolResult = notRunResult();
    }
    toolResults.push(Object.freeze({ callId: call.callId, result: toolResult }));
    if (toolResult.status === "reconcile") {
      return { status: "reconcile", toolResults: Object.freeze(toolResults) };
    }
  }
  return { status: "completed", toolResults: Object.freeze(toolResults) };
}

function failureReason(journal: Journal | undefined, cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const redacted = builtinRedact(raw);
  const text = runToolsFor(journal)?.redactor.text("transcript", redacted) ?? redacted;
  return text.trim().slice(0, 300) || "The tool call failed";
}

function notRunResult(): McpToolResult {
  /** Not run because the user stopped the task; distinct from a policy denial. */
  return Object.freeze({ status: "denied", reason: "stopped" });
}

async function effectCancelled(
  journal: Journal,
  scope: JournalScope,
  callId: string,
): Promise<boolean> {
  try {
    const submission = await journal.readSubmission(scope);
    return (
      submission?.effects.some(
        (effect) => effect.effectId === callId && effect.outcome === "cancelled",
      ) === true
    );
  } catch {
    return false;
  }
}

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

function sessionKey(scope: JournalScope): string {
  return todoSessionKey(scope.identity);
}

function sameSignature(left: readonly unknown[], right: readonly unknown[]): boolean {
  return (
    left.length === right.length && left.every((value, index) => Object.is(value, right[index]))
  );
}

export function runSharedFileTurn<Result>(input: {
  readonly admitted: AdmittedSubmission;
  readonly journal: OpenJournal;
  readonly provider:
    | "responses"
    | "messages"
    | "generate-content"
    | "chat-completions"
    | "bedrock-converse";
  readonly signature: readonly unknown[];
  readonly prepare: () => Promise<void>;
  readonly execute: (scope: JournalScope) => Promise<Result>;
  /** The run's tools, which its packages may call from inside their own tool calls while it runs. */
  readonly tools?: {
    readonly mcpTools: readonly SelectedModelTool[];
    readonly commandExecutor: CommandToolExecutor | undefined;
  };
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

  const promise = session.suspended
    ? Promise.resolve(input.suspendedResult())
    : session.tail.then(async () => {
        if (session.suspended) return input.suspendedResult();
        await input.prepare();
        const release = input.tools
          ? exposeToolSurface(
              admitted.execution.runId,
              createToolSurface({ admitted, journal, ...input.tools }),
            )
          : undefined;
        try {
          const turn = await input.execute(scope);
          if (input.shouldSuspend(turn)) session.suspended = true;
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
      return undefined;
    },
  );
  session.tail = tail;
  activeTurns.set(admitted.admission, { journal, provider, signature, promise });
  return promise;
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
