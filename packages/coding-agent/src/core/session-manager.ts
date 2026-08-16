import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { type ImageContent, type Message, type TextContent, type Usage } from "@synthryn/sypi-ai";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { normalizePath, resolvePath } from "../utils/paths.ts";
import type { BashExecutionMessage, CustomMessage } from "./messages.ts";
import {
  CURRENT_SESSION_VERSION,
  assertValidSessionId,
  buildContextEntries,
  buildSessionContext,
  createSessionId,
  generateId,
  migrateToCurrentVersion,
} from "./session-manager-data.ts";
import {
  SessionEntryMutations,
  type LabelEntry,
  type RetryEntry,
  type SessionEntry,
  type SessionEntryCreationContext,
} from "./session-manager-entries.ts";
import { listAllSessions, listSessions } from "./session-manager-list.ts";
import {
  createSessionHeader,
  getSessionHeader,
  getSessionName,
  SessionMetadataIndex,
} from "./session-manager-metadata.ts";
import {
  SessionHeaderScanLimitError,
  findMostRecentSession,
  getDefaultSessionDir,
  getDefaultSessionDirPath,
  getSessionHeaderCwd,
  isProfileSessionDirPath,
  loadEntriesFromFile,
  readSessionHeader,
  type SessionListProgress,
} from "./session-manager-storage.ts";

export { CURRENT_SESSION_VERSION, assertValidSessionId, buildContextEntries, buildSessionContext };
export {
  getLatestCompactionEntry,
  migrateSessionEntries,
  parseSessionEntries,
  readSessionLedgerHistory,
  sessionEntryToContextMessages,
} from "./session-manager-data.ts";
export {
  findMostRecentSession,
  getDefaultSessionDir,
  getProfileSessionDir,
  getProfileSessionDirPath,
  isProfileSessionDirPath,
  loadEntriesFromFile,
  loadSessionSearchText,
} from "./session-manager-storage.ts";
export type { SessionListProgress } from "./session-manager-storage.ts";
export type {
  BranchSummaryEntry,
  CompactionEntry,
  CustomEntry,
  CustomMessageEntry,
  LabelEntry,
  ModelChangeEntry,
  RetryEntry,
  SessionEntry,
  SessionEntryBase,
  SessionInfoEntry,
  SessionLedgerEntry,
  SessionMessageEntry,
  ThinkingLevelChangeEntry,
  TokenUsageEntry,
} from "./session-manager-entries.ts";

export interface SessionHeader {
  type: "session";
  version?: number; // v1 sessions don't have this
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

export interface NewSessionOptions {
  id?: string;
  parentSession?: string;
}

export interface SessionLedgerReadOptions {
  /** Do not re-read the active session, whose entries the caller already has. */
  excludeSessionFile?: string;
  /** Most-recent session files to inspect. Defaults to 24. */
  maxSessions?: number;
  /** Maximum ledger entries returned across all files. Defaults to 512. */
  maxEntries?: number;
}

/** Raw file entry (includes header) */
export type FileEntry = SessionHeader | SessionEntry;

/** Tree node for getTree() - defensive copy of session structure */
export interface SessionTreeNode {
  entry: SessionEntry;
  children: SessionTreeNode[];
  /** Resolved label for this entry, if any */
  label?: string;
  /** Timestamp of the latest label change for this entry, if any */
  labelTimestamp?: string;
}

export interface SessionContext {
  messages: AgentMessage[];
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
}

export interface SessionInfo {
  path: string;
  id: string;
  /** Working directory where the session was started. Empty string for old sessions. */
  cwd: string;
  /** User-defined display name from session_info entries. */
  name?: string;
  /** Path to the parent session (if this session was forked). */
  parentSessionPath?: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
  /**
   * Full message text for content search. Listing does not populate this field.
   * Holding every message of every session would grow with total history, so
   * it is absent until `loadSessionSearchText` hydrates the sessions on show.
   */
  allMessagesText?: string;
}

export type ReadonlySessionManager = Pick<
  SessionManager,
  | "getCwd"
  | "getSessionDir"
  | "getSessionId"
  | "getSessionFile"
  | "getLeafId"
  | "getLeafEntry"
  | "getEntry"
  | "getLabel"
  | "getBranch"
  | "buildContextEntries"
  | "getHeader"
  | "getEntries"
  | "getTree"
  | "getSessionName"
>;

/**
 * Manages conversation sessions as append-only trees stored in JSONL files.
 *
 * Each session entry has an id and parentId forming a tree structure. The "leaf"
 * pointer tracks the current position. Appending creates a child of the current leaf.
 * Branching moves the leaf to an earlier entry, allowing new branches without
 * modifying history.
 *
 * Use buildSessionContext() to get the resolved message list for the LLM, which
 * handles compaction summaries and follows the path from root to current leaf.
 */
export class SessionManager {
  private sessionId: string = "";
  private sessionFile: string | undefined;
  private sessionDir: string;
  private cwd: string;
  private persist: boolean;
  private flushed: boolean = false;
  private fileEntries: FileEntry[] = [];
  private byId: Map<string, SessionEntry> = new Map();
  private readonly metadata = new SessionMetadataIndex();
  private leafId: string | null = null;
  private readonly entryMutations: SessionEntryMutations;

