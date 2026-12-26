import {
  isPluginHostHandler,
  isPluginHostJson,
  isPluginHostId,
  isPluginHostPackage,
  isPluginHostRevision,
  isPluginHostScope,
} from "./plugin-host-guards.ts";
import { commandKeys, keys, list, object, text } from "./plugin-hook-guards.ts";
import { integer } from "./plugin-contribution-guards.ts";
import * as watch from "./plugin-stream-watch.ts";
import { isPluginMessageCollapses, type PluginMessageCollapse } from "./plugin-message-collapse.ts";
import {
  type PluginHostHandler,
  type PluginHostId,
  type PluginHostJson,
  type PluginHostPackage,
  type PluginHostRevision,
  type PluginHostScope,
} from "./plugin-host-contract.ts";

/** Longest JSON text of an MCP/plugin call's arguments a hook is given; longer ones are withheld. */
export const MAX_HOOK_ARGUMENT_CHARS = 8192;
export type PluginObserverPhase =
  | "session.opened"
  | "session.attached"
  | "session.detached"
  | "session.closed"
  | "run.admitted"
  | "run.started"
  | "run.stopped"
  | "run.settled"
  | "approval.waiting"
  | "approval.resolved"
  | "compaction.waiting"
  | "child.starting"
  | "child.finished"
  | "child.failed"
  | "run.blocked"
  | "message.admitted"
  | "message.committed"
  | "model.requested"
  | "model.completed"
  | "model.usage"
  | "tool.completed"
  | "tool.failed"
  | "tool.finished"
  | "config.changed"
  | "project.changed"
  | "workflow.started"
  | "workflow.stopped"
  | "workflow.completed"
  | "plugin.activated"
  | "plugin.deactivated";
export type PluginTransformPhase =
  | "message.before_request"
  | "model.before_request"
  | "tool.before_effect"
  | "tool.after_result";
export type PluginHookPhase =
  | PluginTransformPhase
  | "run.before_settle"
  | "stream.watch"
  | PluginObserverPhase;

const observerPhases: ReadonlySet<string> = new Set([
  "session.opened",
  "approval.waiting",
  "approval.resolved",
  "compaction.waiting",
  "child.starting",
  "child.finished",
  "child.failed",
  "run.blocked",
  "session.attached",
  "session.detached",
  "session.closed",
  "run.admitted",
  "run.started",
  "run.stopped",
  "run.settled",
  "message.admitted",
  "message.committed",
  "model.requested",
  "model.completed",
  "model.usage",
  "tool.completed",
  "tool.failed",
  "tool.finished",
  "config.changed",
  "project.changed",
  "workflow.started",
  "workflow.stopped",
  "workflow.completed",
  "plugin.activated",
  "plugin.deactivated",
]);

export function isPluginObserverPhase(value: unknown): value is PluginObserverPhase {
  return typeof value === "string" && observerPhases.has(value);
}
export function isPluginHookPhase(value: unknown): value is PluginHookPhase {
  return (
    isPluginObserverPhase(value) ||
    value === "message.before_request" ||
    value === "model.before_request" ||
    value === "tool.before_effect" ||
    value === "tool.after_result" ||
    value === "run.before_settle" ||
    value === "stream.watch"
  );
}

export interface PluginTextMessage {
  readonly id: PluginHostId;
  readonly role: "user" | "assistant";
  readonly text: string;
}
/**
 * One bounded piece of request text offered to a `message.before_request` hook that declared
 * `includeResults`: a tool result string, or the text of a message cut to fit the hook's limits.
 * Pieces of one text arrive in order, in the same or later calls, and are joined again after.
 */
