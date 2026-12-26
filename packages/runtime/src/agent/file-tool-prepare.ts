import { CREDENTIAL_ECHO_EFFECT } from "../storage/conversation.ts";
import type { SelectedModelTool } from "../plugins/tools.ts";
import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import { MAX_FILE_READ_BYTES, type FileReadRange } from "../tools/file-read.ts";
import {
  validateFileSearchQuery,
  validateFileSearchRange,
  validateFileSearchResultLimit,
} from "../tools/file-search.ts";
import { globLimits, validateGlob, type GlobInput } from "../tools/glob.ts";
import {
  searchDefaults,
  validateWorkspaceSearch,
  type WorkspaceSearchInput,
} from "../tools/workspace-search.ts";
import {
  validateManagedFileReadRange,
  validateManagedFilePath,
  validateManagedFileRelativePath,
  validateManagedFileReplacement,
} from "../tools/managed-files/identity.ts";
import type { OwnedCommandCleanup } from "../commands/process-runner.ts";
import { cleanIntent, rememberBatchIntents } from "./run-tools.ts";
import { parseTodoArguments, type TodoArguments } from "../tools/todo.ts";
import { parseHarArguments, type HarArguments } from "../tools/har/tool.ts";
import { parseWaitArguments, type WaitArguments } from "../tools/wait.ts";
import { parseAskArguments, type AskArguments } from "../tools/ask.ts";
import {
  type FileTurnToolResult,
  REVISION,
  freezeFileTurnValue,
  isModelToolPublished,
  hasExactKeys,
} from "./file-turn-core.ts";
import { isObject } from "./session-tool-definitions.ts";

/** A path starting with @ is a meta address (read, search, write and edit take one): the runtime resolves it, or refuses it with its reason. */
function validateToolPath(path: string): void {
  if (path.startsWith("@") && path.length <= 4096 && !path.includes("\0")) return;
  validateManagedFilePath(path, "file path");
}

export type McpToolResult =
  | {
      readonly status: "completed";
      readonly operation: "mcp-tool";
      readonly value: ControlObject;
      readonly notice?: string;
    }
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
  /** With `background`: open the job's stdin so `@jobs/<id>/stdin` reaches it. */
  readonly interactive?: true;
  /** Foreground only: seconds before the command is stopped, lowered to the configured ceiling. */
  readonly timeoutSeconds?: number;
  /** Overrides the non-interactive environment setting for this command. */
  readonly nonInteractive?: boolean;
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
      /** Set when the command did not simply exit: how it ended. Its output is the output so far. */
      readonly note?: string;
      readonly cleanup: Exclude<OwnedCommandCleanup, { readonly status: "not_started" }>;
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
      readonly reason: "policy" | "revoked" | "approval" | "stopped";
      /** Why, in words the model can act on (an address the command named could not be used). */
      readonly detail?: string;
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
        readonly note?: string;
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
  /**
   * Asks whether something a provider's own agent is about to do itself may happen, under the same
   * approval mode as a command of the model. Nothing is run or journaled here; only the decision.
   */
  readonly decide?: (input: {
    readonly call: CommandToolCall;
    readonly requestId: string;
    readonly signal?: AbortSignal;
    /** Why no mode or remembered grant may settle this one; it completes the critical-command notice. */
    readonly personMustDecide?: string;
  }) => Promise<boolean>;
}

export function capturedCommandCall(value: unknown): CommandToolCall | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const base = ["kind", "callId", "executable", "argv", "cwd", "why"];
  const optional = [
    "background",
    "interactive",
    "timeoutSeconds",
    "nonInteractive",
    "secretEnvironment",
  ];
  const given = Object.keys(value);
  if (
    !hasExactKeys(
      value as ControlObject,
      given.filter((key) => base.includes(key) || optional.includes(key)),
    ) ||
    !base.every((key) => given.includes(key)) ||
    (given.includes("interactive") && !given.includes("background"))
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
    (Object.hasOwn(call, "background") && call["background"] !== true) ||
    (Object.hasOwn(call, "interactive") && call["interactive"] !== true) ||
    (Object.hasOwn(call, "timeoutSeconds") && !validTimeout(call["timeoutSeconds"])) ||
    (Object.hasOwn(call, "nonInteractive") && typeof call["nonInteractive"] !== "boolean") ||
    (Object.hasOwn(call, "secretEnvironment") &&
      !validSecretEnvironment(call["secretEnvironment"])) ||
    (call["background"] === true && Object.hasOwn(call, "timeoutSeconds"))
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
    ...(call["interactive"] === true ? { interactive: true as const } : {}),
    ...(typeof call["timeoutSeconds"] === "number"
      ? { timeoutSeconds: call["timeoutSeconds"] }
      : {}),
    ...(typeof call["nonInteractive"] === "boolean"
      ? { nonInteractive: call["nonInteractive"] }
      : {}),
    ...(Object.hasOwn(call, "secretEnvironment")
      ? { secretEnvironment: Object.freeze({ ...(call["secretEnvironment"] as object) }) }
      : {}),
  });
}