  private entryCreationContext(): SessionEntryCreationContext {
    return { byId: this.byId, parentId: this.leafId };
  }

  private constructor(
    cwd: string,
    sessionDir: string,
    sessionFile: string | undefined,
    persist: boolean,
    newSessionOptions?: NewSessionOptions,
    preloadedFileEntries?: FileEntry[],
  ) {
    this.cwd = resolvePath(cwd);
    this.sessionDir = normalizePath(sessionDir);
    this.persist = persist;
    this.entryMutations = new SessionEntryMutations({
      entryCreationContext: () => this.entryCreationContext(),
      appendEntry: (entry) => this.appendEntry(entry),
      hasEntry: (id) => this.byId.has(id),
      setLeafId: (id) => {
        this.leafId = id;
      },
    });
    if (persist && this.sessionDir && !existsSync(this.sessionDir)) {
      mkdirSync(this.sessionDir, { recursive: true });
    }

    if (sessionFile) {
      this.setSessionFileInternal(sessionFile, preloadedFileEntries);
    } else {
      this.newSession(newSessionOptions);
    }
  }

  /** Switch to a different session file (used for resume and branching) */
  setSessionFile(sessionFile: string): void {
    this.setSessionFileInternal(sessionFile);
  }

  private setSessionFileInternal(sessionFile: string, preloadedFileEntries?: FileEntry[]): void {
    this.sessionFile = resolvePath(sessionFile);
    if (existsSync(this.sessionFile)) {
      this.fileEntries = preloadedFileEntries ?? loadEntriesFromFile(this.sessionFile);

      // If file was empty, initialize it with a valid session header. If it was
      // non-empty but did not parse as a SyPi session, fail without modifying it.
      if (this.fileEntries.length === 0) {
        const explicitPath = this.sessionFile;
        if (statSync(explicitPath).size > 0) {
          throw new Error(`Session file is not a valid SyPi session: ${explicitPath}`);
        }
        this.newSession();
        this.sessionFile = explicitPath;
        this.rewriteFile();
        this.flushed = true;
        return;
      }

      const header = getSessionHeader(this.fileEntries);
      this.sessionId = header?.id ?? createSessionId();

      if (migrateToCurrentVersion(this.fileEntries)) {
        this.rewriteFile();
      }

      this.buildIndex();
      this.flushed = true;
    } else {
      const explicitPath = this.sessionFile;
      this.newSession();
      this.sessionFile = explicitPath; // preserve explicit path from --session flag
    }
  }

  newSession(options?: NewSessionOptions): string | undefined {
    if (options?.id !== undefined) {
      assertValidSessionId(options.id);
    }
    this.sessionId = options?.id ?? createSessionId();
    const timestamp = new Date().toISOString();
    const header = createSessionHeader({
      id: this.sessionId,
      timestamp,
      cwd: this.cwd,
      ...(options?.parentSession === undefined ? {} : { parentSession: options.parentSession }),
    });
    this.fileEntries = [header];
    this.byId.clear();
    this.metadata.reset();
    this.leafId = null;
    this.flushed = false;

    if (this.persist) {
      const fileTimestamp = timestamp.replace(/[:.]/g, "-");
      this.sessionFile = join(this.getSessionDir(), `${fileTimestamp}_${this.sessionId}.jsonl`);
    }
    return this.sessionFile;
  }

