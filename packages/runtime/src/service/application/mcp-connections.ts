import { DEFAULT_MCP_CLIENT_POLICY } from "../../mcp/client-policy.ts";
import { createMcpClientHandlers, type McpClientServices } from "../../mcp/client-handlers.ts";
import { askDialog } from "../../tools/dialog.ts";
import { McpOAuth } from "../../mcp/oauth.ts";
import { McpCredentials } from "../../mcp/credentials.ts";
import { resolveEffectiveMcpSettings } from "../../mcp/settings.ts";
import { DEFAULT_MCP_BUDGET, McpConnectionRuntime } from "../../mcp/connection-runtime.ts";
import { sharedMcpConnections } from "../../mcp/shared-connections.ts";
import { RuntimeSubmissionAdmission } from "../../sessions/admission.ts";
import type { OwnedSession } from "../../commands/process-runner.ts";
import { randomUUID } from "node:crypto";
import { initialSession, appendEvent } from "./session-state.ts";
import type { RuntimeContext } from "./context.ts";
import { joinPrivate } from "./private-work.ts";
import { approveCommandsIn, type FolderOwners } from "./folder-owners.ts";
import { sessionFolder } from "./queue-folders.ts";
import type { SessionContext } from "./runtime-state.ts";

export function installMcpConnections(ctx: RuntimeContext): void {
  const mcpAdmission = new RuntimeSubmissionAdmission({
    profiles: ctx.profileCatalog,
    journal: ctx.journal,
  });
  ctx.mcpAdmission = mcpAdmission;
  const mcpCredentials = new McpCredentials(ctx.stateDirectory, ctx.workspaceDirectory);
  ctx.mcpCredentials = mcpCredentials;
  ctx.redactor.watchStored(mcpCredentials.source);
  const mcpOAuth = new McpOAuth({ credentials: mcpCredentials });
  ctx.mcpOAuth = mcpOAuth;
  ctx.mcpBudget = DEFAULT_MCP_BUDGET;
  ctx.mcpClient = DEFAULT_MCP_CLIENT_POLICY;
  ctx.folderMcp = new Map();
  ctx.mcpFor = (folder) => mcpConnectionsIn(ctx, folder);
  ctx.mcpConnections = mcpConnectionsIn(ctx, {
    workspace: ctx.launchWorkspace,
    grants: ctx.grantService,
    commands: ctx.commandExecution,
    addedRoots: ctx.addedRoots,
  });
}

/** Reconciles every built folder's MCP connections with what is configured now. */
export async function reconcileMcp(ctx: RuntimeContext): Promise<void> {
  await Promise.all([...ctx.folderMcp.values()].map((mcp) => mcp.reconcile()));
}

/**
 * The folder's MCP connections: its servers, started in the folder under its grants, told the
 * folder and its added directories as roots. Credentials and OAuth are shared by every folder.
 */
