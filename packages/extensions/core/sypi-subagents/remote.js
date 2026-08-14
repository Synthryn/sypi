import {
  ConfirmDialog,
  Form,
  Picker,
  createFormTheme,
  createPickerTheme,
  describeQuery,
  legend,
  modalComponent,
  modalOverlayOptions,
  remoteAgentRegistry,
} from "@synthryn/sypi-coding-agent/extension-api";
const PICKER_BINDINGS = [
  {
    kind: "move",
    capability: "cursor",
    keys: [
      ["\x1b[A", -1],
      ["\x1b[B", 1],
    ],
    keyHint: "↑↓",
    pointers: ["wheel", "hover"],
    pointerHint: "wheel",
    action: "move",
  },
  {
    kind: "activate",
    capability: "commit",
    keys: [["\r", 0]],
    keyHint: "enter",
    pointers: ["click"],
    pointerHint: "click",
    action: "choose",
  },
  {
    kind: "cancel",
    capability: "dismiss",
    keys: [
      ["\x1b", 0],
      ["q", 0],
    ],
    keyHint: "q/esc",
    pointers: ["outside"],
    pointerHint: "",
    action: "close",
  },
];
function sharedTuiAvailable(ctx) {
  return ctx.hasUI && ctx.mode === "tui";
}
function sharedModalOverlay() {
  return modalOverlayOptions("small", {
    columns: process.stdout.columns,
    rows: process.stdout.rows,
  });
}
async function selectPermission(ctx, title, options) {
  const native = async () => (await ctx.ui.select(title, [...options])) ?? "deny once";
  if (!sharedTuiAvailable(ctx)) return native();
  const selected = await ctx.ui.custom(
    (_tui, theme, _keybindings, done) => {
      const picker = new Picker({
        items: options.map((value) => ({ value, label: value })),
        theme: createPickerTheme(theme),
        maxVisibleRows: Math.min(Math.max(options.length, 1), 12),
        legend: false,
        onSelect: (selection) => done(selection.value),
        onCancel: () => done(undefined),
      });
      return modalComponent(picker, {
        title,
        theme,
        size: "small",
        legend: legend({
          bindings: PICKER_BINDINGS,
          style: (text) => theme.fg("dim", text),
        }),
      });
    },
    { overlay: true, overlayOptions: sharedModalOverlay },
  );
  return selected ?? "deny once";
}
async function confirmChoice(ctx, title, message) {
  if (!sharedTuiAvailable(ctx)) return ctx.ui.confirm(title, message);
  const result = await ctx.ui.custom(
    (_tui, theme, _keybindings, done) =>
      new ConfirmDialog({
        title,
        message,
        severity: "permission",
        theme,
        confirmLabel: "yes",
        cancelLabel: "no",
        confirmValue: true,
        onResult: (selection) => done(selection.action === "confirm"),
      }),
    { overlay: true, overlayOptions: sharedModalOverlay },
  );
  return result ?? false;
}
async function inputResponse(ctx, title) {
  if (!sharedTuiAvailable(ctx)) return ctx.ui.input(title);
  return ctx.ui.custom(
    (tui, theme, _keybindings, done) => {
      const fields = [
        {
          kind: "text",
          key: "response",
          label: "response",
          initialValue: "",
        },
      ];
      const form = new Form({
        fields,
        theme: createFormTheme(theme),
        requestRender: () => tui.requestRender(),
        onSubmit: (values) => done(values.response),
        onCancel: () => done(undefined),
      });
      return modalComponent(form, { title, theme, size: "small" });
    },
    { overlay: true, overlayOptions: sharedModalOverlay },
  );
}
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
      return await selectPermission(
        ctx,
        `subagent ${record.name} — allow ${describeQuery(query)}?`,
        ["allow once", "deny once", "always allow", "always deny"],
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
        return (await confirmChoice(ctx, `subagent ${record.name}`, message.text)) ? "yes" : "no";
      }
      return (await inputResponse(ctx, `subagent ${record.name}: ${message.text}`)) ?? "";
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
  const local = async () =>
    (await confirmChoice(ctx, "confirm paid model", prompt)) ? "yes" : "no";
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