export interface PluginTextPiece {
  readonly id: PluginHostId;
  readonly text: string;
}
export interface PluginTextRange {
  readonly offset: number;
  readonly length: number;
}
export type PluginHookTool =
  | {
      readonly kind: "command";
      readonly callId: PluginHostId;
      readonly executable: string;
      readonly argv: readonly string[];
      readonly cwd: string;
      readonly why: string;
      readonly secretEnvironment?: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "read";
      readonly callId: PluginHostId;
      readonly path: string;
      readonly range: PluginTextRange | null;
    }
  | {
      readonly kind: "search";
      readonly callId: PluginHostId;
      readonly path: string;
      readonly query: string;
      readonly range: PluginTextRange;
      readonly maxResults: number;
    }
  | {
      readonly kind: "workspace-search";
      readonly callId: PluginHostId;
      readonly input: {
        readonly callId: PluginHostId;
        readonly query: string;
        readonly excludes: readonly string[];
        readonly maxFiles: number;
        readonly maxBytes: number;
        readonly maxResults: number;
      };
    }
  | {
      readonly kind: "edit";
      readonly callId: PluginHostId;
      readonly path: string;
      readonly expectedRevision: PluginHostRevision;
      readonly replacement: string;
    }
  | {
      readonly kind: "write";
      readonly callId: PluginHostId;
      readonly path: string;
      readonly mode: "create" | "replace";
      readonly expectedRevision: PluginHostRevision | null;
      readonly content: string;
    }
  | {
      readonly kind: "skill-resource";
      readonly callId: PluginHostId;
      readonly skillId: PluginHostId;
      readonly path: string;
    }
  | {
      /**
       * An MCP or plugin tool call. `owner` is the MCP server identity (empty when unknown) or the
       * plugin package id; `arguments` is redacted, and null when too large to hand over. Hooks may
       * refuse the call but never replace it.
       */
      readonly kind: "mcp-tool";
      readonly callId: PluginHostId;
      readonly source: "mcp" | "plugin";
      readonly owner: string;
      readonly alias: string;
      readonly arguments: PluginHostJson | null;
      readonly readOnly: boolean;
    };
/** Whether a request belongs to the user's own run or to a child run and the contribution that owns it. */
export type PluginRunScope =
  | { readonly kind: "root" }
  | {
      readonly kind: "child";
      /** The session the person works in; per-session state such as a mode is filed under it. */
      readonly rootSessionId: PluginHostId;
      readonly owner: {
        readonly origin: string;
        readonly packageId: string;
        readonly contributionId: string;
      };
    };
export type PluginContinuationCause =
  | { readonly kind: "provider-complete"; readonly requestId: PluginHostId }
  | { readonly kind: "tools-complete"; readonly batchId: PluginHostId }
  | { readonly kind: "controller"; readonly continuationId: PluginHostId };
export type PluginObserverContext =
  | { readonly kind: "operation"; readonly scope: PluginHostScope }
  | {
      readonly kind: "session";
      readonly runtimeId: PluginHostId;
      readonly historyId: PluginHostId;
      readonly sessionId: PluginHostId;
    }
  | {
      readonly kind: "configuration";
      readonly runtimeId: PluginHostId;
      readonly profileId: PluginHostId;
      readonly configRevision: PluginHostRevision;
    }
  | {
      readonly kind: "project";
      readonly runtimeId: PluginHostId;
      readonly profileId: PluginHostId;
      readonly projectId: PluginHostId;
      readonly configRevision: PluginHostRevision;
    };
export type PluginObserverSubject =
  | { readonly kind: "none" }
  | {
      readonly kind: "plugin";
      readonly instanceId: PluginHostId;
      readonly package: PluginHostPackage;
      readonly generation: PluginHostId;
      readonly transition: "activated" | "deactivated";
    };
