import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError?: boolean;
}

interface ToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly parameters?: unknown;
  readonly execute: (
    id: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: ExtensionContext,
  ) => Promise<ToolResult>;
}

interface CommandDefinition {
  readonly handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
}

interface CustomEntry {
  readonly type: "custom";
  readonly customType: string;
  readonly data: unknown;
}

interface UserMessageEntry {
  readonly type: "message";
  readonly id: string;
  readonly parentId: string | null;
  readonly timestamp: string;
  readonly message: { readonly role: "user"; readonly content: string };
}

type Entry = CustomEntry | UserMessageEntry;

interface SessionTreeNode {
  readonly entry: UserMessageEntry;
  readonly children: SessionTreeNode[];
}

interface Notification {
  readonly message: string;
  readonly level: string | undefined;
}

interface SentMessage {
  readonly customType?: string;
  readonly content: unknown;
  readonly display?: boolean;
  readonly options?: unknown;
}

const activeHarnesses: CheckpointHarness[] = [];
let initialStateDir: string | undefined;

/** Restore the process state owned by checkpoint's deterministic test drivers. */
export function cleanupCheckpointHarnesses(): void {
  for (const harness of activeHarnesses.toReversed()) harness.cleanup();
}

/** Minimal extension host for this package's public API contract tests. */
export class CheckpointHarness {
  readonly home = mkdtempSync(join(tmpdir(), "sypi-checkpoint-test-"));
  readonly tools = new Map<string, ToolDefinition>();
  readonly commands = new Map<string, CommandDefinition>();
  readonly entries: Entry[] = [];
  readonly notifications: Notification[] = [];
  readonly sentMessages: SentMessage[] = [];
  readonly conversationRewinds: string[] = [];
  readonly navigationTargets: string[] = [];
  readonly forkTargets: string[] = [];
  readonly editorTexts: string[] = [];
  readonly boardFrames: Array<{
    readonly size: string | undefined;
    readonly title: string | undefined;
    readonly legend: string[] | undefined;
  }> = [];
  readonly scopedSettings = new Map<string, Readonly<Record<string, unknown>>>();
  hasUI = true;
  private readonly customQueue: unknown[] = [];
  private cleaned = false;
  readonly cwd: string;

  constructor(cwd: string) {
    this.cwd = cwd;
    if (activeHarnesses.length === 0) initialStateDir = process.env["SYPI_CODING_AGENT_DIR"];
    activeHarnesses.push(this);
    process.env["SYPI_CODING_AGENT_DIR"] = this.home;
  }

  async load(factory: (api: ExtensionAPI) => Promise<void> | void): Promise<void> {
    await factory(this.api);
  }

  async callTool(name: string, params: unknown): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (tool === undefined) throw new Error(`checkpoint test: missing tool ${name}`);
    return tool.execute("checkpoint-test", params, undefined, undefined, this.context);
  }

  async runCommand(name: string, args = ""): Promise<void> {
    const command = this.commands.get(name);
    if (command === undefined) throw new Error(`checkpoint test: missing command ${name}`);
    await command.handler(args, this.context);
  }

  queueCustom(value: unknown): void {
    this.customQueue.push(value);
  }

  addUserMessage(id: string, text: string, parentId: string | null = null): void {
    const entry: UserMessageEntry = {
      type: "message",
      id,
      parentId,
      timestamp: "2026-01-01T00:00:00.000Z",
      message: { role: "user", content: text },
    };
    this.entries.push(entry);
  }

  cleanup(): void {
    if (this.cleaned) return;
    this.cleaned = true;
    const index = activeHarnesses.indexOf(this);
    if (index !== -1) activeHarnesses.splice(index, 1);
    const active = activeHarnesses.at(-1);
    if (active === undefined) {
      if (initialStateDir === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
      else process.env["SYPI_CODING_AGENT_DIR"] = initialStateDir;
      initialStateDir = undefined;
    } else {
      process.env["SYPI_CODING_AGENT_DIR"] = active.home;
    }
    rmSync(this.home, { recursive: true, force: true });
  }

  private get api(): ExtensionAPI {
    return {
      exec: (command: string, args: readonly string[]) => run(command, args),
      registerCommand: (name: string, definition: CommandDefinition): void => {
        this.commands.set(name, definition);
      },
      registerTool: (definition: ToolDefinition): void => {
        this.tools.set(definition.name, definition);
      },
      appendEntry: (customType: string, data: unknown): void => {
        this.entries.push({ type: "custom", customType, data });
      },
      sendMessage: (message: Omit<SentMessage, "options">, options: unknown): void => {
        this.sentMessages.push({ ...message, options });
      },
      getActiveTools: (): string[] => [...this.tools.keys()],
    } as unknown as ExtensionAPI;
  }

  private get context(): ExtensionContext {
    const context = {
      cwd: this.cwd,
      hasUI: this.hasUI,
      mode: "tui",
      isProjectTrusted: (): boolean => true,
      readScopedSettings: (name: string): Readonly<Record<string, unknown>> | undefined =>
        this.scopedSettings.get(name),
      rewindConversation: async (entryId: string): Promise<{ cancelled: boolean }> => {
        this.conversationRewinds.push(entryId);
        return { cancelled: false };
      },
      sessionManager: {
        getEntries: (): Entry[] => [...this.entries],
        getTree: (): SessionTreeNode[] =>
          this.entries
            .filter((entry): entry is UserMessageEntry => entry.type === "message")
            .map((entry) => ({ entry, children: [] })),
        getEntry: (id: string): Entry | undefined =>
          this.entries.find((entry) => entry.type === "message" && entry.id === id),
        getLeafId: (): string | null =>
          this.entries.findLast((entry): entry is UserMessageEntry => entry.type === "message")
            ?.id ?? null,
      },
      ui: {
        notify: (message: string, level?: string): void => {
          this.notifications.push({ message, level });
        },
        theme: {
          fg: (_role: string, text: string): string => text,
        },
        setEditorText: (text: string): void => {
          this.editorTexts.push(text);
        },
        custom: async (): Promise<unknown> => this.customQueue.shift(),
        runBoard: async (options: {
          readonly frame: {
            readonly size?: string;
            readonly title?: string;
            readonly legend?: (width: number) => string[];
          };
        }): Promise<unknown> => {
          this.boardFrames.push({
            size: options.frame.size,
            title: options.frame.title,
            legend: options.frame.legend?.(80),
          });
          return { value: this.customQueue.shift() };
        },
      },
      navigateTree: async (entryId: string): Promise<{ cancelled: boolean }> => {
        this.navigationTargets.push(entryId);
        return { cancelled: false };
      },
      fork: async (
        entryId: string,
        options?: { withSession?: (ctx: ExtensionContext) => Promise<void> },
      ): Promise<{ cancelled: boolean }> => {
        this.forkTargets.push(entryId);
        await options?.withSession?.(context);
        return { cancelled: false };
      },
    } as unknown as ExtensionContext;
    return context;
  }
}

function run(
  command: string,
  args: readonly string[],
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile(command, [...args], (error, stdout, stderr) => {
      resolve({
        stdout,
        stderr,
        code: error === null ? 0 : typeof error.code === "number" ? error.code : 1,
      });
    });
  });
}

export function createCheckpointHarness(cwd: string): CheckpointHarness {
  return new CheckpointHarness(cwd);
}
