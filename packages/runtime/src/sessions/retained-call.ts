import { basename, relative } from "node:path";
import { mcpToolLabel } from "../agent/run-tools.ts";
import { resolveProgram } from "../commands/compound-command.ts";
import { isExpiredOriginal } from "../artifacts/originals.ts";
import { cutMiddle } from "../artifacts/output-limits.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import {
  retainedFileEditOriginal,
  retainedFileReadOriginal,
} from "../tools/managed-files/retained.ts";
import { matchesJournalOperation } from "../storage/journal.ts";
import type { RuntimeCommandExecutionOwner } from "./command-execution.ts";
import { passedCommandEnvironment } from "./command-policy.ts";

/**
 * Command output as a person reads it: the runtime escapes control characters in captured output
 * (so it is safe to draw and to send on); line breaks and tabs are shown as themselves again.
 */
export function readableOutput(text: string): string {
  return text.replaceAll("\\u000a", "\n").replaceAll("\\u0009", "\t");
}
/** What a card is sent of one call, so a transcript of large outputs still fits a snapshot. */
const CARD_BYTES = 64 * 1024;
/** stderr is kept apart from stdout, so it is named when both printed. Both arrive escaped. */
function cardOutput(stdout: string, stderr: string): string {
  const gap = stdout === "" || stderr === "" ? "" : stdout.endsWith("\\u000a") ? "" : "\\u000a";
  const name = stdout === "" || stderr === "" ? "" : "[stderr]\\u000a";
  return cutMiddle(
    `${stdout}${gap}${name}${stderr}`,
    CARD_BYTES,
    Number.MAX_SAFE_INTEGER,
    "\\u000a",
    (bytes) => `[${bytes} bytes not shown]`,
  );
}
/** `package.tool`, without repeating the package when the tool's own id already starts with it. */
export function pluginToolLabel(packageId: string, contributionId: string): string {
  return contributionId.startsWith(`${packageId}.`)
    ? contributionId
    : `${packageId}.${contributionId}`;
}

/** An MCP result as a card reads it: its text blocks, any other block by its type. */
export function mcpResultText(value: unknown): string {
  const content = isRecord(value) && Array.isArray(value["content"]) ? value["content"] : [];
  const text = content
    .map((block: unknown) => {
      if (!isRecord(block)) return "";
      return typeof block["text"] === "string" ? block["text"] : `[${String(block["type"])}]`;
    })
    .join("\n");
  return readableOutput(text === "" ? JSON.stringify(value ?? null) : text);
}

/** What a saved tool call shows a client: its arguments and, for a command, how it ended. */
export interface RetainedCall {
  /** A built-in tool's name, or a plugin tool's `package.tool` label. */
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly exitCode?: number;
  /** A command's or plugin tool's captured output, when the original has not expired. */
  readonly output?: string;
  /** Why a plugin tool call did not complete (it failed, or its outcome is unknown). */
  readonly reason?: string;
  /** The call ran to its end and its own answer is an error. */
  readonly failed?: true;
}

/** Most matches a retained search keeps for a client to list. */
const MAX_RETAINED_MATCHES = 200;

/**
 * The built-in tools whose originals carry no grant checks a client needs: a file search, a
 * workspace search and a write. Arguments always; the bounded matches only while the original lives.
 */
function describeSearchOrWrite(
  operation: Record<string, unknown>,
  result: Record<string, unknown> | undefined,
): RetainedCall | undefined {
  const matches = (list: unknown): unknown[] =>
    Array.isArray(list) ? list.slice(0, MAX_RETAINED_MATCHES) : [];
  switch (operation["kind"]) {
    case "managed-workspace-search": {
      const request = isRecord(operation["request"]) ? operation["request"] : {};
      const { callId: _callId, ...input } = request;
      return {
        tool: "workspace_search",
        input,
        ...(result?.["operation"] === "workspace-search"
          ? {
              output: JSON.stringify({
                matches: matches(result["matches"]),
                filesScanned: result["filesScanned"],
                truncated: result["truncated"] === true,
              }),
            }
          : {}),
      };
    }
    case "managed-file-search":
      return {
        tool: "search",
        input: { path: operation["path"], query: operation["query"] },
        ...(result?.["operation"] === "search"
          ? {
              output: JSON.stringify({
                matches: matches(result["matches"]).map((offset) => ({
                  path: operation["path"],
                  offset,
                })),
                truncated: result["truncated"] === true,
              }),
            }
          : {}),
      };
    case "managed-glob":
      return {
        tool: "glob",
        input: {
          pattern: operation["pattern"],
          hidden: operation["hidden"],
          gitignore: operation["gitignore"],
          limit: operation["limit"],
        },
        ...(result?.["operation"] === "glob"
          ? {
              output: JSON.stringify({
                paths: matches(result["paths"]),
                truncated: result["truncated"] === true,
              }),
            }
          : {}),
      };
    case "managed-directory-read":
    case "managed-image-read":
      return { tool: "read", input: { path: operation["path"] } };
    case "todo": {
      const { kind: _kind, ...input } = operation;
      return { tool: "todo", input };
    }
    case "managed-file-write":
      return {
        tool: "write",
        input: {
          path: operation["path"],
          mode: operation["mode"],
          ...(typeof result?.["content"] === "string" ? { content: result["content"] } : {}),
        },
      };
    default:
      return undefined;
  }
}