  private buildIndex(): void {
    this.byId.clear();
    this.metadata.reset();
    this.leafId = null;
    for (const entry of this.fileEntries) {
      if (entry.type === "session") continue;
      this.byId.set(entry.id, entry);
      this.leafId = entry.id;
      this.metadata.apply(entry);
    }
  }

  private rewriteFile(): void {
    if (!this.persist || !this.sessionFile) return;
    const fd = openSync(this.sessionFile, "w");
    try {
      for (const entry of this.fileEntries) {
        writeFileSync(fd, `${JSON.stringify(entry)}\n`);
      }
    } finally {
      closeSync(fd);
    }
  }

  isPersisted(): boolean {
    return this.persist;
  }

  getCwd(): string {
    return this.cwd;
  }

  /** Change the live cwd without rewriting the session's original on-disk header. */
  setRuntimeCwd(cwd: string): void {
    this.cwd = resolvePath(cwd);
  }

  getSessionDir(): string {
    return this.sessionDir;
  }

  usesDefaultSessionDir(): boolean {
    return (
      this.sessionDir === getDefaultSessionDirPath(this.cwd) ||
      isProfileSessionDirPath(this.cwd, this.sessionDir)
    );
  }

  getSessionId(): string {
    return this.sessionId;
  }

  getSessionFile(): string | undefined {
    return this.sessionFile;
  }

  persistEntry(entry: SessionEntry): void {
    if (!this.persist || !this.sessionFile) return;

    const hasAssistant = this.fileEntries.some(
      (e) => e.type === "message" && e.message.role === "assistant",
    );
    if (!hasAssistant) {
      // Before the first assistant message the file has not been opened, so a
      // pre-assistant entry stays in memory until the flush below writes them all.
      if (this.flushed) {
        appendFileSync(this.sessionFile, `${JSON.stringify(entry)}\n`);
      }
      return;
    }

    if (!this.flushed) {
      const fd = openSync(this.sessionFile, "wx");
      try {
        for (const e of this.fileEntries) {
          writeFileSync(fd, `${JSON.stringify(e)}\n`);
        }
      } finally {
        closeSync(fd);
      }
      this.flushed = true;
    } else {
      appendFileSync(this.sessionFile, `${JSON.stringify(entry)}\n`);
    }
  }

  private appendEntry(entry: SessionEntry): void {
    this.fileEntries.push(entry);
    this.byId.set(entry.id, entry);
    this.leafId = entry.id;
    this.persistEntry(entry);
    this.metadata.apply(entry);
  }

  /** Append a message as child of current leaf, then advance leaf. Returns entry id.
   * Does not allow writing CompactionSummaryMessage and BranchSummaryMessage directly.
   * Reason: we want these to be top-level entries in the session, not message session entries,
   * so it is easier to find them.
   * These need to be appended via appendCompaction() and appendBranchSummary() methods.
   */
  appendMessage(message: Message | CustomMessage | BashExecutionMessage): string {
    return this.entryMutations.appendMessage(message);
  }

  /** Append a thinking level change as child of current leaf, then advance leaf. Returns entry id. */
  appendThinkingLevelChange(thinkingLevel: string): string {
    return this.entryMutations.appendThinkingLevelChange(thinkingLevel);
  }

  /** Append a model change as child of current leaf, then advance leaf. Returns entry id. */
  appendModelChange(provider: string, modelId: string): string {
    return this.entryMutations.appendModelChange(provider, modelId);
  }

  /** Append a compaction summary as child of current leaf, then advance leaf. Returns entry id. */
  appendCompaction(
    summary: string,
    firstKeptEntryId: string,
    tokensBefore: number,
    details?: unknown,
    fromHook?: boolean,
    usage?: Usage,
  ): string {
    return this.entryMutations.appendCompaction(
      summary,
      firstKeptEntryId,
      tokensBefore,
      details,
      fromHook,
      usage,
    );
  }

  /** Append a custom entry (for extensions) as child of current leaf, then advance leaf. Returns entry id. */
  appendCustomEntry(customType: string, data?: unknown): string {
    return this.entryMutations.appendCustomEntry(customType, data);
  }

