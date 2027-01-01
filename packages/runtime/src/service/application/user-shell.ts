import { commandShell } from "../../commands/command-platform.ts";
import { sanitizeCommandOutput } from "../../commands/command-review.ts";
import { completeLength } from "../../commands/job-output.ts";
import { randomUUID } from "node:crypto";
import { MAX_SHELL_COMMAND } from "../../sessions/user-shell.ts";
import { readableOutput } from "../../sessions/retained-call.ts";
import { notify } from "./rpc-frames.ts";
import { initialSession, appendEvent } from "./session-state.ts";
import type { PrivateRuntimeSnapshot } from "./types.ts";
import type { RuntimeContext } from "./context.ts";
import { joinPrivate, knownTo } from "./private-work.ts";
import { approveCommandsIn, ownersOf, type FolderOwners } from "./folder-owners.ts";
import { shellHistoryId } from "../../storage/session-purge.ts";

const refusedShell = (reason: string) => ({ status: "refused" as const, reason });

export function installUserShell(ctx: RuntimeContext): void {
  ctx.startUserShell = startUserShell;

  let userShellNotice: ReturnType<typeof setTimeout> | undefined;
  const announceUserShell = (now: boolean): void => {
    if (now) clearTimeout(userShellNotice);
    else if (userShellNotice !== undefined) return;
    const send = () => {
      userShellNotice = undefined;
      notify(ctx.fanout, "runtime.shell.updated", {});
    };
    if (now) send();
    else userShellNotice = setTimeout(send, 100);
  };
  /** Denies the command approvals still waiting for the operation `runId`, so nothing blocks on them. */
  const denyPendingApprovals = (runId: string): void => {
    for (const [approvalId, record] of ctx.approvalRecords) {
      if (record.execution.runId !== runId || record.receipt !== undefined) continue;
      record.settle("denied");
      ctx.approvalRecords.delete(approvalId);
    }
  };
  /**
   * Runs the user's own shell line through the same command path as the model's commands: the
   * grants and the approval mode decide whether it runs, and output streams into the transcript.
   * The line goes to the command shell with `-c` and the empty environment every command here gets.
   */
  async function startUserShell(
    connectionId: string,
    command: string,
    addToContext: boolean,
  ): Promise<
    | { readonly status: "started"; readonly id: string }
    | { readonly status: "refused"; readonly reason: string }
  > {
    if (command.trim() === "" || command.length > MAX_SHELL_COMMAND || command.includes("\0"))
      return refusedShell("that is not a valid shell command");
    if (ctx.options.commandPolicy === undefined)
      return refusedShell("this runtime does not run commands");
    const shell = commandShell();
    if ("why" in shell) return refusedShell(shell.why);
    // The line runs in the window's folder, under that folder's grants.
    let folder: FolderOwners;
    try {
      folder = await ownersOf(ctx, ctx.workspaceOf(connectionId));
    } catch (error) {
      return refusedShell(error instanceof Error ? error.message : String(error));
    }
    if (ctx.userShellRun !== undefined) return refusedShell("a shell command is already running");
    const current = ctx.windowOf(connectionId).session;
    const profileId = current.profile.id;
    const sessionId = current.identity.sessionId;
    const loaded = ctx.profileCatalog.loadProfile(profileId);
    if (loaded?.status !== "available") return refusedShell("the profile is unavailable");
    const id = randomUUID();
    const controller = new AbortController();
    const signal = controller.signal;
    ctx.userShellRun = {
      id,
      controller,
      sessionId,
      clientId: ctx.clientInstances.get(connectionId),
    };
    let runId: string | undefined;
    try {
      const identity = {
        runtimeId: current.identity.runtimeId,
        historyId: shellHistoryId(sessionId),
        sessionId: randomUUID(),
      };
      const scope = { identity, clientId: "user-shell", submissionId: id };
      const message = { text: `Run the user's shell command: ${command}` };
      const result = await ctx.mcpAdmission.admit({ scope, profileId, message });
      if (result.status !== "admitted") throw new Error("shell command admission failed");
      const control = initialSession(ctx.stateDirectory, loaded.definition, false, identity);
      const execution = control.execution;
      runId = execution.runId;
      joinPrivate(ctx, identity.sessionId, sessionId);
      joinPrivate(ctx, runId, sessionId);
      const admitted = {
        admission: result.admission,
        execution,
        grantAuthority: await folder.grants.enforcement.capture(profileId),
      };
      const conversation = { ...scope, profileId };
      await ctx.journal.conversation.appendRecord({
        ...conversation,
        recordId: "shell",
        kind: "user-message",
        content: message,
      });
      await ctx.journal.conversation.captureRequestCut({
        ...conversation,
        requestId: "shell",
        providerId: "user-shell",
        accountBindingId: "private-user-control",
      });
      appendEvent(control, {
        kind: "submission.accepted",
        submissionId: id,
        clientId: scope.clientId,
        disposition: "started",
        execution,
      });
      ctx.mcpCommandOperations.set(execution.runId, {
        session: control,
        sessionId,
        execution,
        submissionId: id,
      });
      ctx.commandApprovalChannels.set(execution.runId, { scope, sendFrame: ctx.fanout, signal });
      const denyPending = () => denyPendingApprovals(execution.runId);
      signal.addEventListener("abort", denyPending, { once: true });
      const decoder = new TextDecoder();
      let pending = "";
      const show = (text: string) => {
        const shown = sanitizeCommandOutput(text, false, (value) =>
          ctx.redactor.text("transcript", value),
        );
        ctx.userShell.append(id, readableOutput(shown.text));
      };
      const executor = folder.commands.createTurnExecutor({
        admitted,
        journal: ctx.journal,
        approval: ctx.commandApprovalOptionsFor(profileId),
        grants: folder.grants.enforcement,
        ...(ctx.usageReceipts === undefined ? {} : { usageReceipts: ctx.usageReceipts }),
        requestUserApproval: approveCommandsIn(ctx, folder),
        isCurrentOperation: () => !signal.aborted,
        session: {
          maxPendingStdinBytes: 1,
          onStdout: (chunk) => {
            pending += decoder.decode(chunk, { stream: true });
            const ready = completeLength(pending);
            if (ready === 0) return;
            show(pending.slice(0, ready));
            pending = pending.slice(ready);
            announceUserShell(false);
          },
          // The line is the whole input; nothing is typed to it afterwards.
          onSession: (owned) => owned.closeInput(),
        },
      });
      ctx.userShell.start({ id, sessionId, command, addToContext });
      announceUserShell(true);
      const startedAt = Date.now();
      void (async () => {
        let settled: {
          status: "completed" | "failed" | "cancelled";
          exitCode: number | null;
          output?: string;
        } = {
          status: "failed",
          exitCode: null,
        };
        try {
          const outcome = await executor.execute({
            requestId: "shell",
            signal,
            call: {
              kind: "command",
              callId: id,
              executable: shell.path,
              argv: ["-c", command],
              cwd: ".",
              why: message.text,
            },
          });
          if (outcome.status === "completed") {
            settled = {
              status: outcome.exitCode === 0 ? "completed" : "failed",
              exitCode: outcome.exitCode,
              output: readableOutput(`${outcome.stdout}${outcome.stderr}`),
            };
            await ctx.journal.conversation.completeSubmission(conversation);
          } else if (outcome.status === "failed") {
            settled = {
              status: "failed",
              exitCode: null,
              output: readableOutput(`${outcome.stdout}${outcome.stderr}`),
            };
          } else if (outcome.status === "denied") {
            settled = {
              status: signal.aborted ? "cancelled" : "failed",
              exitCode: null,
              output: `Not run: denied by ${outcome.reason}.`,
            };
          } else {
            settled = { status: signal.aborted ? "cancelled" : "failed", exitCode: null };
          }
        } catch {
          settled = { status: signal.aborted ? "cancelled" : "failed", exitCode: null };
        } finally {
          denyPendingApprovals(execution.runId);
          signal.removeEventListener("abort", denyPending);
          ctx.mcpCommandOperations.delete(execution.runId);
          ctx.commandApprovalChannels.delete(execution.runId);
          if (pending !== "") show(pending);
          ctx.userShell.finish(id, { ...settled, durationMs: Date.now() - startedAt });
          if (ctx.userShellRun?.id === id) ctx.userShellRun = undefined;
          announceUserShell(true);
        }
      })();
      return { status: "started", id };
    } catch {
      if (runId !== undefined) {
        denyPendingApprovals(runId);
        ctx.mcpCommandOperations.delete(runId);
        ctx.commandApprovalChannels.delete(runId);
      }
      if (ctx.userShellRun?.id === id) ctx.userShellRun = undefined;
      return refusedShell("the runtime could not start the command");
    }
  }
  const activeStopSnapshot = (connectionId: string): PrivateRuntimeSnapshot["activeStop"] => {
    const known = knownTo(ctx, connectionId);
    for (const active of ctx.activeTurns.values()) {
      if (!known(active.identity.sessionId)) continue;
      return {
        identity: active.identity,
        submissionId: active.submissionId,
        execution: active.execution,
        status: active.controller.signal.aborted ? "stopping" : "active",
      };
    }
    return undefined;
  };
  ctx.activeStopSnapshot = activeStopSnapshot;
}