/** A program that PATH finds by its bare name shows as that name, as the model wrote it; any other keeps its path. */
function shownProgram(executable: unknown, root: string): unknown {
  if (typeof executable !== "string") return executable;
  const name = basename(executable);
  return resolveProgram(name, passedCommandEnvironment(root), root) === executable
    ? name
    : executable;
}

/**
 * Reads the arguments (and a command's exit code and output) back from a call's retained original.
 * Only originals the owning tool still accepts as its own are described; anything else is `undefined`.
 */
export function retainedCall(
  commands: RuntimeCommandExecutionOwner,
  original: Parameters<typeof retainedFileEditOriginal>[0],
): RetainedCall | undefined {
  const { value, effect, profileId } = original;
  const result = isRecord(value) && isRecord(value["result"]) ? value["result"] : undefined;
  const live = !isExpiredOriginal(value) && result !== undefined;

  const command = commands.retainedOriginal({ value, effect, profileId });
  if (command !== undefined) {
    const action = isRecord(command.operation["action"]) ? command.operation["action"] : {};
    const exitCode =
      live && typeof result["exitCode"] === "number" ? result["exitCode"] : undefined;
    const text = (key: string): string =>
      live && typeof result[key] === "string" ? result[key] : "";
    return {
      tool: "command",
      input: {
        executable: shownProgram(action["executable"], original.root),
        argv: action["argv"],
        // The stored directory is absolute; a client shows it as the workspace-relative path the model gave.
        cwd:
          typeof action["cwd"] === "string" ? relative(original.root, action["cwd"]) || "." : ".",
      },
      ...(exitCode === undefined ? {} : { exitCode }),
      ...(live ? { output: readableOutput(cardOutput(text("stdout"), text("stderr"))) } : {}),
    };
  }

  const operation =
    isRecord(value) && isRecord(value["operation"]) ? value["operation"] : undefined;
  if (
    live &&
    operation?.["kind"] === "har" &&
    result["operation"] === "har" &&
    matchesJournalOperation(effect, operation)
  ) {
    const { kind: _kind, ...input } = operation;
    return { tool: "har", input, output: JSON.stringify(result["value"]) };
  }

  if (
    live &&
    operation?.["kind"] === "plugin-tool" &&
    result["operation"] === "plugin-tool" &&
    matchesJournalOperation(effect, operation)
  ) {
    const key = isRecord(operation["binding"]) ? operation["binding"]["key"] : undefined;
    const label =
      isRecord(key) &&
      typeof key["packageId"] === "string" &&
      typeof key["contributionId"] === "string"
        ? pluginToolLabel(key["packageId"], key["contributionId"])
        : "plugin";
    const reason = typeof result["reason"] === "string" ? result["reason"] : undefined;
    return {
      tool: label,
      input: isRecord(operation["arguments"]) ? operation["arguments"] : {},
      output: reason ?? JSON.stringify(result["value"] ?? null),
      ...(reason === undefined ? {} : { reason }),
    };
  }

  if (
    live &&
    operation?.["kind"] === "mcp-tool" &&
    result["operation"] === "mcp-tool" &&
    typeof result["tool"] === "string" &&
    matchesJournalOperation(effect, operation)
  ) {
    const reason = typeof result["reason"] === "string" ? result["reason"] : undefined;
    return {
      tool: mcpToolLabel(
        typeof result["server"] === "string" ? result["server"] : undefined,
        result["tool"],
      ),
      input: isRecord(operation["arguments"]) ? operation["arguments"] : {},
      output: reason ?? mcpResultText(result["value"]),
      ...(reason === undefined ? {} : { reason }),
      ...(result["status"] === "failed" ? { failed: true } : {}),
    };
  }

  if (
    live &&
    (operation?.["kind"] === "wait" || operation?.["kind"] === "ask") &&
    result["operation"] === operation["kind"] &&
    matchesJournalOperation(effect, operation)
  ) {
    const { kind, ...input } = operation;
    return { tool: kind, input, output: JSON.stringify(result["value"]) };
  }
  if (
    (operation?.["kind"] === "address-read" ||
      operation?.["kind"] === "address-search" ||
      operation?.["kind"] === "address-write") &&
    // A reply is part of the stored operation and outlives the original; its output does not.
    (live || operation["kind"] === "address-write") &&
    matchesJournalOperation(effect, operation)
  ) {
    const written = operation["kind"] === "address-write";
    // A refused call (no grant, unknown kind) has no text: the card says why instead.
    const refused = live && result["status"] !== undefined && result["status"] !== "completed";
    const reason = refused
      ? typeof result["reason"] === "string"
        ? result["reason"]
        : typeof result["status"] === "string"
          ? result["status"]
          : "refused"
      : undefined;
    return {
      tool: written ? "write" : operation["kind"] === "address-search" ? "search" : "read",
      input: {
        path: operation["address"],
        ...(typeof operation["reply"] === "string" ? { content: operation["reply"] } : {}),
      },
      ...(reason !== undefined
        ? { output: reason, reason }
        : live
          ? {
              output: JSON.stringify(
                typeof result["text"] === "string" ? result["text"] : (result["review"] ?? result),
              ),
            }
          : {}),
    };
  }
  if (operation?.["kind"] === "provider-action" && matchesJournalOperation(effect, operation)) {
    const target = typeof operation["target"] === "string" ? operation["target"] : "";
    const tool = typeof operation["tool"] === "string" ? operation["tool"] : "other";
    const done = live && result["operation"] === "provider-action" ? result : undefined;
    const diff = typeof done?.["diff"] === "string" ? done["diff"] : undefined;
    const output = typeof done?.["output"] === "string" ? done["output"] : undefined;
    const exitCode = typeof done?.["exitCode"] === "number" ? done["exitCode"] : undefined;
    const failed = done !== undefined && done["status"] !== "completed";
    return {
      tool,
      input: {
        // The command card names the command line; every other card names the file.
        ...(tool === "command" ? { command: target } : { path: target }),
        ...(diff === undefined ? {} : { diff }),
        ...(typeof operation["executedBy"] === "string"
          ? { executedBy: operation["executedBy"] }
          : {}),
      },
      ...(exitCode === undefined ? {} : { exitCode }),
      ...(diff !== undefined && typeof done?.["added"] === "number"
        ? {
            output: `${target} · +${done["added"]} / -${typeof done["removed"] === "number" ? done["removed"] : 0} · collapsed diff`,
          }
        : output === undefined
          ? {}
          : { output }),
      ...(failed ? { reason: typeof done["status"] === "string" ? done["status"] : "failed" } : {}),
    };
  }
  if (operation !== undefined && matchesJournalOperation(effect, operation)) {
    const described = describeSearchOrWrite(operation, live ? result : undefined);
    if (described !== undefined) return described;
  }

  const edit = retainedFileEditOriginal(original);
  if (edit !== undefined) {
    return {
      tool: "edit",
      input: {
        path: edit.operation["path"],
        ...(live && typeof result["diff"] === "string" ? { diff: result["diff"] } : {}),
      },
    };
  }

  const read = retainedFileReadOriginal(original);
  if (read !== undefined) {
    const ranged = read.operation["kind"] === "managed-file-read-range";
    return {
      tool: "read",
      input: {
        path: read.operation["path"],
        ...(ranged
          ? { range: { offset: read.operation["offset"], length: read.operation["length"] } }
          : {}),
      },
      // retainedFileReadOriginal has checked the text against the read's revision or range.
      ...(live && typeof result["text"] === "string" ? { output: result["text"] } : {}),
    };
  }
  return undefined;
}