  /** Append a session info entry (e.g., display name). Returns entry id. */
  appendSessionInfo(name: string): string {
    return this.entryMutations.appendSessionInfo(name);
  }

  /** Append content-free usage for one provider response. */
  appendTokenUsage(provider: string, modelId: string, usage: Usage): string {
    return this.entryMutations.appendTokenUsage(provider, modelId, usage);
  }

  /** Append one automatic retry lifecycle outcome. */
  appendRetry(
    provider: string,
    modelId: string,
    attempt: number,
    outcome: RetryEntry["outcome"],
  ): string {
    return this.entryMutations.appendRetry(provider, modelId, attempt, outcome);
  }

  /** Get the current session name from the latest session_info entry, if any. */
  getSessionName(): string | undefined {
    return getSessionName(this.getEntries());
  }

  /**
   * Append a custom message entry (for extensions) that participates in LLM context.
   * @param customType Extension identifier for filtering on reload
   * @param content Message content (string or TextContent/ImageContent array)
   * @param display Whether to show in TUI (true = styled display, false = hidden)
   * @param details Optional extension-specific metadata (not sent to LLM)
   * @returns Entry id
   */
  appendCustomMessageEntry(
    customType: string,
    content: string | (TextContent | ImageContent)[],
    display: boolean,
    details?: unknown,
  ): string {
    return this.entryMutations.appendCustomMessageEntry(customType, content, display, details);
  }

  // =========================================================================
  // Tree Traversal
  // =========================================================================

  getLeafId(): string | null {
    return this.leafId;
  }

  getLeafEntry(): SessionEntry | undefined {
    return this.leafId ? this.byId.get(this.leafId) : undefined;
  }

  getEntry(id: string): SessionEntry | undefined {
    return this.byId.get(id);
  }

  /**
   * Get all direct children of an entry.
   */
  getChildren(parentId: string): SessionEntry[] {
    const children: SessionEntry[] = [];
    for (const entry of this.byId.values()) {
      if (entry.parentId === parentId) {
        children.push(entry);
      }
    }
    return children;
  }

  /**
   * Get the label for an entry, if any.
   */
  getLabel(id: string): string | undefined {
    return this.metadata.getLabel(id);
  }

  /**
   * Set or clear a label on an entry.
   * Labels are user-defined markers for bookmarking/navigation.
   * Pass undefined or empty string to clear the label.
   */
  appendLabelChange(targetId: string, label: string | undefined): string {
    return this.entryMutations.appendLabelChange(targetId, label);
  }

  /**
   * Walk from entry to root, returning all entries in path order.
   * Includes all entry types (messages, compaction, model changes, etc.).
   * Use buildSessionContext() to get the resolved messages for the LLM.
   */
  getBranch(fromId?: string): SessionEntry[] {
    const path: SessionEntry[] = [];
    const startId = fromId ?? this.leafId;
    let current = startId ? this.byId.get(startId) : undefined;
    while (current) {
      path.push(current);
      current = current.parentId ? this.byId.get(current.parentId) : undefined;
    }
    path.reverse();
    return path;
  }

  /**
   * Build the active, compaction-aware entry list for context/rendering.
   * Uses tree traversal from current leaf.
   */
  buildContextEntries(): SessionEntry[] {
    return buildContextEntries(this.getEntries(), this.leafId, this.byId);
  }

  /**
   * Build the session context (what gets sent to the LLM).
   * Uses tree traversal from current leaf.
   */
  buildSessionContext(): SessionContext {
    return buildSessionContext(this.getEntries(), this.leafId, this.byId);
  }

  /**
   * Get session header.
   */
  getHeader(): SessionHeader | null {
    return getSessionHeader(this.fileEntries);
  }

  /**
   * Get all session entries (excludes header). Returns a shallow copy.
   * The session is append-only: use appendXXX() to add entries, branch() to
   * change the leaf pointer. Entries cannot be modified or deleted.
   */
  getEntries(): SessionEntry[] {
    return this.fileEntries.filter((e): e is SessionEntry => e.type !== "session");
  }

