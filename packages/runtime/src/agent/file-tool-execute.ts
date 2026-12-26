import type { PluginHookTool } from "../../../protocol/src/plugin-hooks-contract.ts";
import { realpathSync } from "node:fs";
import { mcpHookTool } from "./mcp-hook-tool.ts";
import {
  hasRequestTransforms,
  RequestTransformRefusal,
  transformToolCall,
} from "../plugins/request-transforms.ts";
import { isReadOnlySubmission, isUnattendedSubmission } from "../sessions/admission-ceiling.ts";
import { withholdEnvEcho } from "../mcp/env-echo.ts";
import { noteRefusal } from "../sessions/unattended-refusals.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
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
import { gateToolCall, toolApprovalActive } from "./tool-approval.ts";
import {
  type AdmittedSubmission,
  type FileTurnToolResult,
  mcpValueReflectsCredential,
  selectedMcpCredentials,
  sessionKey,
} from "./file-turn-core.ts";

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
const SEARCH_EXTRAS = ["regex", "caseInsensitive", "before", "after", "gitignore", "skip"] as const;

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
  try {
    return await runBatchCalls(
      admitted,
      calls,
      toolResults,
      overlapped,
      signal,
      commandExecutor,
      requestId,
      journal,
      activity,
    );
  } finally {
    await Promise.allSettled(overlapped.values());
  }
}

async function runBatchCalls(
  admitted: AdmittedSubmission,
  calls: readonly FileToolCall[],
  toolResults: FileTurnToolResult[],
  // Read-only calls of a run start together and are answered in call order.
  overlapped: Map<string, Promise<ManagedFileToolResult>>,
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
      let unsettled = false;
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
                  ? signal?.aborted
                    ? notRunResult()
                    : { status: "denied", reason: "policy" }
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
            if (invocation.diagnostic !== undefined)
              toolResults.push({
                callId: call.callId,
                result: {
                  status: "reconcile",
                  reason: "outcome-unknown",
                  diagnostic: withholdEnvEcho(invocation.diagnostic, binding.envEcho).value,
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
              binding.catalogue.stale !== true &&
              binding.catalogue.entries?.includes(binding.entry) === true &&
              !signal?.aborted;
            const echoedCredential = (selectedMcpCredentials.get(binding) ?? []).some(
              (credential) => mcpValueReflectsCredential(invocation.value, credential),
            );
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
          const echoed =
            invocation.status === "completed"
              ? withholdEnvEcho(invocation.value, binding.envEcho)
              : undefined;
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
                executable: realpathSync(process.execPath),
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
  return { status: "completed", toolResults: Object.freeze(toolResults) };
}

function failureReason(journal: Journal | undefined, cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const redacted = builtinRedact(raw);
  const text = runToolsFor(journal)?.redactor.text("transcript", redacted) ?? redacted;
  return clip(text.trim(), 300) || "The tool call failed";
}

/** Cuts at the last word boundary within `max` characters and marks the cut with an ellipsis. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = text.slice(0, max - 1);
  const space = head.search(/\s\S*$/u);
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** Not run because the user stopped the task; distinct from a policy denial. */
function notRunResult(): McpToolResult {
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