/** What one finished provider call reported, in provider-neutral counts; null when not reported. */
export interface PluginModelUsage {
  readonly modelId: string;
  /** The API family that answered: responses, messages, generate-content, bedrock-converse or chat-completions. */
  readonly provider: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
  /** Input tokens written to the provider's cache (already counted in `inputTokens`). */
  readonly cacheWriteTokens: number | null;
  /** Cost the provider itself reported, in US dollars. */
  readonly costUsd: number | null;
  readonly finishedAtMs: number | null;
}
/** How one tool call ended: its kind (never its arguments), how long it ran and what it touched. */
export interface PluginToolFinish {
  /** The kind of call: command, read, edit, write, mcp-tool, and so on. */
  readonly name: string;
  readonly outcome: "completed" | "failed" | "denied" | "stopped";
  readonly durationMs: number;
  /** 1 when the call named a file (read, search, edit, write), else 0; the path itself is withheld. */
  readonly files: number;
  /** Lines of text an edit or write put in a file; 0 for any other call. */
  readonly lines: number;
}
/** The text of one committed message, redacted and bounded; given only to observers that asked for it. */
export interface PluginCommittedMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}
export interface PluginObserverInput {
  readonly phase: PluginObserverPhase;
  readonly context: PluginObserverContext;
  readonly eventId: PluginHostId;
  readonly revision: PluginHostRevision;
  readonly outcome: "pending" | "completed" | "failed" | "cancelled" | "unknown";
  readonly relatedId: PluginHostId | null;
  readonly subject: PluginObserverSubject;
  /** Present exactly on `model.usage`. */
  readonly usage?: PluginModelUsage;
  /** On `message.committed` only, and only for an observer that declared `includeText`. */
  readonly message?: PluginCommittedMessage;
  /** Present exactly on `tool.finished`. */
  readonly tool?: PluginToolFinish;
}
export type PluginTransformInput =
  | {
      readonly phase: "message.before_request";
      readonly scope: PluginHostScope;
      readonly run: PluginRunScope;
      readonly messages: readonly PluginTextMessage[];
      /**
       * Present exactly for a hook that declared `includeResults`: `messages` is then empty and
       * every text of the request (messages and tool results) arrives here, a few pieces per call.
       */
      readonly results?: readonly PluginTextPiece[];
    }
  | {
      readonly phase: "model.before_request";
      readonly scope: PluginHostScope;
      readonly run: PluginRunScope;
      readonly requestId: PluginHostId;
      readonly instructions: readonly string[];
    }
  | {
      readonly phase: "tool.before_effect";
      readonly scope: PluginHostScope;
      readonly run: PluginRunScope;
      readonly batchId: PluginHostId;
      readonly tool: PluginHookTool;
    };
export interface PluginControllerInput {
  readonly phase: "run.before_settle";
  readonly scope: PluginHostScope;
  readonly cause: PluginContinuationCause;
  readonly continuationId: PluginHostId;
  readonly depth: number;
  readonly ordinal: number;
  /** `attended` is false in headless and scheduled runs; `openTodos` are redacted, at most 32. */
  readonly attended: boolean;
  readonly openTodos: readonly string[];
}
export type PluginHookInput =
  | PluginObserverInput
  | PluginTransformInput
  | PluginControllerInput
  | watch.PluginStreamWatchInput;
type PluginTransformed = PluginTransformOutput | watch.PluginStreamWatchOutput;
export type PluginHookOutput = PluginObserverOutput | PluginControllerOutput | PluginTransformed;
export type PluginObserverOutput = { readonly status: "observed" };
export type PluginControllerOutput =
  | { readonly decision: "settle" }
  | {
      readonly decision: "continue";
      readonly instruction: string;
      /** Why, in the plugin's words: the transcript marker says "continued by <plugin>: <reason>". */
      readonly reason?: string;
    };
export type PluginTransformOutput =
  | { readonly status: "unchanged" }
  | {
      readonly status: "refused";
      readonly reason: "invalid-input" | "unsupported-content" | "policy";
      /** Why, in the plugin's words; the runtime bounds, redacts and attributes it before showing it. */
      readonly message?: string;
    }
  | { readonly status: "collapsed"; readonly value: readonly PluginMessageCollapse[] }
  | {
      readonly status: "replaced";
      readonly value:
        | {
            readonly messages: readonly PluginTextMessage[];
            /** Exactly when the input had `results`: the same ids, in the same order. */
            readonly results?: readonly PluginTextPiece[];
          }
        | { readonly instructions: readonly string[] }
        | { readonly tool: PluginHookTool };
    };
export type PluginHookFailure =
  | "exception"
  | "timeout"
  | "invalid-output"
  | "stale"
  | "cancelled"
  | "revoked"
  | "disabled"
  | "disposed"
  | "capacity"
  | "reentry"
  | "unsupported-contract";