  /**
   * Get the session as a tree structure. Returns a shallow defensive copy of all entries.
   * A well-formed session has exactly one root (first entry with parentId === null).
   * Orphaned entries (broken parent chain) are also returned as roots.
   */
  getTree(): SessionTreeNode[] {
    const entries = this.getEntries();
    const nodeMap = new Map<string, SessionTreeNode>();
    const roots: SessionTreeNode[] = [];

    // Create nodes with resolved labels
    for (const entry of entries) {
      const label = this.metadata.getLabel(entry.id);
      const labelTimestamp = this.metadata.getLabelTimestamp(entry.id);
      const node: SessionTreeNode = { entry, children: [] };
      if (label !== undefined) node.label = label;
      if (labelTimestamp !== undefined) node.labelTimestamp = labelTimestamp;
      nodeMap.set(entry.id, node);
    }

    // Build tree
    for (const entry of entries) {
      const node = nodeMap.get(entry.id);
      if (!node) continue;
      if (entry.parentId === null || entry.parentId === entry.id) {
        roots.push(node);
      } else {
        const parent = nodeMap.get(entry.parentId);
        if (parent) {
          parent.children.push(node);
        } else {
          // Orphan - treat as root
          roots.push(node);
        }
      }
    }

    // Sort children by timestamp (oldest first, newest at bottom)
    // Use iterative approach to avoid stack overflow on deep trees
    const stack: SessionTreeNode[] = [...roots];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      node.children.sort(
        (a, b) => new Date(a.entry.timestamp).getTime() - new Date(b.entry.timestamp).getTime(),
      );
      stack.push(...node.children);
    }

    return roots;
  }

  // =========================================================================
  // Branching
  // =========================================================================

  /**
   * Start a new branch from an earlier entry.
   * Moves the leaf pointer to the specified entry. The next appendXXX() call
   * will create a child of that entry, forming a new branch. Existing entries
   * are not modified or deleted.
   */
  branch(branchFromId: string): void {
    this.entryMutations.branch(branchFromId);
  }

  /**
   * Reset the leaf pointer to null (before any entries).
   * The next appendXXX() call will create a new root entry (parentId = null).
   * Use this when navigating to re-edit the first user message.
   */
  resetLeaf(): void {
    this.entryMutations.resetLeaf();
  }

  /**
   * Start a new branch with a summary of the abandoned path.
   * Same as branch(), but also appends a branch_summary entry that captures
   * context from the abandoned conversation path.
   */
  branchWithSummary(
    branchFromId: string | null,
    summary: string,
    details?: unknown,
    fromHook?: boolean,
    usage?: Usage,
  ): string {
    return this.entryMutations.branchWithSummary(branchFromId, summary, details, fromHook, usage);
  }

