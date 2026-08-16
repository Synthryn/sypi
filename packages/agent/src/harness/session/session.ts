import type { ImageContent, TextContent, Usage } from "@synthryn/sypi-ai";
import type { AgentMessage } from "../../types.ts";
import {
  createBranchSummaryMessage,
  createCompactionSummaryMessage,
  createCustomMessage,
} from "../messages.ts";
import {
  type ActiveToolsChangeEntry,
  type BranchSummaryEntry,
  type CompactionEntry,
  type CustomEntry,
  type CustomMessageEntry,
  type LabelEntry,
  type MessageEntry,
  type ModelChangeEntry,
  type SessionContext,
  type SessionEntryCursorOptions,
  type SessionInfoEntry,
  type SessionMetadata,
  type SessionStats,
  type SessionStorage,
  type SessionTreeEntry,
  type ThinkingLevelChangeEntry,
  SessionError,
} from "../types.ts";

export type ContextEntryTransform = (
  entries: readonly SessionTreeEntry[],
) => readonly SessionTreeEntry[];

export type CustomEntryContextMessageProjector = (
  entry: CustomEntry,
  index: number,
  entries: readonly SessionTreeEntry[],
) => readonly AgentMessage[] | undefined;

export interface SessionContextBuildOptions {
  /** Additional entry transforms applied after the default compaction transform. */
  entryTransforms?: readonly ContextEntryTransform[];
  /** Optional custom-entry projectors. Custom entries are omitted from model context by default. */
  entryProjectors?: Readonly<Record<string, CustomEntryContextMessageProjector>>;
}

function deriveSessionContextState(
  pathEntries: readonly SessionTreeEntry[],
): Omit<SessionContext, "messages"> {
  let thinkingLevel = "off";
  let model: { provider: string; modelId: string } | null = null;
  let activeToolNames: string[] | null = null;

  for (const entry of pathEntries) {
    if (entry.type === "thinking_level_change") {
      thinkingLevel = entry.thinkingLevel;
    } else if (entry.type === "model_change") {
      model = { provider: entry.provider, modelId: entry.modelId };
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      model = { provider: entry.message.provider, modelId: entry.message.model };
    } else if (entry.type === "active_tools_change") {
      activeToolNames = [...entry.activeToolNames];
    }
  }

  return { thinkingLevel, model, activeToolNames };
}

export function defaultContextEntryTransform(
  pathEntries: readonly SessionTreeEntry[],
): SessionTreeEntry[] {
  let compaction: CompactionEntry | null = null;
  for (const entry of pathEntries) {
    if (entry.type === "compaction") {
      compaction = entry;
    }
  }
  if (!compaction) {
    return [...pathEntries];
  }

  const entries: SessionTreeEntry[] = [compaction];
  const compactionIdx = pathEntries.findIndex(
    (entry) => entry.type === "compaction" && entry.id === compaction.id,
  );
  if (compaction.retainedTail) {
    entries.push(...pathEntries.slice(compactionIdx + 1));
    return entries;
  }
  if (compaction.firstKeptEntryId) {
    let foundFirstKept = false;
    for (const entry of pathEntries.slice(0, compactionIdx)) {
      if (entry.id === compaction.firstKeptEntryId) foundFirstKept = true;
      if (foundFirstKept) entries.push(entry);
    }
  }
  entries.push(...pathEntries.slice(compactionIdx + 1));
  return entries;
}

export function buildContextEntries(
  pathEntries: readonly SessionTreeEntry[],
  options: SessionContextBuildOptions = {},
): SessionTreeEntry[] {
  let entries = defaultContextEntryTransform(pathEntries);
  for (const transform of options.entryTransforms ?? []) {
    entries = [...transform(entries)];
  }
  return entries;
}