const SETTLE_KEYS = "phase scope cause continuationId depth ordinal attended openTodos".split(" ");
function range(value: unknown): value is PluginTextRange {
  return (
    object(value) &&
    keys(value, ["offset", "length"]) &&
    integer(value["offset"], 0, Number.MAX_SAFE_INTEGER) &&
    integer(value["length"], 1, 65536)
  );
}
function message(value: unknown): value is PluginTextMessage {
  return (
    object(value) &&
    keys(value, ["id", "role", "text"]) &&
    isPluginHostId(value["id"]) &&
    (value["role"] === "user" || value["role"] === "assistant") &&
    text(value["text"])
  );
}
function piece(value: unknown): value is PluginTextPiece {
  return (
    object(value) &&
    keys(value, ["id", "text"]) &&
    isPluginHostId(value["id"]) &&
    text(value["text"])
  );
}
function tool(value: unknown): value is PluginHookTool {
  if (!object(value) || !isPluginHostId(value["callId"])) return false;
  switch (value["kind"]) {
    case "command":
      return (
        commandKeys(value) &&
        text(value["executable"], true) &&
        list(value["argv"], text) &&
        text(value["cwd"], true) &&
        text(value["why"])
      );
    case "read":
      return (
        keys(value, ["kind", "callId", "path", "range"]) &&
        text(value["path"], true) &&
        (value["range"] === null || range(value["range"]))
      );
    case "search":
      return (
        keys(value, ["kind", "callId", "path", "query", "range", "maxResults"]) &&
        text(value["path"], true) &&
        text(value["query"]) &&
        range(value["range"]) &&
        integer(value["maxResults"], 1, 128)
      );
    case "workspace-search": {
      const request = value["input"];
      return (
        keys(value, ["kind", "callId", "input"]) &&
        object(request) &&
        keys(request, ["callId", "query", "excludes", "maxFiles", "maxBytes", "maxResults"]) &&
        request["callId"] === value["callId"] &&
        text(request["query"], true) &&
        new TextEncoder().encode(request["query"]).length <= 4096 &&
        Array.isArray(request["excludes"]) &&
        request["excludes"].length <= 100 &&
        request["excludes"].every(
          (item: unknown) =>
            typeof item === "string" &&
            item.length > 0 &&
            item.length <= 1024 &&
            !item.includes("\\") &&
            !item.includes("\0") &&
            item.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
        ) &&
        integer(request["maxFiles"], 1, 1000) &&
        integer(request["maxBytes"], 1, 8388608) &&
        integer(request["maxResults"], 1, 1000)
      );
    }
    case "edit":
      return (
        keys(value, ["kind", "callId", "path", "expectedRevision", "replacement"]) &&
        text(value["path"], true) &&
        isPluginHostRevision(value["expectedRevision"]) &&
        text(value["replacement"])
      );
    case "write":
      return (
        keys(value, ["kind", "callId", "path", "mode", "expectedRevision", "content"]) &&
        text(value["path"], true) &&
        (value["mode"] === "create" || value["mode"] === "replace") &&
        (value["expectedRevision"] === null || isPluginHostRevision(value["expectedRevision"])) &&
        text(value["content"])
      );
    case "skill-resource":
      return (
        keys(value, ["kind", "callId", "skillId", "path"]) &&
        isPluginHostId(value["skillId"]) &&
        text(value["path"], true)
      );
    case "mcp-tool":
      return (
        keys(value, ["kind", "callId", "source", "owner", "alias", "arguments", "readOnly"]) &&
        (value["source"] === "mcp" || value["source"] === "plugin") &&
        text(value["owner"]) &&
        text(value["alias"], true) &&
        typeof value["readOnly"] === "boolean" &&
        (value["arguments"] === null ||
          (isPluginHostJson(value["arguments"]) &&
            object(value["arguments"]) &&
            JSON.stringify(value["arguments"]).length <= MAX_HOOK_ARGUMENT_CHARS))
      );
    default:
      return false;
  }
}
function runScope(value: unknown): value is PluginRunScope {
  if (!object(value)) return false;
  if (value["kind"] === "root") return keys(value, ["kind"]);
  const owner = value["owner"];
  return (
    value["kind"] === "child" &&
    keys(value, ["kind", "rootSessionId", "owner"]) &&
    text(value["rootSessionId"], true) &&
    object(owner) &&
    keys(owner, ["origin", "packageId", "contributionId"]) &&
    text(owner["origin"], true) &&
    text(owner["packageId"], true) &&
    text(owner["contributionId"], true)
  );
}
function cause(value: unknown): value is PluginContinuationCause {
  if (!object(value)) return false;
  switch (value["kind"]) {
    case "provider-complete":
      return keys(value, ["kind", "requestId"]) && isPluginHostId(value["requestId"]);
    case "tools-complete":
      return keys(value, ["kind", "batchId"]) && isPluginHostId(value["batchId"]);
    case "controller":
      return keys(value, ["kind", "continuationId"]) && isPluginHostId(value["continuationId"]);
    default:
      return false;
  }
}
function context(value: unknown): value is PluginObserverContext {
  if (!object(value)) return false;
  if (value["kind"] === "operation")
    return keys(value, ["kind", "scope"]) && isPluginHostScope(value["scope"]);
  if (!isPluginHostId(value["runtimeId"])) return false;
  switch (value["kind"]) {
    case "session":
      return (
        keys(value, ["kind", "runtimeId", "historyId", "sessionId"]) &&
        isPluginHostId(value["historyId"]) &&
        isPluginHostId(value["sessionId"])
      );
    case "configuration":
      return (
        keys(value, ["kind", "runtimeId", "profileId", "configRevision"]) &&
        isPluginHostId(value["profileId"]) &&
        isPluginHostRevision(value["configRevision"])
      );
    case "project":
      return (
        keys(value, ["kind", "runtimeId", "profileId", "projectId", "configRevision"]) &&
        isPluginHostId(value["profileId"]) &&
        isPluginHostId(value["projectId"]) &&
        isPluginHostRevision(value["configRevision"])
      );
    default:
      return false;
  }
}
function subject(value: unknown): value is PluginObserverSubject {
  return (
    object(value) &&
    ((value["kind"] === "none" && keys(value, ["kind"])) ||
      (value["kind"] === "plugin" &&
        keys(value, ["kind", "instanceId", "package", "generation", "transition"]) &&
        isPluginHostId(value["instanceId"]) &&
        isPluginHostPackage(value["package"]) &&
        isPluginHostId(value["generation"]) &&
        (value["transition"] === "activated" || value["transition"] === "deactivated")))
  );
}
function count(value: unknown): boolean {
  return value === null || integer(value, 0, Number.MAX_SAFE_INTEGER);
}
function modelUsage(value: unknown): value is PluginModelUsage {
  return (
    object(value) &&
    keys(value, [
      "modelId",
      "provider",
      "inputTokens",
      "outputTokens",
      "cachedInputTokens",
      "cacheWriteTokens",
      "costUsd",
      "finishedAtMs",
    ]) &&
    text(value["modelId"], true) &&
    text(value["provider"], true) &&
    count(value["cacheWriteTokens"]) &&
    count(value["inputTokens"]) &&
    count(value["outputTokens"]) &&
    count(value["cachedInputTokens"]) &&
    count(value["finishedAtMs"]) &&
    (value["costUsd"] === null ||
      (typeof value["costUsd"] === "number" &&
        Number.isFinite(value["costUsd"]) &&
        value["costUsd"] >= 0))
  );
}
function toolFinish(value: unknown): value is PluginToolFinish {
  return (
    object(value) &&
    keys(value, ["name", "outcome", "durationMs", "files", "lines"]) &&
    text(value["name"], true) &&
    (value["outcome"] === "completed" ||
      value["outcome"] === "failed" ||
      value["outcome"] === "denied" ||
      value["outcome"] === "stopped") &&
    integer(value["durationMs"], 0, Number.MAX_SAFE_INTEGER) &&
    integer(value["files"], 0, 1) &&
    integer(value["lines"], 0, Number.MAX_SAFE_INTEGER)
  );
}
function committedMessage(value: unknown): value is PluginCommittedMessage {
  return (
    object(value) &&
    keys(value, ["role", "text"]) &&
    (value["role"] === "user" || value["role"] === "assistant") &&
    text(value["text"])
  );
}
function observer(value: unknown): value is PluginObserverInput {
  const base = ["phase", "context", "eventId", "revision", "outcome", "relatedId", "subject"];
  const withMessage = object(value) && Object.hasOwn(value, "message");
  if (
    !object(value) ||
    !keys(
      value,
      value["phase"] === "model.usage"
        ? [...base, "usage"]
        : value["phase"] === "tool.finished"
          ? [...base, "tool"]
          : withMessage
            ? [...base, "message"]
            : base,
    ) ||
    (withMessage &&
      (value["phase"] !== "message.committed" || !committedMessage(value["message"]))) ||
    (value["phase"] === "model.usage" && !modelUsage(value["usage"])) ||
    (value["phase"] === "tool.finished" && !toolFinish(value["tool"])) ||
    !isPluginObserverPhase(value["phase"]) ||
    !context(value["context"]) ||
    !isPluginHostId(value["eventId"]) ||
    !isPluginHostRevision(value["revision"]) ||
    (value["outcome"] !== "pending" &&
      value["outcome"] !== "completed" &&
      value["outcome"] !== "failed" &&
      value["outcome"] !== "cancelled" &&
      value["outcome"] !== "unknown") ||
    (value["relatedId"] !== null && !isPluginHostId(value["relatedId"])) ||
    !subject(value["subject"])
  )
    return false;
  if (value["phase"] === "plugin.activated" || value["phase"] === "plugin.deactivated") {
    return (
      value["context"].kind === "configuration" &&
      value["subject"].kind === "plugin" &&
      value["phase"] === `plugin.${value["subject"].transition}` &&
      value["relatedId"] === value["subject"].instanceId
    );
  }
  if (value["subject"].kind !== "none") return false;
  if (["approval.waiting", "approval.resolved", "run.blocked"].includes(value["phase"]))
    return (
      value["context"].kind === "operation" &&
      isPluginHostId(value["relatedId"]) &&
      (value["phase"] === "approval.resolved"
        ? value["outcome"] === "completed" || value["outcome"] === "cancelled"
        : value["outcome"] === "pending")
    );
  if (value["phase"].startsWith("session.")) return value["context"].kind === "session";
  if (value["phase"] === "config.changed") return value["context"].kind === "configuration";
  if (value["phase"] === "project.changed") return value["context"].kind === "project";
  return value["context"].kind === "operation";
}
function input(value: unknown): value is PluginHookInput {
  if (!object(value)) return false;
  if (isPluginObserverPhase(value["phase"])) return observer(value);
  if (!isPluginHostScope(value["scope"])) return false;
  if (value["phase"] === "stream.watch") return watch.isPluginStreamWatchInput(value);
  switch (value["phase"]) {
    case "message.before_request":
      return (
        keys(
          value,
          Object.hasOwn(value, "results")
            ? ["phase", "scope", "run", "messages", "results"]
            : ["phase", "scope", "run", "messages"],
        ) &&
        runScope(value["run"]) &&
        list(value["messages"], message) &&
        (!Object.hasOwn(value, "results") ||
          (value["messages"].length === 0 && list(value["results"], piece)))
      );
    case "model.before_request":
      return (
        keys(value, ["phase", "scope", "run", "requestId", "instructions"]) &&
        runScope(value["run"]) &&
        isPluginHostId(value["requestId"]) &&
        list(value["instructions"], text)
      );
    case "tool.before_effect":
      return (
        keys(value, ["phase", "scope", "run", "batchId", "tool"]) &&
        runScope(value["run"]) &&
        isPluginHostId(value["batchId"]) &&
        tool(value["tool"])
      );
    case "run.before_settle":
      return (
        keys(value, SETTLE_KEYS) &&
        cause(value["cause"]) &&
        isPluginHostId(value["continuationId"]) &&
        integer(value["depth"], 0, 8) &&
        integer(value["ordinal"], 0, 32) &&
        typeof value["attended"] === "boolean" &&
        list(value["openTodos"], (todo) => text(todo, true)) &&
        value["openTodos"].length <= 32
      );
    default:
      return false;
  }
}