  /**
   * Create a new session file containing only the path from root to the specified leaf.
   * Useful for extracting a single conversation path from a branched session.
   * Returns the new session file path, or undefined if not persisting.
   */
  createBranchedSession(leafId: string): string | undefined {
    const previousSessionFile = this.sessionFile;
    const path = this.getBranch(leafId);
    if (path.length === 0) {
      throw new Error(`Entry ${leafId} not found`);
    }

    // Filter out LabelEntry from path - we'll recreate them from the resolved map.
    // Because labels are real tree entries, later entries can be children of labels;
    // removing labels requires re-chaining the retained path to avoid orphaned subtrees.
    const pathWithoutLabels: SessionEntry[] = [];
    let pathParentId: string | null = null;
    for (const entry of path) {
      if (entry.type === "label") continue;
      pathWithoutLabels.push({ ...entry, parentId: pathParentId });
      pathParentId = entry.id;
    }

    const newSessionId = createSessionId();
    const timestamp = new Date().toISOString();
    const fileTimestamp = timestamp.replace(/[:.]/g, "-");
    const newSessionFile = join(this.getSessionDir(), `${fileTimestamp}_${newSessionId}.jsonl`);

    const header = createSessionHeader({
      id: newSessionId,
      timestamp,
      cwd: this.cwd,
      ...(this.persist && previousSessionFile !== undefined
        ? { parentSession: previousSessionFile }
        : {}),
    });

    // Collect labels for entries in the path
    const pathEntryIds = new Set(pathWithoutLabels.map((e) => e.id));
    const labelsToWrite: Array<{ targetId: string; label: string; timestamp: string }> = [];
    for (const [targetId, label] of this.metadata.labels()) {
      if (pathEntryIds.has(targetId)) {
        const labelTimestamp = this.metadata.getLabelTimestamp(targetId);
        if (labelTimestamp === undefined) continue;
        labelsToWrite.push({ targetId, label, timestamp: labelTimestamp });
      }
    }

    if (this.persist) {
      // Build label entries
      const lastEntryId = pathWithoutLabels[pathWithoutLabels.length - 1]?.id || null;
      let parentId = lastEntryId;
      const labelEntries: LabelEntry[] = [];
      for (const { targetId, label, timestamp: labelTimestamp } of labelsToWrite) {
        const labelEntry: LabelEntry = {
          type: "label",
          id: generateId(new Set(pathEntryIds)),
          parentId,
          timestamp: labelTimestamp,
          targetId,
          label,
        };
        pathEntryIds.add(labelEntry.id);
        labelEntries.push(labelEntry);
        parentId = labelEntry.id;
      }

      this.fileEntries = [header, ...pathWithoutLabels, ...labelEntries];
      this.sessionId = newSessionId;
      this.sessionFile = newSessionFile;
      this.buildIndex();

      // Only write the file now if it contains an assistant message.
      // Otherwise defer to persistEntry(), which creates the file on the
      // first assistant response, matching the newSession() contract
      // and avoiding the duplicate-header bug when persistEntry()'s
      // no-assistant guard later resets flushed to false.
      const hasAssistant = this.fileEntries.some(
        (e) => e.type === "message" && e.message.role === "assistant",
      );
      if (hasAssistant) {
        this.rewriteFile();
        this.flushed = true;
      } else {
        this.flushed = false;
      }

      return newSessionFile;
    }

    // In-memory mode: replace current session with the path + labels
    const labelEntries: LabelEntry[] = [];
    let parentId = pathWithoutLabels[pathWithoutLabels.length - 1]?.id || null;
    for (const { targetId, label, timestamp: labelTimestamp } of labelsToWrite) {
      const labelEntry: LabelEntry = {
        type: "label",
        id: generateId(new Set([...pathEntryIds, ...labelEntries.map((e) => e.id)])),
        parentId,
        timestamp: labelTimestamp,
        targetId,
        label,
      };
      labelEntries.push(labelEntry);
      parentId = labelEntry.id;
    }
    this.fileEntries = [header, ...pathWithoutLabels, ...labelEntries];
    this.sessionId = newSessionId;
    this.buildIndex();
    return undefined;
  }

  /**
   * Create a new session.
   * @param cwd Working directory (stored in session header)
   * @param sessionDir Optional session directory. If omitted, uses default (~/.sypi/sessions/<encoded-cwd>/).
   */
  static create(cwd: string, sessionDir?: string, options?: NewSessionOptions): SessionManager {
    const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
    return new SessionManager(cwd, dir, undefined, true, options);
  }

  /**
   * Open a specific session file.
   * @param path Path to session file
   * @param sessionDir Optional session directory for /new or /branch. If omitted, derives from file's parent.
   * @param cwdOverride Optional cwd override instead of the session header cwd.
   */
  static open(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
    const resolvedPath = resolvePath(path);
    let header: SessionHeader | null = null;
    let preloadedFileEntries: FileEntry[] | undefined;
    if (cwdOverride === undefined && existsSync(resolvedPath)) {
      try {
        header = readSessionHeader(resolvedPath);
      } catch (error) {
        if (!(error instanceof SessionHeaderScanLimitError)) throw error;
        // The bounded scan is only a discovery optimization. A full load remains
        // authoritative for legacy files with very large headers or prefixes.
        preloadedFileEntries = loadEntriesFromFile(resolvedPath);
        const firstEntry = preloadedFileEntries[0];
        header = firstEntry?.type === "session" ? firstEntry : null;
      }
    }
    const cwd = cwdOverride ?? (header ? getSessionHeaderCwd(header) : undefined) ?? process.cwd();
    // If no sessionDir provided, derive from file's parent directory
    const dir = sessionDir ? normalizePath(sessionDir) : resolve(resolvedPath, "..");
    return new SessionManager(cwd, dir, resolvedPath, true, undefined, preloadedFileEntries);
  }

