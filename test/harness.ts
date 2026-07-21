/**
 * jardopi test harness — a zero-token deterministic fake `pi` + `ctx` driver.
 *
 * Every extension's `test.ts` imports `createHarness()`, loads the extension
 * factory against the fake `pi`, then scripts events / tool calls and asserts
 * side effects. All filesystem state goes to a temp `PI_CODING_AGENT_DIR`,
 * never the real `~/.pi`.
 */
import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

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

/** Pi's stale-ctx guard message (mirrors ExtensionRunner.invalidate's default). */
const STALE_CTX_MESSAGE =
  "This extension ctx is stale after session replacement or reload. Do not use a " +
  "captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), " +
  "or ctx.reload().";

export interface ModelInfo {
  provider: string;
  id: string;
  name: string;
}

export class Harness {
  /** Temp PI_CODING_AGENT_DIR for this harness instance. */
  readonly home: string;
  cwd: string;

  readonly tools = new Map<string, RegisteredTool>();
  readonly commands = new Map<string, RegisteredCommand>();
  readonly shortcuts = new Map<string, RegisteredShortcut>();
  readonly entries: CustomEntry[] = [];
  readonly statuses = new Map<string, string>();
  readonly widgets = new Map<string, string[]>();
  readonly notifications: RecordedNotification[] = [];
  readonly sentMessages: RecordedMessage[] = [];
  readonly compactCalls: unknown[] = [];
  readonly bypassLog: string[] = [];

  hasUI = true;
  mode = "tui";
  model: ModelInfo = { provider: "anthropic", id: "claude-test", name: "Claude Test" };

  private readonly handlers = new Map<string, Handler[]>();
  private staleMessage: string | undefined;
  private readonly confirmQueue: boolean[] = [];
  private readonly selectQueue: string[] = [];
  private readonly inputQueue: string[] = [];
  private readonly customQueue: unknown[] = [];

  constructor(options?: { cwd?: string }) {
    this.home = mkdtempSync(join(tmpdir(), "jardopi-test-"));
    this.cwd = options?.cwd ?? this.home;
    process.env["PI_CODING_AGENT_DIR"] = this.home;
  }

  /** The fake ExtensionAPI handed to extension factories. */
  get pi(): ExtensionAPI {
    // The harness implements only the surface jardopi extensions touch; the
    // cast is the single seam between the fake and Pi's full type.
    return this.guardStale(this.buildPi()) as unknown as ExtensionAPI;
  }

  /** The fake ExtensionContext handed to handlers. */
  get ctx(): ExtensionContext {
    // Same seam as `pi` — partial surface, cast once.
    return this.guardStale(this.buildCtx()) as unknown as ExtensionContext;
  }

  /**
   * Mark this harness's `pi` and `ctx` stale, as Pi does when the session is
   * replaced (reload / switchSession / newSession / fork): any later property
   * access on either throws the stale-guard message. Lets a test simulate a
   * replacement landing mid-flight. A custom `message` simulates a NON-stale
   * failure to assert it is not swallowed.
   */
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

  /** Load an extension factory (the module's default export). */
  async load(factory: (pi: ExtensionAPI) => void | Promise<void>): Promise<void> {
    await factory(this.pi);
  }

  /** Emit an event to all subscribed handlers; returns each handler's result. */
  async emit(event: string, payload: unknown): Promise<unknown[]> {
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

  /** Call a registered tool by name. */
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

  /** Run a registered /command by name. */
  async runCommand(name: string, args = ""): Promise<void> {
    const command = this.commands.get(name);
    if (command === undefined) throw new Error(`harness: no command registered named "${name}"`);
    await command.handler(args, this.ctx);
  }

  /** Fire a registered keyboard shortcut by its key id (e.g. "alt+a"). */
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
  /** Queue the result of the next `ctx.ui.custom(...)` call (a board's resolved
   * value). Empty queue resolves `undefined`, matching an Esc/dismiss. */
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
    };
  }

  private buildCtx(): Record<string, unknown> {
    return {
      cwd: this.cwd,
      hasUI: this.hasUI,
      mode: this.mode,
      signal: undefined,
      model: this.model,
      isProjectTrusted: (): boolean => true,
      isIdle: (): boolean => true,
      hasPendingMessages: (): boolean => false,
      abort: (): void => {},
      shutdown: (): void => {},
      getContextUsage: (): undefined => undefined,
      getSystemPrompt: (): string => "",
      compact: (options?: unknown): void => {
        this.compactCalls.push(options);
      },
      sessionManager: {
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
        setEditorText: (): void => {},
        confirm: (_title: string, _message: string): Promise<boolean> =>
          Promise.resolve(this.confirmQueue.shift() ?? true),
        select: (_title: string, options: readonly string[]): Promise<string | undefined> =>
          Promise.resolve(this.selectQueue.shift() ?? options[0]),
        input: (_title: string, _placeholder?: string): Promise<string | undefined> =>
          Promise.resolve(this.inputQueue.shift() ?? ""),
        custom: (): Promise<unknown> => Promise.resolve(this.customQueue.shift()),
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