export function sessionEntryToContextMessages(
  entry: SessionTreeEntry,
  index: number,
  entries: readonly SessionTreeEntry[],
  options: SessionContextBuildOptions = {},
): AgentMessage[] {
  if (entry.type === "message") {
    return [entry.message as AgentMessage];
  }
  if (entry.type === "custom_message") {
    return [
      createCustomMessage(
        entry.customType,
        entry.content as string | (TextContent | ImageContent)[],
        entry.display,
        entry.details,
        entry.timestamp,
      ),
    ];
  }
  if (entry.type === "compaction") {
    return [
      createCompactionSummaryMessage(entry.summary, entry.tokensBefore, entry.timestamp),
      ...(entry.retainedTail ?? []),
    ];
  }
  if (entry.type === "branch_summary" && entry.summary) {
    return [createBranchSummaryMessage(entry.summary, entry.fromId, entry.timestamp)];
  }
  if (entry.type === "custom") {
    return [...(options.entryProjectors?.[entry.customType]?.(entry, index, entries) ?? [])];
  }
  return [];
}

export function buildSessionContext(
  pathEntries: readonly SessionTreeEntry[],
  options: SessionContextBuildOptions = {},
): SessionContext {
  const state = deriveSessionContextState(pathEntries);
  const contextEntries = buildContextEntries(pathEntries, options);
  const messages = contextEntries.flatMap((entry, index) =>
    sessionEntryToContextMessages(entry, index, contextEntries, options),
  );
  return { ...state, messages };
}

export class Session<TMetadata extends SessionMetadata = SessionMetadata> {
  private storage: SessionStorage<TMetadata>;
  private contextBuildOptions: SessionContextBuildOptions;
  /** Tail of the serialized mutation chain. Never rejects, so one failed
   *  mutation cannot stall or reject the mutations queued behind it. */
  private mutations: Promise<unknown> = Promise.resolve();

  constructor(
    storage: SessionStorage<TMetadata>,
    contextBuildOptions: SessionContextBuildOptions = {},
  ) {
    this.storage = storage;
    this.contextBuildOptions = contextBuildOptions;
  }