function mcpConnectionsIn(
  ctx: RuntimeContext,
  folder: Pick<FolderOwners, "workspace" | "grants" | "commands" | "addedRoots">,
): McpConnectionRuntime {
  const { mcpCredentials } = ctx;
  const { workspace } = folder;
  // The launch folder's questions go to any window; another folder's to its own windows.
  const windows = () =>
    [...ctx.windows.values()].filter(
      (window) =>
        workspace === ctx.launchWorkspace || window.workspace?.identity === workspace.identity,
    );
  /** The private session at work in the folder: a server's question may come from what it does. */
  const privateRun = () =>
    [...ctx.activeTurns.values()].find(
      ({ identity }) =>
        ctx.privateWork.has(identity.sessionId) &&
        sessionFolder(ctx, identity.sessionId) === workspace.identity,
    )?.session;
  const clientServices: McpClientServices = {
    policy: () => ctx.mcpClient,
    folders: async () => [workspace.directory, ...(await folder.addedRoots())],
    // A question appears in the session entered last, a private one only when it is at work or alone.
    dialog: (serverId, spec, signal) => {
      const latest = windows()
        .toSorted((a, b) => b.generation - a.generation)
        .map((window) => window.session);
      const asked = privateRun() ?? ordinaryFirst(ctx, latest)[0] ?? ctx.seed;
      return askDialog({
        broker: ctx.runTools.asks,
        sink: (event) => appendEvent(asked, event, ctx.fanout),
        identity: asked.identity,
        origin: { id: serverId, origin: "mcp" },
        spec,
        signal,
      });
    },
    rootsConsent: new Map(),
  };
  const mcpConnections = new McpConnectionRuntime({
    budget: () => ctx.mcpBudget,
    idleStopMinutes: () => ctx.mcpClient.idleStopMinutes,
    foldThreshold: () => ctx.mcpClient.namespaceThreshold,
    shared: () => (ctx.mcpClient.shared ? sharedMcpConnections : undefined),
    notifications: () => ({
      enabled: ctx.mcpClient.notifications,
      debounceMs: ctx.mcpClient.notificationDebounceMs,
    }),
    client: (profileId, server) => createMcpClientHandlers(profileId, server, clientServices),
    workspaceIdentity: workspace.identity,
    credential: (profileId, server) => mcpCredentials.read(profileId, server),
    envRevision: (profileId, server) => mcpCredentials.envRevision(profileId, server),
    settings: (profileId) => {
      if (!workspace.identityIsCurrent()) throw new Error("runtime workspace identity changed");
      return resolveEffectiveMcpSettings(
        ctx.mcpSettingsStore.read(),
        workspace.identity,
        profileId,
      );
    },
    launch: mcpLauncher(ctx, folder, (profileId, askedIn) => {
      const shown =
        workspace === ctx.launchWorkspace
          ? [...ctx.shownSessions()]
          : windows().map((window) => window.session);
      return (
        shown.find((session) => session.identity.sessionId === askedIn) ??
        ordinaryFirst(ctx, shown).find((session) => session.profile.id === profileId) ??
        ctx.seed
      ).identity.sessionId;
    }),
  });
  ctx.folderMcp.set(workspace.identity, mcpConnections);
  return mcpConnections;
}

const ordinaryFirst = (ctx: RuntimeContext, sessions: readonly SessionContext[]) =>
  sessions.toSorted(
    (a, b) =>
      Number(ctx.privateWork.has(a.identity.sessionId)) -
      Number(ctx.privateWork.has(b.identity.sessionId)),
  );

type McpLaunch = ConstructorParameters<typeof McpConnectionRuntime>[0]["launch"];

/**
 * Starts an MCP server's command in `folder` under its grants and approvals. `approvalSession`
 * names the session a launch of that profile, wanted by the session `askedIn`, asks its command approval in. `approvedByPerson`
 * takes a yes someone already gave about a server's command line.
 */
