import { describeQuery, remoteAgentRegistry } from "@synthryn/sypi-coding-agent/extension-api";
function contextSessionId(ctx) {
  const manager = ctx.sessionManager;
  return typeof manager.getSessionId === "function"
    ? manager.getSessionId.call(ctx.sessionManager)
    : undefined;
}
export async function requestAgentPermission(record, query, currentContext, emitBlocked) {
  emitBlocked(describeQuery(query));
  const ctx = currentContext();
  if (ctx === undefined) return "deny";
  const local = async () => {
    try {
      return (
        (await ctx.ui.select(`subagent ${record.name} — allow ${describeQuery(query)}?`, [
          "allow once",
          "deny once",
          "always allow",
          "always deny",
        ])) ?? "deny once"
      );
    } catch {
      return "deny once";
    }
  };
  const sessionId = contextSessionId(ctx);
  const choice =
    sessionId === undefined
      ? await local()
      : await remoteAgentRegistry.requestDecision(
          {
            sessionId,
            agentId: record.id,
            agentName: record.name,
            kind: "permission",
            prompt: `allow ${describeQuery(query)}?`,
            detail: query,
          },
          local,
        );
  return choice === "allow" || choice === "allow once" || choice === "always allow"
    ? "allow"
    : "deny";
}
export async function requestAgentMessage(record, message, currentContext) {
  const ctx = currentContext();
  if (message.kind === "progress") {
    ctx?.ui.notify(`subagent ${record.name}: ${message.text}`, "info");
    return;
  }
  if (ctx === undefined) return "";
  const local = async () => {
    try {
      if (message.kind === "confirm") {
        return (await ctx.ui.confirm(`subagent ${record.name}`, message.text)) ? "yes" : "no";
      }
      return (await ctx.ui.input(`subagent ${record.name}: ${message.text}`)) ?? "";
    } catch {
      return "";
    }
  };
  const sessionId = contextSessionId(ctx);
  if (sessionId === undefined) return local();
  return remoteAgentRegistry.requestDecision(
    {
      sessionId,
      agentId: record.id,
      agentName: record.name,
      kind: message.kind,
      prompt: message.text,
    },
    local,
  );
}
export function registerRemoteAgentProvider(options) {
  const sessionId = contextSessionId(options.ctx);
  if (sessionId === undefined) return () => {};
  const command = async (input) => {
    if (input.op === "use") {
      const current = options.currentContext();
      if (current === undefined || contextSessionId(current) !== sessionId)
        return { ok: false, reason: "session is no longer active" };
      if (!options.availableAgents().includes(input.name))
        return { ok: false, reason: `unknown agent: ${input.name}` };
      await options.use(input.name, current);
      return { ok: true };
    }
    if (input.op === "spawn") {
      const current = options.currentContext();
      if (current === undefined || contextSessionId(current) !== sessionId) {
        return { ok: false, reason: "session is no longer active" };
      }
      const result = await options.spawn(
        input.name,
        input.task,
        current,
        input.worktree,
        input.ticket,
      );
      return typeof result === "string" ? { ok: false, reason: result } : { ok: true };
    }
    if (input.op === "send") {
      return options.manager.post(input.agentId, input.text)
        ? { ok: true }
        : { ok: false, reason: "agent cannot receive messages" };
    }
    if (input.op === "cancel") {
      if (options.manager.status(input.agentId) === undefined) {
        return { ok: false, reason: "no such agent" };
      }
      options.manager.cancel(input.agentId);
      return { ok: true };
    }
    if (input.op === "rename") return options.manager.rename(input.agentId, input.name);
    if (input.op === "reorder") return options.manager.reorder(input.agentId, input.direction);
    if (input.op === "merge") return options.manager.merge(input.agentId);
    return options.manager.prune(input.agentId);
  };
  return remoteAgentRegistry.registerProvider({
    sessionId,
    snapshot: () => ({
      sessionId,
      cwd: options.ctx.cwd,
      activeAgent: options.currentAgent(),
      availableAgents: options.availableAgents().toSorted((a, b) => a.localeCompare(b)),
      records: options.manager.activity().timeline,
    }),
    command,
  });
}
export function invalidateRemoteAgents(ctx) {
  remoteAgentRegistry.invalidate(ctx === undefined ? undefined : contextSessionId(ctx));
}
export async function confirmRemoteModelSpawn(ctx, name, prompt) {
  const local = async () => ((await ctx.ui.confirm("confirm paid model", prompt)) ? "yes" : "no");
  const sessionId = contextSessionId(ctx);
  if (sessionId === undefined) return (await local()) === "yes";
  const response = await remoteAgentRegistry.requestDecision(
    {
      sessionId,
      agentId: `spawn:${name}`,
      agentName: name,
      kind: "confirm",
      prompt,
    },
    local,
  );
  return response === "yes";
}