  /** Run a session-tree mutation with no other mutation in flight. Reading the
   *  leaf and appending must be one step: concurrent appends that observed the
   *  same leaf would parent themselves at it and orphan each other's entries. */
  private runExclusive<TResult>(mutation: () => Promise<TResult>): Promise<TResult> {
    const result = this.mutations.then(mutation, mutation);
    this.mutations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  getMetadata(): Promise<TMetadata> {
    return this.storage.getMetadata();
  }

  getStorage(): SessionStorage<TMetadata> {
    return this.storage;
  }

  getLeafId(): Promise<string | null> {
    return this.storage.getLeafId();
  }

  getEntry(id: string): Promise<SessionTreeEntry | undefined> {
    return this.storage.getEntry(id);
  }

  getEntries(options?: SessionEntryCursorOptions): Promise<SessionTreeEntry[]> {
    return this.storage.getEntries(options);
  }

  async getBranch(fromId?: string): Promise<SessionTreeEntry[]> {
    const leafId = fromId ?? (await this.storage.getLeafId());
    return this.storage.getPathToRootOrCompaction(leafId);
  }

  async buildContextEntries(options: SessionContextBuildOptions = {}): Promise<SessionTreeEntry[]> {
    return buildContextEntries(await this.getBranch(), this.mergeContextBuildOptions(options));
  }

  async buildContext(options: SessionContextBuildOptions = {}): Promise<SessionContext> {
    return buildSessionContext(await this.getBranch(), this.mergeContextBuildOptions(options));
  }

  private mergeContextBuildOptions(
    options: SessionContextBuildOptions,
  ): SessionContextBuildOptions {
    return {
      entryTransforms: [
        ...(this.contextBuildOptions.entryTransforms ?? []),
        ...(options.entryTransforms ?? []),
      ],
      entryProjectors: {
        ...this.contextBuildOptions.entryProjectors,
        ...options.entryProjectors,
      },
    };
  }

  getLabel(id: string): Promise<string | undefined> {
    return this.storage.getLabel(id);
  }

  getSessionStats(): Promise<SessionStats> {
    return this.storage.getSessionStats();
  }

  async getSessionName(): Promise<string | undefined> {
    return this.storage.getSessionName();
  }

  private appendTypedEntry(
    buildEntry: (id: string, parentId: string | null) => SessionTreeEntry,
  ): Promise<string> {
    return this.runExclusive(async () => {
      const entry = buildEntry(await this.storage.createEntryId(), await this.storage.getLeafId());
      await this.storage.appendEntry(entry);
      return entry.id;
    });
  }

  async appendMessage(message: AgentMessage): Promise<string> {
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "message",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          message,
        }) satisfies MessageEntry,
    );
  }

  async appendThinkingLevelChange(thinkingLevel: string): Promise<string> {
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "thinking_level_change",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          thinkingLevel,
        }) satisfies ThinkingLevelChangeEntry,
    );
  }

  async appendModelChange(provider: string, modelId: string): Promise<string> {
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "model_change",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          provider,
          modelId,
        }) satisfies ModelChangeEntry,
    );
  }

  async appendActiveToolsChange(activeToolNames: string[]): Promise<string> {
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "active_tools_change",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          activeToolNames: [...activeToolNames],
        }) satisfies ActiveToolsChangeEntry,
    );
  }

  async appendCompaction(
    summary: string,
    firstKeptEntryId: string | undefined,
    tokensBefore: number,
    details?: unknown,
    fromHook?: boolean,
    usage?: Usage,
    retainedTail?: AgentMessage[],
  ): Promise<string> {
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "compaction",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          summary,
          firstKeptEntryId,
          tokensBefore,
          retainedTail,
          details,
          usage,
          fromHook,
        }) satisfies CompactionEntry,
    );
  }

  async appendCustomEntry(customType: string, data?: unknown): Promise<string> {
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "custom",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          customType,
          data,
        }) satisfies CustomEntry,
    );
  }

  async appendCustomMessageEntry(
    customType: string,
    content: string | (TextContent | ImageContent)[],
    display: boolean,
    details?: unknown,
  ): Promise<string> {
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "custom_message",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          customType,
          content,
          display,
          details,
        }) satisfies CustomMessageEntry,
    );
  }

  async appendLabel(targetId: string, label: string | undefined): Promise<string> {
    if (!(await this.storage.getEntry(targetId))) {
      throw new SessionError("not_found", `Entry ${targetId} not found`);
    }
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "label",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          targetId,
          label,
        }) satisfies LabelEntry,
    );
  }

  async appendSessionName(name: string): Promise<string> {
    const sanitizedName = name.replace(/[\r\n]+/g, " ").trim();
    return this.appendTypedEntry(
      (id, parentId) =>
        ({
          type: "session_info",
          id,
          parentId,
          timestamp: new Date().toISOString(),
          name: sanitizedName,
        }) satisfies SessionInfoEntry,
    );
  }

  async moveTo(
    entryId: string | null,
    summary?: { summary: string; details?: unknown; usage?: Usage; fromHook?: boolean },
  ): Promise<string | undefined> {
    if (entryId !== null && !(await this.storage.getEntry(entryId))) {
      throw new SessionError("not_found", `Entry ${entryId} not found`);
    }
    // The leaf move and its summary entry are one mutation: an append that
    // interleaved between them would be parented at the pre-move leaf.
    return this.runExclusive(async () => {
      await this.storage.setLeafId(entryId);
      if (!summary) return undefined;
      const entry = {
        type: "branch_summary",
        id: await this.storage.createEntryId(),
        parentId: entryId,
        timestamp: new Date().toISOString(),
        fromId: entryId ?? "root",
        summary: summary.summary,
        details: summary.details,
        usage: summary.usage,
        fromHook: summary.fromHook,
      } satisfies BranchSummaryEntry;
      await this.storage.appendEntry(entry);
      return entry.id;
    });
  }
}
