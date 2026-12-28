import type { PluginHookTool } from "../../../protocol/src/plugin-hooks-contract.ts";
import { mcpResultText } from "../sessions/retained-call.ts";
import { mcpHookTool } from "./mcp-hook-tool.ts";
import {
  hasRequestTransforms,
  RequestTransformRefusal,
  transformToolCall,
} from "../plugins/request-transforms.ts";
import { isReadOnlySubmission, isUnattendedSubmission } from "../sessions/admission-ceiling.ts";
import { withholdEnvEcho } from "../mcp/env-echo.ts";
import { noteRefusal } from "../sessions/unattended-refusals.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import { CREDENTIAL_ECHO_EFFECT } from "../storage/conversation.ts";
import type { ManagedFileToolResult } from "../tools/managed-files/types.ts";
import { contextSettings } from "../profiles/context-settings.ts";
import { callDeadlineMs } from "../sessions/command-policy.ts";
import {
  BatchActivity,
  batchIntentsOf,
  executeTodo,
  fileMisfit,
  runToolsFor,
  type TodoToolResult,
} from "./run-tools.ts";
import { AddressError } from "../addresses/types.ts";
import type { PreparedCommand } from "../addresses/command.ts";
import type { HarCallResult } from "../tools/har/execute.ts";
import { builtinRedact } from "../tools/har/query.ts";
import { executeWait, type WaitToolResult } from "../tools/wait.ts";
import { noteCommandLine } from "../plugins/result-projection.ts";
import { executeAsk, type AskToolResult } from "../tools/ask.ts";
import {
  type CommandToolExecutor,
  type CommandToolResult,
  type FileToolBatchExecution,
  type FileToolCall,
  type McpToolResult,
  type PluginModelToolResult,
  argumentsObject,
  capturedCommandCall,
} from "./file-tool-prepare.ts";
import { notRunResult, ParallelPluginCalls, runPluginCall } from "./file-tool-plugin-call.ts";
import { isSubagentCall } from "../plugins/delegation-note.ts";
import { gateToolCall, toolApprovalActive } from "./tool-approval.ts";
import {
  type AdmittedSubmission,
  type FileTurnToolResult,
  mcpValueReflectsCredential,
  selectedMcpCredentials,
  sessionKey,
} from "./file-turn-core.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

type TransformableCall = Exclude<
  FileToolCall,
  { readonly kind: "mcp-tool" | "todo" | "har" | "ask" | "wait" | "glob" }
>;

let parallelReads = true;
/** Whether read-only calls of one turn run at the same time; set once at start. */
export function setParallelReads(enabled: boolean): void {
  parallelReads = enabled;
}

/** Calls that only read: they may overlap, because none changes anything another reads. */
type OverlappingCall = Extract<
  FileToolCall,
  { readonly kind: "read" | "search" | "workspace-search" | "glob" | "skill-resource" }
>;
const OVERLAPPING = new Set<FileToolCall["kind"]>([
  "read",
  "search",
  "workspace-search",
  "glob",
  "skill-resource",
]);
const isOverlapping = (call: FileToolCall): call is OverlappingCall => OVERLAPPING.has(call.kind);

/** Runs one read-only call; a refusal the model can act on comes back as a `rejected` result. */
async function runOverlapping(
  admitted: AdmittedSubmission,
  call: OverlappingCall,
  signal?: AbortSignal,
): Promise<ManagedFileToolResult> {
  switch (call.kind) {
    case "skill-resource":
      return admitted.skillResources
        ? admitted.skillResources.read({
            callId: call.callId,
            skillId: call.skillId,
            path: call.path,
          })
        : { status: "denied", reason: "policy" };
    case "read":
      if (
        call.range === undefined &&
        imageExtension.test(call.path) &&
        contextSettings(admitted.admission.profile.profile.sections.context?.values ?? {})
          .imageInput === "withhold"
      )
        return {
          status: "rejected",
          reason:
            "this profile withholds images (context.imageInput), so an image file is not read",
          forbidden: true,
        };
      return admitted.tools.read({
        callId: call.callId,
        path: call.path,
        ...(call.range ? { range: call.range } : {}),
      });
    case "workspace-search":
      return admitted.tools.workspaceSearch(call.input, signal);
    case "glob":
      return admitted.tools.glob(call.input, signal);
    case "search":
      return admitted.tools.search({
        callId: call.callId,
        path: call.path,
        query: call.query,
        range: call.range,
        maxResults: call.maxResults,
      });
  }
}

const imageExtension = /\.(?:png|jpe?g|webp)$/iu;