/** The host frame parser must reject duplicate JSON keys and enforce negotiated aggregate limits first. */
export function isPluginHookInput(value: unknown): value is PluginHookInput {
  try {
    return input(value);
  } catch {
    return false;
  }
}
export function isPluginObserverInput(value: unknown): value is PluginObserverInput {
  try {
    return observer(value);
  } catch {
    return false;
  }
}
export function isPluginControllerOutput(value: unknown): value is PluginControllerOutput {
  try {
    return (
      object(value) &&
      ((value["decision"] === "settle" && keys(value, ["decision"])) ||
        (value["decision"] === "continue" &&
          (Object.hasOwn(value, "reason")
            ? keys(value, ["decision", "instruction", "reason"]) && text(value["reason"], true)
            : keys(value, ["decision", "instruction"])) &&
          text(value["instruction"], true)))
    );
  } catch {
    return false;
  }
}

function output(original: PluginHookInput, value: unknown): boolean {
  if (!object(value)) return false;
  if (isPluginObserverPhase(original.phase))
    return keys(value, ["status"]) && value["status"] === "observed";
  if (original.phase === "run.before_settle") return isPluginControllerOutput(value);
  if (original.phase === "stream.watch") return watch.isPluginStreamWatchOutput(value);
  if (value["status"] === "unchanged") return keys(value, ["status"]);
  if (value["status"] === "refused")
    return (
      (keys(value, ["status", "reason"]) ||
        (keys(value, ["status", "reason", "message"]) && text(value["message"], true))) &&
      (value["reason"] === "invalid-input" ||
        value["reason"] === "unsupported-content" ||
        value["reason"] === "policy")
    );
  if (value["status"] === "collapsed")
    return (
      original.phase === "message.before_request" &&
      keys(value, ["status", "value"]) &&
      isPluginMessageCollapses(original.messages, value["value"])
    );
  if (
    value["status"] !== "replaced" ||
    !keys(value, ["status", "value"]) ||
    !object(value["value"])
  )
    return false;
  const replacement = value["value"];
  switch (original.phase) {
    case "message.before_request": {
      const pieces = "results" in original ? original.results : undefined;
      if (
        !keys(replacement, pieces === undefined ? ["messages"] : ["messages", "results"]) ||
        !list(replacement["messages"], message)
      )
        return false;
      const messages = replacement["messages"];
      if (pieces !== undefined) {
        const results = replacement["results"];
        return (
          messages.length === 0 &&
          list(results, piece) &&
          results.length === pieces.length &&
          results.every((item, index) => item.id === pieces[index]?.id)
        );
      }
      return (
        messages.length === original.messages.length &&
        messages.every(
          (item, index) =>
            item.id === original.messages[index]?.id &&
            item.role === original.messages[index]?.role,
        )
      );
    }
    case "model.before_request":
      return keys(replacement, ["instructions"]) && list(replacement["instructions"], text);
    case "tool.before_effect":
      return (
        keys(replacement, ["tool"]) &&
        tool(replacement["tool"]) &&
        original.tool.kind !== "mcp-tool" &&
        replacement["tool"].kind === original.tool.kind &&
        replacement["tool"].callId === original.tool.callId &&
        (original.tool.kind !== "skill-resource" ||
          (replacement["tool"].kind === "skill-resource" &&
            replacement["tool"].skillId === original.tool.skillId))
      );
  }
}

