/**
 * sypi test harness — a zero-token deterministic fake `pi` + `ctx` driver.
 * Extensions script events/tool calls against it and assert side effects; all
 * filesystem state goes to a temporary owned state root, never real user state.
 */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorizeToolCall,
  type AuthorityRequest,
  type ContextRuntimeSnapshot,
  type ExtensionAPI,
  type ExtensionContext,
  resetAuthoritySession,
  resetToolAuthority,
} from "@synthryn/sypi-coding-agent";
import { getAgentDir } from "@synthryn/sypi-coding-agent/extension-api";

export interface TestToggleGate {
  readonly enabled?: readonly string[];
  readonly disabled?: readonly string[];
}

export interface TestProfile {
  readonly name: string;
  readonly extensions?: TestToggleGate;
}

/** Resolve a path inside the active harness's isolated product state. */
export function testStatePath(...segments: readonly string[]): string {
  return join(getAgentDir(), ...segments);
}

/** Persist the profile shape extension contract tests need without importing product internals. */
export function writeTestProfile(profile: TestProfile): void {
  const { name, ...body } = profile;
  const directory = testStatePath("profiles");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `${name}.json`), `${JSON.stringify(body, null, 2)}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** Read back a test profile's extension gate from isolated product state. */
export function readTestProfile(name: string): TestProfile | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(testStatePath("profiles", `${name}.json`), "utf8"));
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const extensions = parsed["extensions"];
  if (extensions === undefined) return { name };
  if (!isRecord(extensions)) return undefined;
  const enabled = extensions["enabled"];
  const disabled = extensions["disabled"];
  if (
    (enabled !== undefined && !isStringList(enabled)) ||
    (disabled !== undefined && !isStringList(disabled))
  ) {
    return undefined;
  }
  return {
    name,
    extensions: {
      ...(enabled === undefined ? {} : { enabled }),
      ...(disabled === undefined ? {} : { disabled }),
    },
  };
}

export interface ToolResultLike {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
}

export interface ToolResultPatch {
  content?: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
}

export interface RegisteredTool {
  name: string;
  label?: string;
  description: string;
  parameters: unknown;
  execute: (
    toolCallId: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: ((update: ToolResultPatch) => void) | undefined,
    ctx: ExtensionContext,
  ) => Promise<ToolResultLike>;
}

export interface RegisteredCommand {
  description?: string;
  commandPalette?: "inherited";
  hidden?: boolean;
  handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
}

export interface RegisteredShortcut {
  description?: string;
  handler: (ctx: ExtensionContext) => Promise<void> | void;
}

export interface RecordedNotification {
  message: string;
  level: string | undefined;
}

export interface RecordedConfirmation {
  title: string;
  message: string;
}

export interface RecordedMessage {
  customType?: string;
  content: unknown;
  options?: unknown;
}

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number;
  killed: boolean;
}

export interface CustomEntry {
  type: "custom";
  customType: string;
  data: unknown;
}

export interface BlockResult {
  block: true;
  reason?: string;
}

type Handler = (event: unknown, ctx: unknown) => unknown;

let initialAgentDir: string | undefined;
const activeHarnesses: Harness[] = [];

/** Cleans every harness left active by a test, newest first. */
export function cleanupActiveHarnesses(): void {
  for (const harness of activeHarnesses.toReversed()) harness.cleanup();
}

/** Pi's stale-ctx guard message (mirrors ExtensionRunner.invalidate's default). */
const STALE_CTX_MESSAGE =
  "This extension ctx is stale after session replacement or reload. Do not use a " +
  "captured extension API or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), " +
  "ctx.changeDirectory(), or ctx.reload().";

export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
}

export class Harness {
  /** Temporary owned state root for this harness instance. */
  readonly home: string;
  cwd: string;

  readonly tools = new Map<string, RegisteredTool>();
  readonly commands = new Map<string, RegisteredCommand>();
  readonly settingsRoutes = new Map<string, unknown>();
  readonly shortcuts = new Map<string, RegisteredShortcut>();
  readonly entries: CustomEntry[] = [];
  readonly statuses = new Map<string, string>();
  readonly widgets = new Map<string, string[]>();
  /** Extension-owned settings blocks already resolved by the host. */
  readonly scopedSettings = new Map<string, Readonly<Record<string, unknown>>>();
  readonly notifications: RecordedNotification[] = [];
  readonly confirmations: RecordedConfirmation[] = [];
  readonly sentMessages: RecordedMessage[] = [];
  readonly compactCalls: unknown[] = [];
  /** Session entries requested for host-owned conversation rewinds. */
  readonly conversationRewinds: string[] = [];
  /** Board frame requests made through the host-owned shared workspace seam. */
  readonly boardFrames: Array<{
    readonly size: string | undefined;
    readonly title?: string;
    readonly legend?: readonly string[];
  }> = [];
  /** Theme names passed to `ctx.ui.setTheme`, in order. */
  readonly themesSet: string[] = [];
  readonly bypassLog: string[] = [];

  hasUI = true;
  /** What `ctx.isProjectTrusted()` answers. The host's own default is trusted. */
  projectTrusted = true;
  /** What `ctx.activeProfileName` answers. The host's own default is "personal". */
  activeProfileName = "personal";
  mode = "tui";
  /** The theme the fake host reports as active; `setTheme` moves it. */
  themeName = "dark";
  /** Whether `ctx.ui.setTheme` reports success, so a caller's failure path runs. */
  setThemeSuccess = true;
  model: ModelInfo = { provider: "anthropic", id: "claude-test", name: "Claude Test" };
  contextRuntimeSnapshot: ContextRuntimeSnapshot | undefined;

  private readonly handlers = new Map<string, Handler[]>();
  private staleMessage: string | undefined;
  private readonly confirmQueue: boolean[] = [];
  private readonly selectQueue: string[] = [];
  private readonly inputQueue: string[] = [];
  private readonly customQueue: unknown[] = [];
  private cleanedUp = false;

  constructor(options?: { cwd?: string }) {
    this.home = mkdtempSync(join(tmpdir(), "sypi-test-"));
    this.cwd = options?.cwd ?? this.home;
    if (activeHarnesses.length === 0) {
      initialAgentDir = process.env["SYPI_CODING_AGENT_DIR"];
    }
    activeHarnesses.push(this);
    process.env["SYPI_CODING_AGENT_DIR"] = this.home;
    // The authority is process-global. Drop the previous harness's deciders,
    // ledger, and ceiling so no test inherits another's authorization state.
    resetToolAuthority();
  }

  /** Restores process state and removes this harness's owned temporary root. */
  cleanup(): void {
    if (this.cleanedUp) return;
    this.cleanedUp = true;
    const index = activeHarnesses.indexOf(this);
    if (index !== -1) activeHarnesses.splice(index, 1);
    const active = activeHarnesses.at(-1);
    if (active === undefined) {
      if (initialAgentDir === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = initialAgentDir;
      initialAgentDir = undefined;
      resetToolAuthority();
    } else {
      process.env["SYPI_CODING_AGENT_DIR"] = active.home;
    }
    rmSync(this.home, { recursive: true, force: true });
  }

  /** The fake ExtensionAPI handed to extension factories. */
  get pi(): ExtensionAPI {
    // The harness implements only the surface sypi extensions touch; the
    // cast is the single seam between the fake and Pi's full type.
    return this.guardStale(this.buildPi()) as unknown as ExtensionAPI;
  }

  /** The fake ExtensionContext handed to handlers. */
  get ctx(): ExtensionContext {
    // Same seam as `pi` — partial surface, cast once.
    return this.guardStale(this.buildCtx()) as unknown as ExtensionContext;
  }

  /** Marks api/ctx stale (as Pi does post-replacement); later access throws. A custom
   * message simulates a non-stale failure to assert it isn't swallowed. */
  invalidate(message: string = STALE_CTX_MESSAGE): void {
    this.staleMessage ??= message;
  }

  /** Mirror of Pi's runner guard: every member access throws once stale. */
  private guardStale(target: Record<string, unknown>): Record<string, unknown> {
    return new Proxy(target, {
      get: (t, prop, receiver): unknown => {
        if (this.staleMessage !== undefined) throw new Error(this.staleMessage);
        return Reflect.get(t, prop, receiver);
      },
    });
  }

  async load(factory: (api: ExtensionAPI) => void | Promise<void>): Promise<void> {
    await factory(this.pi);
  }

  /** Emit an event to all subscribed handlers; returns each handler's result. */
  async emit(event: string, payload: unknown): Promise<unknown[]> {
    // The host clears session-scoped authority state before the handlers run.
    if (event === "session_start") resetAuthoritySession();
    const list = this.handlers.get(event) ?? [];
    const results: unknown[] = [];
    for (const handler of list) {
      results.push(await handler(payload, this.ctx));
    }
    return results;
  }

  /** Emit `tool_call`; returns the first blocking result, if any handler blocks. */
  async emitToolCall(payload: {
    toolName: string;
    toolCallId: string;
    input: Record<string, unknown>;
  }): Promise<BlockResult | undefined> {
    const results = await this.emit("tool_call", payload);
    for (const result of results) {
      if (
        typeof result === "object" &&
        result !== null &&
        "block" in result &&
        (result as BlockResult).block
      ) {
        return result as BlockResult;
      }
    }
    return undefined;
  }

  /**
   * Drive the real tool-call authority the way the agent loop does: after the
   * `tool_call` chain, on the arguments that would execute. A rejection is
   * returned in the shape the loop turns into an error tool result.
   *
   * `hasUI` decides whether a prompt is offered, mirroring the host: without one
   * a decider must fail closed rather than assume consent.
   */
  async authorize(
    toolName: string,
    input: Record<string, unknown>,
    toolCallId = `call-${this.entries.length}`,
  ): Promise<BlockResult | undefined> {
    const prompt = async (
      _title: string,
      options: readonly string[],
    ): Promise<string | undefined> => this.selectQueue.shift() ?? options[0];
    const request: AuthorityRequest = {
      tool: toolName,
      toolCallId,
      args: input,
      cwd: this.cwd,
      projectTrusted: this.projectTrusted,
      ...(this.hasUI ? { prompt } : {}),
      notify: (message, level) => {
        this.notifications.push({ message, level });
      },
    };
    const decision = await authorizeToolCall(request);
    if (decision.authorized) return undefined;
    return { block: true, reason: decision.reason ?? "" };
  }

  /** Emit `tool_call` and then authorize, exactly as the loop orders the two. */
  async runToolCall(payload: {
    toolName: string;
    toolCallId: string;
    input: Record<string, unknown>;
  }): Promise<BlockResult | undefined> {
    const blocked = await this.emitToolCall(payload);
    if (blocked !== undefined) return blocked;
    return this.authorize(payload.toolName, payload.input, payload.toolCallId);
  }

  /** Emit `tool_result` with Pi's middleware-chaining patch semantics. */
  async emitToolResult(payload: {
    toolName: string;
    toolCallId: string;
    input: Record<string, unknown>;
    content: Array<{ type: string; text?: string }>;
    details?: unknown;
    isError?: boolean;
  }): Promise<ToolResultLike> {
    const current: ToolResultLike = {
      content: payload.content,
      details: payload.details,
      isError: payload.isError ?? false,
    };
    const list = this.handlers.get("tool_result") ?? [];
    for (const handler of list) {
      const patch = (await handler({ ...payload, ...current }, this.ctx)) as
        | ToolResultPatch
        | undefined;
      if (patch === undefined) continue;
      if (patch.content !== undefined) current.content = patch.content;
      if (patch.details !== undefined) current.details = patch.details;
      if (patch.isError !== undefined) current.isError = patch.isError;
    }
    return current;
  }

  async callTool(name: string, params: unknown): Promise<ToolResultLike> {
    const tool = this.tools.get(name);
    if (tool === undefined) throw new Error(`harness: no tool registered named "${name}"`);
    return tool.execute(
      `call-${name}-${this.entries.length}`,
      params,
      undefined,
      undefined,
      this.ctx,
    );
  }

  async runCommand(name: string, args = ""): Promise<void> {
    const command = this.commands.get(name);
    if (command === undefined) throw new Error(`harness: no command registered named "${name}"`);
    await command.handler(args, this.ctx);
  }

  async runShortcut(key: string): Promise<void> {
    const shortcut = this.shortcuts.get(key);
    if (shortcut === undefined) throw new Error(`harness: no shortcut registered for "${key}"`);
    await shortcut.handler(this.ctx);
  }

  /** Queue scripted UI answers. */
  queueConfirm(answer: boolean): void {
    this.confirmQueue.push(answer);
  }
  queueSelect(value: string): void {
    this.selectQueue.push(value);
  }
  queueInput(value: string): void {
    this.inputQueue.push(value);
  }
  /** Queues ctx.ui.custom's resolved value; empty queue resolves undefined (Esc/dismiss). */
  queueCustom(value: unknown): void {
    this.customQueue.push(value);
  }

  private buildPi(): Record<string, unknown> {
    return {
      on: (event: string, handler: Handler): void => {
        const list = this.handlers.get(event) ?? [];
        list.push(handler);
        this.handlers.set(event, list);
      },
      registerTool: (definition: RegisteredTool): void => {
        this.tools.set(definition.name, definition);
      },
      registerCommand: (name: string, options: RegisteredCommand): void => {
        this.commands.set(name, options);
      },
      registerSettingsRoute: (route: { readonly id: string }): void => {
        this.settingsRoutes.set(route.id, route);
      },
      registerShortcut: (shortcut: string, options: RegisteredShortcut): void => {
        this.shortcuts.set(shortcut, options);
      },
      registerFlag: (): void => {},
      registerProvider: (): void => {},
      registerEntryRenderer: (): void => {},
      registerMessageRenderer: (): void => {},
      appendEntry: (customType: string, data?: unknown): void => {
        this.entries.push({ type: "custom", customType, data });
      },
      sendMessage: (message: RecordedMessage, options?: unknown): void => {
        this.sentMessages.push({ ...message, options });
      },
      sendUserMessage: (content: unknown, options?: unknown): void => {
        this.sentMessages.push({ content, options });
      },
      exec: (
        command: string,
        args: readonly string[],
        options?: { signal?: AbortSignal; timeout?: number },
      ): Promise<ExecResult> => harnessExec(command, args, options),
      events: buildEventBus(),
      getActiveTools: (): string[] => [...this.tools.keys()],
      getAllTools: (): unknown[] => [...this.tools.values()],
      setActiveTools: (): void => {},
      getThinkingLevel: (): string => "off",
      setThinkingLevel: (): void => {},
      setSessionName: (): void => {},
      getSessionName: (): undefined => undefined,
      setLabel: (): void => {},
      getCommands: (): unknown[] => [...this.commands.keys()].map((name) => ({ name })),
      readRegistrationScopedSettings: (
        name: string,
      ): Readonly<Record<string, unknown>> | undefined => this.scopedSettings.get(name),
    };
  }

  private buildCtx(): Record<string, unknown> {
    return {
      cwd: this.cwd,
      hasUI: this.hasUI,
      mode: this.mode,
      signal: undefined,
      model: this.model,
      activeProfileName: this.activeProfileName,
      isProjectTrusted: (): boolean => this.projectTrusted,
      readScopedSettings: (name: string): Readonly<Record<string, unknown>> | undefined =>
        this.scopedSettings.get(name),
      updateScopedSettings: (
        name: string,
        update: (
          current: Readonly<Record<string, unknown>> | undefined,
        ) => Readonly<Record<string, unknown>>,
      ): Readonly<Record<string, unknown>> => {
        const next = structuredClone(update(this.scopedSettings.get(name)));
        this.scopedSettings.set(name, next);
        return next;
      },
      isIdle: (): boolean => true,
      hasPendingMessages: (): boolean => false,
      rewindConversation: async (targetId: string): Promise<{ cancelled: boolean }> => {
        this.conversationRewinds.push(targetId);
        return { cancelled: false };
      },
      abort: (): void => {},
      shutdown: (): void => {},
      getContextUsage: (): undefined => undefined,
      getSystemPrompt: (): string => "",
      getContextRuntimeSnapshot: (): ContextRuntimeSnapshot | undefined =>
        this.contextRuntimeSnapshot,
      compact: (options?: unknown): void => {
        this.compactCalls.push(options);
      },
      changeDirectory: async (
        cwd: string,
        options?: { withSession?: (ctx: unknown) => Promise<void> },
      ): Promise<void> => {
        this.cwd = cwd;
        await options?.withSession?.(this.ctx);
      },
      sessionManager: {
        getCwd: (): string => this.cwd,
        getEntries: (): CustomEntry[] => [...this.entries],
        buildContextEntries: (): CustomEntry[] => [...this.entries],
        getBranch: (): CustomEntry[] => [...this.entries],
        getLeafId: (): undefined => undefined,
        getSessionFile: (): string => join(this.home, "session.jsonl"),
        getLabel: (): undefined => undefined,
      },
      ui: {
        notify: (message: string, level?: string): void => {
          this.notifications.push({ message, level });
        },
        setStatus: (key: string, text?: string): void => {
          if (text === undefined) this.statuses.delete(key);
          else this.statuses.set(key, text);
        },
        setWidget: (key: string, lines?: string[]): void => {
          if (lines === undefined) this.widgets.delete(key);
          else this.widgets.set(key, lines);
        },
        setTitle: (): void => {},
        // The identity theme keeps headless renders free of escape codes; only
        // the role NAME is asserted, never a colour.
        theme: {
          name: this.themeName,
          fg: (_role: string, text: string): string => text,
          bg: (_role: string, text: string): string => text,
          bold: (text: string): string => text,
        },
        setTheme: (name: string): { success: boolean; error?: string } => {
          this.themesSet.push(name);
          if (!this.setThemeSuccess) return { success: false, error: "theme not found" };
          this.themeName = name;
          return { success: true };
        },
        setEditorText: (): void => {},
        confirm: (title: string, message: string): Promise<boolean> => {
          this.confirmations.push({ title, message });
          return Promise.resolve(this.confirmQueue.shift() ?? true);
        },
        select: (_title: string, options: readonly string[]): Promise<string | undefined> =>
          Promise.resolve(this.selectQueue.shift() ?? options[0]),
        input: (_title: string, _placeholder?: string): Promise<string | undefined> =>
          Promise.resolve(this.inputQueue.shift() ?? ""),
        custom: (): Promise<unknown> => Promise.resolve(this.customQueue.shift()),
        runBoard: async (options: {
          readonly frame: {
            readonly size?: string;
            readonly title?: string;
            readonly legend?: (width: number) => readonly string[];
          };
        }): Promise<unknown> => {
          this.boardFrames.push({
            size: options.frame.size,
            ...(options.frame.title === undefined ? {} : { title: options.frame.title }),
            ...(options.frame.legend === undefined ? {} : { legend: options.frame.legend(80) }),
          });
          return { route: "overlay", value: this.customQueue.shift() };
        },
      },
    };
  }
}

function buildEventBus(): {
  on: (event: string, cb: (data: unknown) => void) => void;
  emit: (event: string, data: unknown) => void;
} {
  const listeners = new Map<string, Array<(data: unknown) => void>>();
  return {
    on: (event, cb): void => {
      const list = listeners.get(event) ?? [];
      list.push(cb);
      listeners.set(event, list);
    },
    emit: (event, data): void => {
      for (const cb of listeners.get(event) ?? []) cb(data);
    },
  };
}

function harnessExec(
  command: string,
  args: readonly string[],
  options?: { signal?: AbortSignal; timeout?: number },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { signal: options?.signal, timeout: options?.timeout },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({
          stdout,
          stderr,
          code,
          killed: error !== null && error.killed === true,
        });
      },
    );
  });
}

export function createHarness(options?: { cwd?: string }): Harness {
  return new Harness(options);
}
