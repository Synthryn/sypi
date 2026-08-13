import {
  ConfirmDialog,
  Form,
  Picker,
  type AgentManager,
  type ChildMessage,
  type ExtensionContext,
  type FormTheme,
  type PermDecision,
  type PermQuery,
  type PickerTheme,
  type RemoteAgentCommand,
  type SubagentAgentRecord,
  type SubagentMergeResult,
  describeQuery,
  legend,
  modalComponent,
  modalOverlayOptions,
  remoteAgentRegistry,
} from "@synthryn/sypi-coding-agent/extension-api";

type CurrentContext = () => ExtensionContext | undefined;
type UiTheme = ExtensionContext["ui"]["theme"];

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
] as const;

function pickerTheme(theme: UiTheme): PickerTheme {
  return {
    selectedPrefix: (text): string => theme.fg("accent", text),
    selectedText: (text): string => theme.fg("accent", text),
    description: (text): string => theme.fg("muted", text),
    scrollInfo: (text): string => theme.fg("muted", text),
    noMatch: (text): string => theme.fg("muted", text),
    title: (text): string => theme.bold(theme.fg("accent", text)),
    legend: (text): string => theme.fg("dim", text),
    emptyState: (text): string => theme.fg("muted", text),
  };
}

function formTheme(theme: UiTheme): FormTheme {
  return {
    ...pickerTheme(theme),
    label: (text, focused): string =>
      focused ? theme.bold(theme.fg("accent", text)) : theme.bold(text),
    value: (text, focused): string =>
      focused ? theme.fg("accent", text) : theme.fg("muted", text),
    fieldDescription: (text): string => theme.fg("muted", text),
    error: (text): string => theme.fg("error", text),
    action: (text, enabled): string =>
      enabled ? theme.bold(theme.fg("accent", text)) : theme.fg("dim", text),
    legend: (text): string => theme.fg("dim", text),
  };
}

function sharedTuiAvailable(ctx: ExtensionContext): boolean {
  return ctx.hasUI && ctx.mode === "tui";
}

function sharedModalOverlay() {
  return modalOverlayOptions("normal", {
    columns: process.stdout.columns,
    rows: process.stdout.rows,
  });
}

async function selectPermission(
  ctx: ExtensionContext,
  title: string,
  options: readonly string[],
): Promise<string> {
  const native = async (): Promise<string> =>
    (await ctx.ui.select(title, [...options])) ?? "deny once";
  if (!sharedTuiAvailable(ctx)) return native();
  const selected = await ctx.ui.custom<string | undefined>(
    (_tui, theme, _keybindings, done) => {
      const picker = new Picker<string>({
        items: options.map((value) => ({ value, label: value })),
        theme: pickerTheme(theme),
        maxVisibleRows: Math.min(Math.max(options.length, 1), 12),
        legend: false,
        onSelect: (selection): void => done(selection.value),
        onCancel: (): void => done(undefined),
      });
      return modalComponent(picker, {
        title,
        theme,
        legend: legend({
          bindings: PICKER_BINDINGS,
          style: (text): string => theme.fg("dim", text),
        }),
      });
    },
    { overlay: true, overlayOptions: sharedModalOverlay },
  );
  return selected ?? "deny once";
}

async function confirmChoice(
  ctx: ExtensionContext,
  title: string,
  message: string,
): Promise<boolean> {
  if (!sharedTuiAvailable(ctx)) return ctx.ui.confirm(title, message);
  const result = await ctx.ui.custom<boolean | undefined>(
    (_tui, theme, _keybindings, done) =>
      new ConfirmDialog<boolean>({
        title,
        message,
        severity: "permission",
        theme,
        confirmLabel: "yes",
        cancelLabel: "no",
        confirmValue: true,
        onResult: (selection): void => done(selection.action === "confirm"),
      }),
    { overlay: true, overlayOptions: sharedModalOverlay },
  );
  return result ?? false;
}

async function inputResponse(ctx: ExtensionContext, title: string): Promise<string | undefined> {
  if (!sharedTuiAvailable(ctx)) return ctx.ui.input(title);
  return ctx.ui.custom<string | undefined>(
    (tui, theme, _keybindings, done) => {
      const fields = [
        {
          kind: "text",
          key: "response",
          label: "response",
          initialValue: "",
        },
      ] as const;
      const form = new Form({
        fields,
        theme: formTheme(theme),
        requestRender: (): void => tui.requestRender(),
        onSubmit: (values): void => done(values.response),
        onCancel: (): void => done(undefined),
      });
      return modalComponent(form, { title, theme });
    },
    { overlay: true, overlayOptions: sharedModalOverlay },
  );
}

function contextSessionId(ctx: ExtensionContext): string | undefined {
  const manager = ctx.sessionManager as unknown as { getSessionId?: unknown };
  return typeof manager.getSessionId === "function"
    ? (manager.getSessionId.call(ctx.sessionManager) as string)
    : undefined;
}

export async function requestAgentPermission(
  record: SubagentAgentRecord,
  query: PermQuery,
  currentContext: CurrentContext,
  emitBlocked: (description: string) => void,
): Promise<PermDecision> {
  emitBlocked(describeQuery(query));
  const ctx = currentContext();
  if (ctx === undefined) return "deny";
  const local = async (): Promise<string> => {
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

export async function requestAgentMessage(
  record: SubagentAgentRecord,
  message: ChildMessage,
  currentContext: CurrentContext,
): Promise<string | void> {
  const ctx = currentContext();
  if (message.kind === "progress") {
    ctx?.ui.notify(`subagent ${record.name}: ${message.text}`, "info");
    return;
  }
  if (ctx === undefined) return "";
  const local = async (): Promise<string> => {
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

interface RemoteProviderOptions {
  readonly ctx: ExtensionContext;
  readonly manager: AgentManager;
  readonly currentContext: CurrentContext;
  readonly availableAgents: () => string[];
  readonly currentAgent: () => string;
  readonly spawn: (
    name: string,
    task: string,
    ctx: ExtensionContext,
    worktree: boolean,
    ticket?: string,
  ) => Promise<SubagentAgentRecord | string>;
  readonly use: (name: string, ctx: ExtensionContext) => Promise<void>;
}

export function registerRemoteAgentProvider(options: RemoteProviderOptions): () => void {
  const sessionId = contextSessionId(options.ctx);
  if (sessionId === undefined) return (): void => {};
  const command = async (input: RemoteAgentCommand): Promise<SubagentMergeResult> => {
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

export function invalidateRemoteAgents(ctx?: ExtensionContext): void {
  remoteAgentRegistry.invalidate(ctx === undefined ? undefined : contextSessionId(ctx));
}

export async function confirmRemoteModelSpawn(
  ctx: ExtensionContext,
  name: string,
  prompt: string,
): Promise<boolean> {
  const local = async (): Promise<string> =>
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