// The hook contract names the legacy fields; what a search gained since is merged back after the hooks.
const SEARCH_EXTRAS = [
  "regex",
  "caseInsensitive",
  "before",
  "after",
  "gitignore",
  "skip",
  "path",
  "resumeAfter",
] as const;

function hookTool(call: TransformableCall): PluginHookTool {
  if (call.kind === "read")
    return { kind: "read", callId: call.callId, path: call.path, range: call.range ?? null };
  // Hooks see the command itself; whether it runs in the background is not theirs to read or change.
  if (call.kind === "command") {
    const {
      background: _background,
      interactive: _interactive,
      timeoutSeconds: _timeoutSeconds,
      nonInteractive: _nonInteractive,
      ...rest
    } = call;
    return rest;
  }
  if (call.kind === "workspace-search") {
    const input = Object.fromEntries(
      Object.entries(call.input).filter(
        ([key]) => !(SEARCH_EXTRAS as readonly string[]).includes(key),
      ),
    );
    return { ...call, input } as PluginHookTool;
  }
  return call;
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
  for (const call of calls)
    if (call.kind === "command") noteCommandLine(admitted, call.callId, call.executable, call.argv);
  const run = await executeBatch(admitted, calls, signal, commandExecutor, requestId, journal);
  if (isUnattendedSubmission(admitted)) {
    const why = isReadOnlySubmission(admitted) ? "read-only run" : "not pre-approved";
    for (const { callId, result } of run.toolResults) {
      const call = calls.find((item) => item.callId === callId);
      if (
        call &&
        result.status === "denied" &&
        result.reason !== "stopped" &&
        fileMisfit(result) === undefined
      )
        noteRefusal(admitted.admission.scope.submissionId, call, why);
    }
  }
  return run;
}

async function executeBatch(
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

/** Runs the calls, then waits for any parallel read still under way so none outlives the batch. */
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
  const overlapped = new Map<string, Promise<ManagedFileToolResult>>();
  const parallel = new ParallelPluginCalls();
  try {
    return await runBatchCalls(
      admitted,
      calls,
      toolResults,
      overlapped,
      parallel,
      signal,
      commandExecutor,
      requestId,
      journal,
      activity,
    );
  } finally {
    await Promise.allSettled([...overlapped.values(), parallel.settled()]);
  }
}