/** Checks the original projection's identity mask, not final runtime authorization or path safety. */
export function isPluginHookOutput(original: unknown, value: unknown): value is PluginHookOutput {
  try {
    return input(original) && output(original, value);
  } catch {
    return false;
  }
}

export function capturePluginHookInput(value: unknown): PluginHookInput | undefined {
  return isPluginHookInput(value) ? copyPluginHookValue(value) : undefined;
}

export function capturePluginHookOutput(
  original: unknown,
  value: unknown,
): PluginHookOutput | undefined {
  return isPluginHookOutput(original, value) ? copyPluginHookValue(value) : undefined;
}

/** Copy only already-validated contract values; no plugin object references survive admission. */
function copyPluginHookValue<T>(value: T): T;
function copyPluginHookValue(value: unknown): unknown {
  if (Array.isArray(value))
    return Object.freeze(value.map((item: unknown) => copyPluginHookValue(item)));
  if (value !== null && typeof value === "object") {
    return Object.freeze(
      Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, copyPluginHookValue(item)]),
      ),
    );
  }
  return value;
}

export interface PluginContinuation {
  readonly continuationId: PluginHostId;
  readonly scope: PluginHostScope;
  readonly handler: PluginHostHandler;
  readonly cause: PluginContinuationCause;
  readonly stopEpoch: PluginHostRevision;
  readonly revocationEpoch: PluginHostRevision;
  readonly eligibilityEpoch: PluginHostRevision;
  readonly depth: number;
  readonly ordinal: number;
  readonly state: "pending" | "consumed" | "refused";
}
export function isPluginContinuation(value: unknown): value is PluginContinuation {
  try {
    return (
      object(value) &&
      keys(value, [
        "continuationId",
        "scope",
        "handler",
        "cause",
        "stopEpoch",
        "revocationEpoch",
        "eligibilityEpoch",
        "depth",
        "ordinal",
        "state",
      ]) &&
      isPluginHostId(value["continuationId"]) &&
      isPluginHostScope(value["scope"]) &&
      isPluginHostHandler(value["handler"]) &&
      cause(value["cause"]) &&
      isPluginHostRevision(value["stopEpoch"]) &&
      isPluginHostRevision(value["revocationEpoch"]) &&
      isPluginHostRevision(value["eligibilityEpoch"]) &&
      integer(value["depth"], 0, 8) &&
      integer(value["ordinal"], 0, 32) &&
      (value["state"] === "pending" ||
        value["state"] === "consumed" ||
        value["state"] === "refused")
    );
  } catch {
    return false;
  }
}