  /**
   * Continue the most recent session, or create new if none.
   * @param cwd Working directory
   * @param sessionDir Optional session directory. If omitted, uses default (~/.sypi/sessions/<encoded-cwd>/).
   */
  static continueRecent(cwd: string, sessionDir?: string): SessionManager {
    const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(cwd);
    const filterCwd = sessionDir !== undefined && dir !== getDefaultSessionDirPath(cwd);
    const mostRecent = findMostRecentSession(dir, filterCwd ? cwd : undefined);
    if (mostRecent) {
      return new SessionManager(cwd, dir, mostRecent, true);
    }
    return new SessionManager(cwd, dir, undefined, true);
  }

  /** Create an in-memory session (no file persistence) */
  static inMemory(cwd: string = process.cwd(), options?: NewSessionOptions): SessionManager {
    return new SessionManager(cwd, "", undefined, false, options);
  }

  /**
   * Fork a session from another project directory into the current project.
   * Creates a new session in the target cwd with the full history from the source session.
   * @param sourcePath Path to the source session file
   * @param targetCwd Target working directory (where the new session will be stored)
   * @param sessionDir Optional session directory. If omitted, uses default for targetCwd.
   */
  static forkFrom(
    sourcePath: string,
    targetCwd: string,
    sessionDir?: string,
    options?: NewSessionOptions,
  ): SessionManager {
    const resolvedSourcePath = resolvePath(sourcePath);
    const resolvedTargetCwd = resolvePath(targetCwd);
    const sourceEntries = loadEntriesFromFile(resolvedSourcePath);
    if (sourceEntries.length === 0) {
      throw new Error(
        `Cannot fork: source session file is empty or invalid: ${resolvedSourcePath}`,
      );
    }

    const sourceHeader = sourceEntries.find((e) => e.type === "session") as
      | SessionHeader
      | undefined;
    if (!sourceHeader) {
      throw new Error(`Cannot fork: source session has no header: ${resolvedSourcePath}`);
    }

    const dir = sessionDir ? normalizePath(sessionDir) : getDefaultSessionDir(resolvedTargetCwd);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    // Create new session file with new ID but forked content
    if (options?.id !== undefined) {
      assertValidSessionId(options.id);
    }
    const newSessionId = options?.id ?? createSessionId();
    const timestamp = new Date().toISOString();
    const fileTimestamp = timestamp.replace(/[:.]/g, "-");
    const newSessionFile = join(dir, `${fileTimestamp}_${newSessionId}.jsonl`);

    // Write new header pointing to source as parent, with updated cwd
    const newHeader = createSessionHeader({
      id: newSessionId,
      timestamp,
      cwd: resolvedTargetCwd,
      parentSession: resolvedSourcePath,
    });
    writeFileSync(newSessionFile, `${JSON.stringify(newHeader)}\n`, { flag: "wx" });

    // Copy all non-header entries from source
    for (const entry of sourceEntries) {
      if (entry.type !== "session") {
        appendFileSync(newSessionFile, `${JSON.stringify(entry)}\n`);
      }
    }

    return new SessionManager(resolvedTargetCwd, dir, newSessionFile, true);
  }

  /**
   * List all sessions for a directory.
   * @param cwd Working directory (used to compute default session directory)
   * @param sessionDir Optional session directory. If omitted, uses default (~/.sypi/sessions/<encoded-cwd>/).
   * @param onProgress Optional callback for progress updates (loaded, total)
   */
  static async list(
    cwd: string,
    sessionDir?: string,
    onProgress?: SessionListProgress,
  ): Promise<SessionInfo[]> {
    return listSessions(cwd, sessionDir, onProgress);
  }

  /**
   * List all sessions across all project directories.
   * @param onProgress Optional callback for progress updates (loaded, total)
   */
  static async listAll(onProgress?: SessionListProgress): Promise<SessionInfo[]>;
  static async listAll(
    sessionDir?: string,
    onProgress?: SessionListProgress,
  ): Promise<SessionInfo[]>;
  static async listAll(
    sessionDirOrOnProgress?: string | SessionListProgress,
    onProgress?: SessionListProgress,
  ): Promise<SessionInfo[]> {
    return listAllSessions(sessionDirOrOnProgress, onProgress);
  }
}