const validSecretEnvironment = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.entries(value).every(
    ([name, text]) =>
      /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(name) &&
      typeof text === "string" &&
      text.length > 0 &&
      !text.includes("\0"),
  );

/** A per-call limit is any positive whole number of seconds; the executor lowers it to the ceiling. */
const validTimeout = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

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
  | { readonly kind: "glob"; readonly input: GlobInput; readonly callId: string }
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

interface ProviderFileToolCall {
  readonly callId: string;
  readonly itemId: string;
  readonly name: string;
  readonly arguments: string | ControlObject;
  readonly unreadable?: true | undefined;
}

type FileToolBatch =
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
  CREDENTIAL_ECHO_EFFECT,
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
export function argumentsObject(value: string | ControlObject): ControlObject | undefined {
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

const flag = (field: ControlValue): boolean => field === null || typeof field === "boolean";
const count = (field: ControlValue): boolean =>
  field === null || (typeof field === "number" && Number.isSafeInteger(field) && field >= 0);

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
    if (!argumentsValue || call.unreadable) return { status: "invalid", reason: "malformed-call" };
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
      const {
        background = null,
        interactive = null,
        timeoutSeconds = null,
        nonInteractive = null,
        ...command
      } = value;
      if (
        !hasExactKeys(command, ["executable", "argv", "cwd", "why"]) ||
        (background !== null && typeof background !== "boolean") ||
        (interactive !== null && typeof interactive !== "boolean") ||
        (timeoutSeconds !== null && !validTimeout(timeoutSeconds)) ||
        (nonInteractive !== null && typeof nonInteractive !== "boolean")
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
          // Only a background job has a stdin to keep open.
          ...(background === true && interactive === true ? { interactive: true as const } : {}),
          // A background job runs under the job deadline, not a per-call limit.
          ...(background !== true && timeoutSeconds !== null ? { timeoutSeconds } : {}),
          ...(nonInteractive !== null ? { nonInteractive } : {}),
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
      // Strict schemas send every new field (null when unused); the legacy shape omits them.
      const {
        regex = null,
        caseInsensitive = null,
        contextBefore = null,
        contextAfter = null,
        gitignore = null,
        offset = null,
        path = null,
        resumeAfter = null,
        ...legacy
      } = value;
      if (
        !hasExactKeys(legacy, ["query", "excludes", "maxFiles", "maxBytes", "maxResults"]) ||
        !flag(regex) ||
        !flag(caseInsensitive) ||
        !flag(gitignore) ||
        !count(contextBefore) ||
        !count(contextAfter) ||
        !count(offset) ||
        !(path === null || typeof path === "string") ||
        !(resumeAfter === null || typeof resumeAfter === "string")
      )
        return { status: "invalid", reason: "malformed-call" };
      // "./" and a trailing slash are how a model often writes a folder.
      const folder = path?.replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
      const request = {
        ...legacy,
        callId: call.callId,
        ...(folder && folder !== "." ? { path: folder } : {}),
        ...(resumeAfter ? { resumeAfter } : {}),
        ...(regex === true ? { regex: true } : {}),
        ...(caseInsensitive === true ? { caseInsensitive: true } : {}),
        ...(typeof contextBefore === "number" && contextBefore > 0
          ? { before: contextBefore }
          : {}),
        ...(typeof contextAfter === "number" && contextAfter > 0 ? { after: contextAfter } : {}),
        ...((gitignore ?? searchDefaults().gitignore) ? { gitignore: true } : {}),
        ...(typeof offset === "number" && offset > 0 ? { skip: offset } : {}),
      };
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
    if (call.name === "glob") {
      const { hidden = null, gitignore = null, limit = null, ...rest } = value;
      const { maxResults } = globLimits();
      const request = {
        callId: call.callId,
        pattern: rest["pattern"],
        hidden: hidden === true,
        gitignore: gitignore ?? searchDefaults().gitignore,
        limit: Math.min(typeof limit === "number" ? limit : maxResults, maxResults),
      };
      try {
        if (
          !hasExactKeys(rest, ["pattern"]) ||
          (hidden !== null && typeof hidden !== "boolean") ||
          (gitignore !== null && typeof gitignore !== "boolean") ||
          (limit !== null && typeof limit !== "number")
        )
          throw new TypeError("invalid glob arguments");
        validateGlob(request);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({ kind: "glob", callId: call.callId, input: Object.freeze(request) }),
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
        // "." is the workspace itself: only a directory read takes it.
        if (path !== ".") validateToolPath(path);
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
        validateToolPath(path);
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
        validateToolPath(path);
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
        validateToolPath(path);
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