export interface PluginObservationOrigin {
  readonly profileId: PluginHostId;
  readonly configRevision: PluginHostRevision;
  readonly submissionId: PluginHostId | null;
}
export interface PluginObserveParams {
  readonly instanceId: PluginHostId;
  readonly observationId: PluginHostId;
  readonly handler: PluginHostHandler;
  readonly remainingMs: number;
  readonly event: PluginObserverInput;
}
export type PluginObserveResult =
  | {
      readonly instanceId: PluginHostId;
      readonly observationId: PluginHostId;
      readonly status: "observed" | "cancelled";
    }
  | {
      readonly instanceId: PluginHostId;
      readonly observationId: PluginHostId;
      readonly status: "failed";
      readonly reason: string;
    };
export interface PluginObserveCancelParams {
  readonly instanceId: PluginHostId;
  readonly observationId: PluginHostId;
  readonly reason: "user" | "revoked" | "disabled" | "deadline" | "disposed";
}
export interface PluginObserveCancelResult {
  readonly instanceId: PluginHostId;
  readonly observationId: PluginHostId;
  readonly status: "accepted" | "already-terminal";
}

export function isPluginObserveParams(value: unknown): value is PluginObserveParams {
  try {
    return (
      object(value) &&
      keys(value, ["instanceId", "observationId", "handler", "remainingMs", "event"]) &&
      isPluginHostId(value["instanceId"]) &&
      isPluginHostId(value["observationId"]) &&
      isPluginHostHandler(value["handler"]) &&
      integer(value["remainingMs"], 1, 30000) &&
      observer(value["event"])
    );
  } catch {
    return false;
  }
}
export function isPluginObserveResult(value: unknown): value is PluginObserveResult {
  try {
    if (
      !object(value) ||
      !isPluginHostId(value["instanceId"]) ||
      !isPluginHostId(value["observationId"])
    )
      return false;
    if (value["status"] === "observed" || value["status"] === "cancelled")
      return keys(value, ["instanceId", "observationId", "status"]);
    return (
      value["status"] === "failed" &&
      keys(value, ["instanceId", "observationId", "status", "reason"]) &&
      typeof value["reason"] === "string" &&
      value["reason"].length <= 1024 &&
      new TextEncoder().encode(value["reason"]).byteLength <= 1024
    );
  } catch {
    return false;
  }
}
export function isPluginObserveCancelParams(value: unknown): value is PluginObserveCancelParams {
  try {
    return (
      object(value) &&
      keys(value, ["instanceId", "observationId", "reason"]) &&
      isPluginHostId(value["instanceId"]) &&
      isPluginHostId(value["observationId"]) &&
      (value["reason"] === "user" ||
        value["reason"] === "revoked" ||
        value["reason"] === "disabled" ||
        value["reason"] === "deadline" ||
        value["reason"] === "disposed")
    );
  } catch {
    return false;
  }
}
export function isPluginObserveCancelResult(value: unknown): value is PluginObserveCancelResult {
  try {
    return (
      object(value) &&
      keys(value, ["instanceId", "observationId", "status"]) &&
      isPluginHostId(value["instanceId"]) &&
      isPluginHostId(value["observationId"]) &&
      (value["status"] === "accepted" || value["status"] === "already-terminal")
    );
  } catch {
    return false;
  }
}