export function mcpLauncher(
  ctx: RuntimeContext,
  folder: Pick<FolderOwners, "workspace" | "grants" | "commands" | "addedRoots">,
  approvalSession: (profileId: string, askedIn: string | undefined) => string,
  approvedByPerson?: (serverId: string) => boolean,
): McpLaunch {
  const { mcpAdmission, mcpCredentials } = ctx;
  return async ({ profileId, server, signal, isCurrent, onStdout, askedIn: wantedBy }) => {
    const loaded = ctx.profileCatalog.loadProfile(profileId);
    if (loaded?.status !== "available") throw new Error("profile is unavailable");
    const identity = {
      runtimeId: ctx.seed.identity.runtimeId,
      historyId: `mcp-control:${randomUUID()}`,
      sessionId: randomUUID(),
    };
    const scope = { identity, clientId: "mcp-control", submissionId: randomUUID() };
    const message = {
      text: `Connect configured MCP server ${server.id}. This launches the configured command, not a model conversation.`,
    };
    const result = await mcpAdmission.admit({ scope, profileId, message });
    if (result.status !== "admitted") throw new Error("MCP control admission failed");
    const control = initialSession(ctx.stateDirectory, loaded.definition, false, identity);
    const execution = control.execution;
    const admitted = {
      admission: result.admission,
      execution,
      grantAuthority: await folder.grants.enforcement.capture(profileId),
    };
    const conversation = { ...scope, profileId };
    await ctx.journal.conversation.appendRecord({
      ...conversation,
      recordId: "connect",
      kind: "user-message",
      content: message,
    });
    await ctx.journal.conversation.captureRequestCut({
      ...conversation,
      requestId: "connect",
      providerId: "mcp-control",
      accountBindingId: "private-user-control",
    });
    appendEvent(control, {
      kind: "submission.accepted",
      submissionId: scope.submissionId,
      clientId: scope.clientId,
      disposition: "started",
      execution,
    });
    const askedIn = approvalSession(profileId, wantedBy);
    joinPrivate(ctx, identity.sessionId, askedIn);
    joinPrivate(ctx, execution.runId, askedIn);
    ctx.mcpCommandOperations.set(execution.runId, {
      session: control,
      sessionId: askedIn,
      execution,
      submissionId: scope.submissionId,
    });
    ctx.commandApprovalChannels.set(execution.runId, { scope, sendFrame: ctx.fanout, signal });
    const cancel = () => {
      for (const [id, record] of ctx.approvalRecords) {
        if (record.execution.runId !== execution.runId || record.receipt !== undefined) continue;
        record.settle("denied");
        ctx.approvalRecords.delete(id);
      }
    };
    signal.addEventListener("abort", cancel, { once: true });
    let acquired = false;
    let resolveSession!: (session: OwnedSession) => void;
    let rejectSession!: (reason: unknown) => void;
    const ready = new Promise<OwnedSession>((resolveReady, rejectReady) => {
      resolveSession = resolveReady;
      rejectSession = rejectReady;
    });
    const approve = approveCommandsIn(ctx, folder);
    const executor = folder.commands.createTurnExecutor({
      admitted,
      journal: ctx.journal,
      approval: ctx.commandApprovalOptionsFor(profileId),
      grants: folder.grants.enforcement,
      ...(ctx.usageReceipts === undefined ? {} : { usageReceipts: ctx.usageReceipts }),
      // A yes already given stands for this question, never for a command policy holds for a person.
      requestUserApproval: (prompt, action) =>
        prompt.personMustDecide === undefined &&
        !folder.commands.holdsForPerson(action) &&
        approvedByPerson?.(server.id) === true
          ? { status: "approved", binding: prompt.bindings.decision, approvalId: randomUUID() }
          : approve(prompt, action),
      isCurrentOperation: () => !signal.aborted && isCurrent(),
      session: {
        maxPendingStdinBytes: 1024 * 1024,
        longLived: true,
        onStdout,
        onSession: (owned) => {
          acquired = true;
          resolveSession(owned);
        },
      },
    });
    const env = mcpCredentials.readEnv(profileId, server);
    let commandOutcome: "completed" | "unknown" = "unknown";
    const settled = (async () => {
      try {
        const outcome = await executor.execute({
          requestId: "connect",
          signal,
          call: {
            kind: "command",
            callId: scope.submissionId,
            executable: server.transport.command,
            argv: server.transport.argv,
            secretEnvironment: env,
            cwd: ".",
            why: message.text,
          },
        });
        if (!acquired) rejectSession(new Error(`MCP command launch ${outcome.status}`));
        commandOutcome = outcome.status === "reconcile" ? "unknown" : "completed";
        return commandOutcome;
      } finally {
        cancel();
        signal.removeEventListener("abort", cancel);
        ctx.mcpCommandOperations.delete(execution.runId);
        ctx.commandApprovalChannels.delete(execution.runId);
        // An interrupted server can be cleaned up while its command effects remain unknown.
        if (commandOutcome === "completed")
          await ctx.journal.conversation.completeSubmission(conversation);
      }
    })();
    void settled.catch(rejectSession);
    try {
      return { session: await ready, settled, env };
    } catch (error) {
      await settled;
      throw error;
    }
  };
}