async function runBatchCalls(
  admitted: AdmittedSubmission,
  calls: readonly FileToolCall[],
  toolResults: FileTurnToolResult[],
  // Read-only calls of a run start together and are answered in call order.
  overlapped: Map<string, Promise<ManagedFileToolResult>>,
  parallel: ParallelPluginCalls,
  signal?: AbortSignal,
  commandExecutor?: CommandToolExecutor,
  requestId?: string,
  journal?: Journal,
  activity?: BatchActivity,
): Promise<FileToolBatchExecution> {
  const batchId = calls[0]?.callId ?? "batch";
  // Answers the subagent calls under way before anything else is answered.
  const drain = () =>
    parallel.drain((callId, result) => toolResults.push(Object.freeze({ callId, result })));
  const unsettledBatch = (): FileToolBatchExecution => ({
    status: "reconcile",
    toolResults: Object.freeze(toolResults),
  });
  for (const [index, original] of calls.entries()) {
    let call = original;
    if (!isSubagentCall(original) && (await drain())) return unsettledBatch();
    if (
      call.kind !== "todo" &&
      call.kind !== "har" &&
      call.kind !== "ask" &&
      call.kind !== "wait" &&
      call.kind !== "glob" &&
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
            original.kind === "command" && transformed.kind === "command"
              ? Object.freeze({
                  ...transformed,
                  ...(original.background === true
                    ? {
                        background: true as const,
                        ...(original.interactive === true ? { interactive: true as const } : {}),
                      }
                    : {}),
                  ...(original.timeoutSeconds === undefined
                    ? {}
                    : { timeoutSeconds: original.timeoutSeconds }),
                  ...(original.nonInteractive === undefined
                    ? {}
                    : { nonInteractive: original.nonInteractive }),
                })
              : original.kind === "workspace-search" && transformed.kind === "workspace-search"
                ? Object.freeze({
                    ...transformed,
                    input: Object.freeze({
                      ...transformed.input,
                      ...Object.fromEntries(
                        Object.entries(original.input).filter(([key]) =>
                          (SEARCH_EXTRAS as readonly string[]).includes(key),
                        ),
                      ),
                    }),
                  })
                : transformed;
        }
      } catch (error) {
        if (!(error instanceof RequestTransformRefusal)) throw error;
        if (await drain()) return unsettledBatch();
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
    if (isReadOnlySubmission(admitted) && !OVERLAPPING.has(call.kind)) {
      toolResults.push({ callId: call.callId, result: { status: "denied", reason: "policy" } });
      continue;
    }
    if (signal?.aborted) {
      // Calls that never started have no journal effect; the only result the journal accepts for
      // them is the no-effect refusal shape. A read already under way is settled first.
      let unsettled = await drain();
      for (const unrun of calls.slice(index)) {
        const running = overlapped.get(unrun.callId);
        const result = running
          ? await running.catch((): ManagedFileToolResult => {
              unsettled = true;
              return { status: "reconcile", reason: "outcome-unknown" };
            })
          : notRunResult();
        toolResults.push(Object.freeze({ callId: unrun.callId, result }));
      }
      return {
        status: unsettled ? "reconcile" : "stopped",
        toolResults: Object.freeze(toolResults),
      };
    }
    // The one admission point for every tool call: core, plugin and MCP calls all run through here.
    const gated = await gateToolCall(call, commandExecutor, requestId, signal);
    if (gated !== undefined) {
      if (await drain()) return unsettledBatch();
      toolResults.push(Object.freeze({ callId: call.callId, result: gated }));
      continue;
    }
    if (
      parallelReads &&
      isOverlapping(call) &&
      !overlapped.has(call.callId) &&
      !hasRequestTransforms(admitted, "tool.before_effect") &&
      !toolApprovalActive()
    ) {
      let end = index;
      while (end < calls.length && isOverlapping(calls[end] as FileToolCall)) end += 1;
      if (end - index > 1) {
        for (const group of calls.slice(index, end) as OverlappingCall[]) {
          activity?.start(group.callId, null, admitted.execution.runId);
          const running = runOverlapping(admitted, group, signal);
          // A failure is read when the call's turn comes; until then it must not go unhandled.
          running.catch(() => undefined);
          overlapped.set(group.callId, running);
        }
      }
    }
    if (!overlapped.has(call.callId))
      activity?.start(
        call.callId,
        call.kind === "command"
          ? call.background === true
            ? (commandExecutor?.timeoutMs ?? null)
            : commandExecutor?.timeoutMs === undefined
              ? null
              : callDeadlineMs(call.timeoutSeconds, commandExecutor.timeoutMs)
          : null,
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
    try {
      if (call.kind === "mcp-tool") {
        const binding = call.binding;
        if ("plugin" in binding) {
          const pluginCall = { ...call, binding };
          const run = (onDispatched?: () => void) =>
            runPluginCall(admitted, pluginCall, journal, signal, onDispatched);
          const next = calls[index + 1];
          if (isSubagentCall(call) && (parallel.size > 0 || (next && isSubagentCall(next)))) {
            await parallel.start(call.callId, signal, run);
            continue;
          }
          const outcome = await run();
          if (outcome.result)
            toolResults.push(Object.freeze({ callId: call.callId, result: outcome.result }));
          if (outcome.reconcile) return unsettledBatch();
          continue;
        }
        const execution = admitted.execution;
        const authorizeInvocation = binding.authorizeInvocation;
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
          // What the card shows after the call: the server, the tool and its answer or why there is none.
          const retain = async (outcome: Record<string, unknown>) => {
            if (!receipt.effect) return;
            try {
              await admitted.tools.originals?.capture(receipt.effect, {
                operation,
                result: {
                  ...outcome,
                  operation: "mcp-tool",
                  server: binding.serverName ?? null,
                  tool: binding.entry.provenance.name,
                },
              });
            } catch {
              // The card is a convenience; the model still hears the outcome.
            }
          };
          const invocation = await binding.catalogue.invokeTool({
            entry: binding.entry,
            arguments: call.arguments,
            toolCallId: call.callId,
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
            const diagnostic =
              invocation.diagnostic === undefined
                ? undefined
                : withholdEnvEcho(invocation.diagnostic, binding.envEcho).value;
            await retain({
              status: "partial",
              captureStatus: "partial",
              reason: typeof diagnostic === "string" ? diagnostic : "The outcome is unknown",
            });
            if (diagnostic !== undefined)
              toolResults.push({
                callId: call.callId,
                result: { status: "reconcile", reason: "outcome-unknown", diagnostic },
              });
            return { status: "reconcile", toolResults: Object.freeze(toolResults) };
          }
          const echoedCredential =
            invocation.status === "completed" &&
            (selectedMcpCredentials.get(binding) ?? []).some((credential) =>
              mcpValueReflectsCredential(invocation.value, credential),
            );
          const echoed =
            invocation.status === "completed"
              ? withholdEnvEcho(invocation.value, binding.envEcho)
              : undefined;
          // A server's own error answer is a known outcome, shown as a failed call.
          const answer = echoed?.value;
          const failed =
            typeof answer === "object" &&
            answer !== null &&
            "isError" in answer &&
            answer["isError"] === true;
          if (echoed && !echoedCredential)
            await retain(
              failed
                ? { status: "failed", reason: mcpResultText(answer) }
                : { status: "completed", value: answer },
            );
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
            // The entry was current when the call started (invokeTool refuses otherwise); a new tool
            // list announced during the call must not throw its result away.
            const projectable =
              authorization === true && binding.catalogue.entries !== undefined && !signal?.aborted;
            if (echoedCredential) {
              await journal.recordIntent(scope, CREDENTIAL_ECHO_EFFECT, {
                kind: "credential-echo",
              });
              await journal.recordResult(scope, CREDENTIAL_ECHO_EFFECT, "completed");
            }
            if (!projectable || echoedCredential) {
              return { status: "reconcile", toolResults: Object.freeze(toolResults) };
            }
          }
          toolResult =
            invocation.status === "completed"
              ? {
                  status: "completed",
                  operation: "mcp-tool",
                  value: echoed?.value ?? invocation.value,
                  ...(echoed?.notice === undefined ? {} : { notice: echoed.notice }),
                }
              : signal?.aborted
                ? notRunResult()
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
          // Addresses in the command become real files before review and approval see it.
          let prepared: PreparedCommand | undefined;
          let refused: string | undefined;
          try {
            prepared = admitted.tools.prepareCommand?.(checkedCall);
          } catch (error) {
            refused =
              error instanceof AddressError ? error.message : "an address could not be used";
          }
          if (refused !== undefined) {
            toolResult = { status: "denied", reason: "policy", detail: refused };
          } else {
            toolResult = await commandExecutor.execute({
              call: prepared?.call ?? checkedCall,
              requestId,
              ...(signal ? { signal } : {}),
            });
            const note = prepared?.finish();
            if (note !== undefined && toolResult.status === "completed")
              toolResult = { ...toolResult, stderr: `${toolResult.stderr}\n${note}` };
          }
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
      } else if (isOverlapping(call)) {
        toolResult = await (overlapped.get(call.callId) ?? runOverlapping(admitted, call, signal));
      } else if (call.kind === "edit") {
        toolResult = await admitted.tools.edit({
          callId: call.callId,
          path: call.path,
          expectedRevision: call.expectedRevision,
          replacement: call.replacement,
        });
      } else {
        const write = admitted.tools.write;
        // An exec-tier address acts on a running command: it asks the person like a command does.
        const approved =
          admitted.tools.writeTier?.(call.path) !== "exec" ||
          (commandExecutor?.decide !== undefined &&
            requestId !== undefined &&
            (await commandExecutor.decide({
              call: {
                kind: "command",
                callId: `${call.callId}-exec`,
                executable: realPath(process.execPath),
                argv: ["write", call.path, call.content],
                cwd: ".",
                why: `The model asks to write to ${call.path}, which acts on a running command; the text is the last argument`,
              },
              requestId,
              ...(signal ? { signal } : {}),
            })));
        toolResult = !approved
          ? {
              status: "denied",
              reason: "policy",
              detail: `writing to ${call.path} needs the person's approval or a command grant for the runtime`,
            }
          : write
            ? await write({
                callId: call.callId,
                path: call.path,
                mode: call.mode,
                expectedRevision: call.expectedRevision,
                content: call.content,
              })
            : { status: "denied", reason: "policy" };
      }
    } catch {
      return { status: "reconcile", toolResults: Object.freeze(toolResults) };
    }
    if (
      signal?.aborted &&
      ((toolResult.status === "denied" && toolResult.reason === "approval") ||
        (toolResult.status === "reconcile" &&
          journal &&
          (await effectCancelled(journal, admitted.admission.scope, call.callId))))
    ) {
      // The stop cancelled this call before it ran (for example at its approval prompt).
      toolResult = notRunResult();
    }
    toolResults.push(Object.freeze({ callId: call.callId, result: toolResult }));
    if (toolResult.status === "reconcile") {
      return { status: "reconcile", toolResults: Object.freeze(toolResults) };
    }
  }
  if (await drain()) return unsettledBatch();
  return { status: "completed", toolResults: Object.freeze(toolResults) };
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
