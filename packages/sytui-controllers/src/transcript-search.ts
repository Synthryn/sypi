import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
} from "./shared.ts";
import {
  TranscriptController,
  type TranscriptEntry,
  type TranscriptKey,
  type TranscriptSnapshot,
  type TranscriptWindow,
} from "./transcript.ts";

/** Maximum UTF-16 units accepted in a literal transcript search query. */
export const MAX_TRANSCRIPT_SEARCH_QUERY_LENGTH = 4_096;
/** Maximum UTF-8 bytes accepted in a literal transcript search query. */
export const MAX_TRANSCRIPT_SEARCH_QUERY_BYTES = 16 * 1024;
/** Maximum matches retained by one search result. */
export const MAX_TRANSCRIPT_SEARCH_MATCHES = 4_096;
/** Maximum transcript content bytes scanned by one search result. */
export const MAX_TRANSCRIPT_SEARCH_SCAN_BYTES = 8 * 1024 * 1024;
/** Maximum rows projected into a history window. */
export const MAX_TRANSCRIPT_SEARCH_WINDOW = 1_024;

export type TranscriptSearchLimitReason = "matches" | "scan-bytes" | "matches-and-scan-bytes";

/** A literal match whose entry identity remains stable across row updates. */
export interface TranscriptSearchMatch {
  readonly entryId: TranscriptKey;
  /** Type-prefixed identity, matching TranscriptController's key semantics. */
  readonly entryKey: string;
  readonly entryIndex: number;
  readonly start: number;
  readonly end: number;
}

interface TranscriptSearchResultBase {
  readonly query: string;
  readonly matches: readonly TranscriptSearchMatch[];
  readonly scannedEntries: number;
  readonly scannedBytes: number;
}

export type TranscriptSearchResult =
  | (TranscriptSearchResultBase & {
      readonly kind: "empty";
      readonly query: "";
      readonly truncated: false;
    })
  | (TranscriptSearchResultBase & {
      readonly kind: "not-found";
      readonly truncated: false;
    })
  | (TranscriptSearchResultBase & {
      readonly kind: "matches";
      readonly truncated: false;
    })
  | (TranscriptSearchResultBase & {
      readonly kind: "limit";
      readonly reason: TranscriptSearchLimitReason;
      readonly truncated: true;
    });

export interface TranscriptSearchOptions {
  readonly query?: string;
  readonly caseSensitive?: boolean;
  readonly wholeWord?: boolean;
  readonly maxMatches?: number;
  readonly maxScanBytes?: number;
}

/** Query options that can be changed without replacing the transcript source. */
export interface TranscriptSearchOptionsPatch {
  readonly caseSensitive?: boolean;
  readonly wholeWord?: boolean;
  readonly wrap?: boolean;
}

export type TranscriptActionId =
  | "transcript.search.next"
  | "transcript.search.previous"
  | "transcript.search.first"
  | "transcript.search.last"
  | "transcript.search.clear"
  | "transcript.search.select"
  | "transcript.search.toggle-case"
  | "transcript.search.toggle-word"
  | "transcript.search.toggle-wrap"
  | "transcript.history.older"
  | "transcript.history.newer"
  | "transcript.follow-tail";

/** Declarative keyboard/pointer parity for a transcript command palette. */
export interface TranscriptActionDescriptor {
  readonly id: TranscriptActionId;
  readonly label: string;
  readonly shortcut?: string;
  readonly enabled: boolean;
}

export interface TranscriptSearchControllerOptions extends TranscriptSearchOptions {
  /** Source controller is read by reference; entries are never copied into this controller. */
  readonly transcript: TranscriptController;
  readonly wrap?: boolean;
  readonly windowSize?: number;
}

export interface TranscriptSearchSnapshot extends ControllerSnapshot {
  readonly kind: "transcript-search";
  readonly sourceRevision: bigint;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly wrap: boolean;
  readonly maxMatches: number;
  readonly maxScanBytes: number;
  readonly windowSize: number;
  readonly result: TranscriptSearchResult;
  readonly matches: readonly TranscriptSearchMatch[];
  readonly activeIndex: number;
  readonly activeMatch: TranscriptSearchMatch | undefined;
  readonly window: TranscriptWindow;
  readonly followTail: boolean;
  readonly actions: readonly TranscriptActionDescriptor[];
}

/**
 * Bounded literal search and history navigation for a TranscriptController.
 * The source remains authoritative: this controller stores only query state,
 * match metadata, and one bounded materialized window.
 */
export class TranscriptSearchController extends ControllerBase<TranscriptSearchSnapshot> {
  readonly #transcript: TranscriptController;
  readonly #maxMatches: number;
  readonly #maxScanBytes: number;
  readonly #windowSize: number;
  #windowStart: number;

  constructor(options: TranscriptSearchControllerOptions) {
    const transcript = requireTranscript(options.transcript);
    const query = normalizeQuery(options.query ?? "", "transcript.search.create");
    const caseSensitive = normalizeBoolean(
      options.caseSensitive ?? true,
      "transcript.search.create.case-sensitive",
    );
    const wholeWord = normalizeBoolean(
      options.wholeWord ?? false,
      "transcript.search.create.whole-word",
    );
    const wrap = normalizeBoolean(options.wrap ?? true, "transcript.search.create.wrap");
    const maxMatches = boundedMaximum(
      options.maxMatches ?? MAX_TRANSCRIPT_SEARCH_MATCHES,
      MAX_TRANSCRIPT_SEARCH_MATCHES,
      "maxMatches",
    );
    const maxScanBytes = boundedMaximum(
      options.maxScanBytes ?? MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
      MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
      "maxScanBytes",
    );
    const windowSize = boundedMaximum(
      options.windowSize ?? Math.min(MAX_TRANSCRIPT_SEARCH_WINDOW, 128),
      MAX_TRANSCRIPT_SEARCH_WINDOW,
      "windowSize",
    );
    const source = transcript.snapshot;
    const result = findTranscriptMatches(source.entries, {
      query,
      caseSensitive,
      wholeWord,
      maxMatches,
      maxScanBytes,
    });
    const activeIndex = result.matches.length > 0 ? 0 : -1;
    const window = transcript.materialize(windowSize);
    super(
      makeSnapshot(
        source,
        0n,
        query,
        caseSensitive,
        wholeWord,
        wrap,
        maxMatches,
        maxScanBytes,
        windowSize,
        result,
        activeIndex,
        window,
      ),
    );
    this.#transcript = transcript;
    this.#maxMatches = maxMatches;
    this.#maxScanBytes = maxScanBytes;
    this.#windowSize = windowSize;
    this.#windowStart = window.start;
  }

  /** Reconcile source revisions without copying its full entry array. */
  refresh(): ControllerResult<TranscriptSearchSnapshot> {
    const active = this.active("transcript.search.refresh");
    if (!active.ok) return active;
    return this.syncSource();
  }

  setQuery(query: string): ControllerResult<TranscriptSearchSnapshot> {
    const active = this.active("transcript.search.set-query");
    if (!active.ok) return active;
    const synced = this.syncSource();
    if (!synced.ok) return synced;
    const normalized = normalizeQueryResult(query, "transcript.search.set-query");
    if (!normalized.ok) return normalized;
    if (normalized.value === this.snapshot.query) return success(this.snapshot);
    const source = this.#transcript.snapshot;
    const result = this.search(source.entries, normalized.value);
    return this.publish(source, {
      query: normalized.value,
      result,
      activeIndex: result.matches.length > 0 ? 0 : -1,
      window: this.readWindow(source),
    });
  }

  setOptions(options: TranscriptSearchOptionsPatch): ControllerResult<TranscriptSearchSnapshot> {
    const active = this.active("transcript.search.set-options");
    if (!active.ok) return active;
    const synced = this.syncSource();
    if (!synced.ok) return synced;
    const caseSensitive =
      options.caseSensitive === undefined
        ? this.snapshot.caseSensitive
        : normalizeBoolean(options.caseSensitive, "transcript.search.set-options.case-sensitive");
    const wholeWord =
      options.wholeWord === undefined
        ? this.snapshot.wholeWord
        : normalizeBoolean(options.wholeWord, "transcript.search.set-options.whole-word");
    const wrap =
      options.wrap === undefined
        ? this.snapshot.wrap
        : normalizeBoolean(options.wrap, "transcript.search.set-options.wrap");
    if (
      caseSensitive === this.snapshot.caseSensitive &&
      wholeWord === this.snapshot.wholeWord &&
      wrap === this.snapshot.wrap
    ) {
      return success(this.snapshot);
    }
    const source = this.#transcript.snapshot;
    const result = this.search(source.entries, this.snapshot.query, {
      caseSensitive,
      wholeWord,
    });
    return this.publish(source, {
      caseSensitive,
      wholeWord,
      wrap,
      result,
      activeIndex: result.matches.length > 0 ? 0 : -1,
      window: this.readWindow(source),
    });
  }

  clear(): ControllerResult<TranscriptSearchSnapshot> {
    return this.setQuery("");
  }

  next(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.next");
    if (!synced.ok) return synced;
    const count = this.snapshot.matches.length;
    if (count === 0) return success(this.snapshot);
    const current = this.snapshot.activeIndex;
    if (current < 0) return this.selectMatch(0);
    if (current + 1 < count) return this.selectMatch(current + 1);
    return this.snapshot.wrap ? this.selectMatch(0) : success(this.snapshot);
  }

  previous(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.previous");
    if (!synced.ok) return synced;
    const count = this.snapshot.matches.length;
    if (count === 0) return success(this.snapshot);
    const current = this.snapshot.activeIndex;
    if (current <= 0)
      return this.snapshot.wrap ? this.selectMatch(count - 1) : success(this.snapshot);
    return this.selectMatch(current - 1);
  }

  first(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.first");
    if (!synced.ok) return synced;
    return this.snapshot.matches.length === 0 ? success(this.snapshot) : this.selectMatch(0);
  }

  last(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.last");
    if (!synced.ok) return synced;
    const last = this.snapshot.matches.length - 1;
    return last < 0 ? success(this.snapshot) : this.selectMatch(last);
  }

  selectMatch(index: number): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.search.select");
    if (!synced.ok) return synced;
    if (!isFiniteInteger(index) || index < 0 || index >= this.snapshot.matches.length) {
      return failure(
        invalidInput(
          "transcript.search.select",
          String(index),
          `an integer match index between 0 and ${Math.max(0, this.snapshot.matches.length - 1)}`,
        ),
      );
    }
    const match = this.snapshot.matches[index];
    if (match === undefined) {
      return failure(invalidInput("transcript.search.select", String(index), "an existing match"));
    }
    const unlocked = this.lockHistory("transcript.search.select");
    if (!unlocked.ok) return unlocked;
    const source = this.#transcript.snapshot;
    const currentWindow = this.#transcript.materialize(this.#windowSize, this.#windowStart);
    const start =
      match.entryIndex >= currentWindow.start && match.entryIndex < currentWindow.end
        ? currentWindow.start
        : Math.max(0, match.entryIndex - Math.floor(this.#windowSize / 2));
    this.#windowStart = start;
    const window = this.#transcript.materialize(this.#windowSize, start);
    return this.publish(source, { activeIndex: index, window });
  }

  /** Move one bounded viewport toward older transcript rows. */
  older(): ControllerResult<TranscriptSearchSnapshot> {
    return this.moveHistory("older");
  }

  /** Move one bounded viewport toward newer transcript rows. */
  newer(): ControllerResult<TranscriptSearchSnapshot> {
    return this.moveHistory("newer");
  }

  /** Explicitly release the history lock and return to the live tail. */
  followTail(): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready("transcript.follow-tail");
    if (!synced.ok) return synced;
    const changed = this.#transcript.setFollowTail(true);
    if (!changed.ok) return failure(changed.error);
    const source = this.#transcript.snapshot;
    const window = this.#transcript.materialize(this.#windowSize);
    this.#windowStart = window.start;
    return this.publish(source, { window });
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<TranscriptSearchSnapshot>> {
    const active = this.active("transcript.search.dispatch");
    if (!active.ok) return active;
    const synced = this.syncSource();
    if (!synced.ok) return failure(synced.error);
    const before = this.snapshot;
    if (input.kind === "command") {
      const result = this.dispatchCommand(input.commandId, input.text, input.index);
      if (!result.ok) return result;
      return searchDispatch(input.commandId, before, result.value);
    }
    if (input.kind === "keyboard") {
      const shift = input.modifiers?.includes("shift") ?? false;
      const commandId: TranscriptActionId | undefined =
        input.key === "Escape"
          ? "transcript.search.clear"
          : input.key === "Enter" || input.key === "F3"
            ? shift
              ? "transcript.search.previous"
              : "transcript.search.next"
            : input.key === "PageUp"
              ? "transcript.history.older"
              : input.key === "PageDown"
                ? "transcript.history.newer"
                : undefined;
      if (commandId === undefined) {
        return failure(
          invalidInput(
            "transcript.search.keyboard",
            input.key,
            "Enter, F3, PageUp, PageDown, or Escape",
          ),
        );
      }
      const result = this.dispatchCommand(commandId, undefined, undefined);
      if (!result.ok) return result;
      return searchDispatch(commandId, before, result.value);
    }
    if (input.gesture === "activate" && input.index !== undefined) {
      const result = this.selectMatch(input.index);
      if (!result.ok) return result;
      return searchDispatch("transcript.search.select", before, result.value);
    }
    if (input.gesture === "scroll") {
      const delta = input.delta ?? 0;
      if (!isFiniteInteger(delta) || delta === 0) {
        return failure(
          invalidInput("transcript.search.pointer", String(delta), "a non-zero scroll delta"),
        );
      }
      const commandId: TranscriptActionId =
        delta < 0 ? "transcript.history.older" : "transcript.history.newer";
      const result = this.dispatchCommand(commandId, undefined, undefined);
      if (!result.ok) return result;
      return searchDispatch(commandId, before, result.value);
    }
    return failure(invalidInput("transcript.search.pointer", input.gesture, "activate or scroll"));
  }

  private dispatchCommand(
    commandId: string,
    text: string | undefined,
    index: number | undefined,
  ): ControllerResult<TranscriptSearchSnapshot> {
    switch (commandId) {
      case "transcript.search.query":
      case "transcript.search.set-query":
        return text === undefined
          ? failure(invalidInput(commandId, "missing text", "a bounded search query"))
          : this.setQuery(text);
      case "transcript.search.next":
        return this.next();
      case "transcript.search.previous":
        return this.previous();
      case "transcript.search.first":
        return this.first();
      case "transcript.search.last":
        return this.last();
      case "transcript.search.clear":
        return this.clear();
      case "transcript.search.select":
        return index === undefined
          ? failure(invalidInput(commandId, "missing index", "an existing match index"))
          : this.selectMatch(index);
      case "transcript.search.toggle-case":
        return this.setOptions({ caseSensitive: !this.snapshot.caseSensitive });
      case "transcript.search.toggle-word":
        return this.setOptions({ wholeWord: !this.snapshot.wholeWord });
      case "transcript.search.toggle-wrap":
        return this.setOptions({ wrap: !this.snapshot.wrap });
      case "transcript.history.older":
        return this.older();
      case "transcript.history.newer":
        return this.newer();
      case "transcript.follow-tail":
        return this.followTail();
      default:
        return failure(
          invalidInput("transcript.search.command", commandId, "a transcript search command"),
        );
    }
  }

  private moveHistory(direction: "older" | "newer"): ControllerResult<TranscriptSearchSnapshot> {
    const synced = this.ready(`transcript.history.${direction}`);
    if (!synced.ok) return synced;
    const current = this.#transcript.materialize(this.#windowSize, this.#windowStart);
    const canMove = direction === "older" ? current.hasEarlier : current.hasLater;
    if (!canMove) return success(this.snapshot);
    const unlocked = this.lockHistory(`transcript.history.${direction}`);
    if (!unlocked.ok) return unlocked;
    const source = this.#transcript.snapshot;
    const start =
      direction === "older"
        ? Math.max(0, current.start - this.#windowSize)
        : Math.min(Math.max(0, current.total - this.#windowSize), current.start + this.#windowSize);
    this.#windowStart = start;
    const window = this.#transcript.materialize(this.#windowSize, start);
    return this.publish(source, { window });
  }

  private lockHistory(operation: string): ControllerResult<TranscriptSnapshot> {
    const source = this.#transcript.snapshot;
    if (!source.followTail) return success(source);
    const changed = this.#transcript.setFollowTail(false);
    if (!changed.ok) {
      return failure(
        invalidInput(operation, changed.error.operation, "an active transcript source"),
      );
    }
    return changed;
  }

  private ready(operation: string): ControllerResult<TranscriptSearchSnapshot> {
    const active = this.active(operation);
    if (!active.ok) return active;
    return this.syncSource();
  }

  private syncSource(): ControllerResult<TranscriptSearchSnapshot> {
    const source = this.#transcript.snapshot;
    if (source.revision === this.snapshot.sourceRevision) return success(this.snapshot);
    const previous = this.snapshot.activeMatch;
    const result = this.search(source.entries, this.snapshot.query);
    const activeIndex = preserveMatch(result.matches, previous);
    const window = this.readWindow(source);
    return this.publish(source, { result, activeIndex, window });
  }

  private search(
    entries: readonly TranscriptEntry[],
    query: string,
    overrides: TranscriptSearchOptionsPatch = {},
  ): TranscriptSearchResult {
    return findTranscriptMatches(entries, {
      query,
      caseSensitive: overrides.caseSensitive ?? this.snapshot.caseSensitive,
      wholeWord: overrides.wholeWord ?? this.snapshot.wholeWord,
      maxMatches: this.#maxMatches,
      maxScanBytes: this.#maxScanBytes,
    });
  }

  private readWindow(source: TranscriptSnapshot): TranscriptWindow {
    const window = this.#transcript.materialize(this.#windowSize, this.#windowStart);
    if (source.followTail) this.#windowStart = window.start;
    else this.#windowStart = Math.max(0, window.start);
    return window;
  }

  private publish(
    source: TranscriptSnapshot,
    overrides: {
      readonly query?: string;
      readonly caseSensitive?: boolean;
      readonly wholeWord?: boolean;
      readonly wrap?: boolean;
      readonly result?: TranscriptSearchResult;
      readonly activeIndex?: number;
      readonly window: TranscriptWindow;
    },
  ): ControllerResult<TranscriptSearchSnapshot> {
    const result = overrides.result ?? this.snapshot.result;
    const activeIndex = overrides.activeIndex ?? this.snapshot.activeIndex;
    return this.commit(
      makeSnapshot(
        source,
        this.nextRevision(),
        overrides.query ?? this.snapshot.query,
        overrides.caseSensitive ?? this.snapshot.caseSensitive,
        overrides.wholeWord ?? this.snapshot.wholeWord,
        overrides.wrap ?? this.snapshot.wrap,
        this.#maxMatches,
        this.#maxScanBytes,
        this.#windowSize,
        result,
        activeIndex,
        overrides.window,
      ),
    );
  }
}

/** Search transcript entries without constructing a controller or copying rows. */
export function findTranscriptMatches(
  entries: readonly TranscriptEntry[],
  options: TranscriptSearchOptions = {},
): TranscriptSearchResult {
  const query = normalizeQuery(options.query ?? "", "transcript.search.query");
  const caseSensitive = normalizeBoolean(options.caseSensitive ?? true, "caseSensitive");
  const wholeWord = normalizeBoolean(options.wholeWord ?? false, "wholeWord");
  const maxMatches = boundedMaximum(
    options.maxMatches ?? MAX_TRANSCRIPT_SEARCH_MATCHES,
    MAX_TRANSCRIPT_SEARCH_MATCHES,
    "maxMatches",
  );
  const maxScanBytes = boundedMaximum(
    options.maxScanBytes ?? MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
    MAX_TRANSCRIPT_SEARCH_SCAN_BYTES,
    "maxScanBytes",
  );
  if (query.length === 0) {
    return Object.freeze({
      kind: "empty" as const,
      query: "" as const,
      matches: Object.freeze([]),
      scannedEntries: 0,
      scannedBytes: 0,
      truncated: false as const,
    });
  }
  const matches: TranscriptSearchMatch[] = [];
  let scannedBytes = 0;
  let scannedEntries = 0;
  let scanLimited = false;
  let matchLimited = false;
  const expression = new RegExp(escapeRegExp(query), caseSensitive ? "gu" : "giu");
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) continue;
    const entryBytes = utf8ByteLength(entry.content);
    if (scannedBytes + entryBytes > maxScanBytes) {
      scanLimited = true;
      break;
    }
    scannedEntries += 1;
    scannedBytes += entryBytes;
    expression.lastIndex = 0;
    let found: RegExpExecArray | null;
    while ((found = expression.exec(entry.content)) !== null) {
      const start = found.index;
      const end = start + found[0].length;
      if (wholeWord && !isWholeWord(entry.content, start, end)) continue;
      if (matches.length >= maxMatches) {
        matchLimited = true;
        break;
      }
      matches.push(
        Object.freeze({
          entryId: entry.id,
          entryKey: entryKey(entry.id),
          entryIndex: index,
          start,
          end,
        }),
      );
      if (found[0].length === 0) expression.lastIndex += 1;
    }
    if (matchLimited) break;
  }
  const frozenMatches = Object.freeze(matches);
  if (scanLimited || matchLimited) {
    const reason: TranscriptSearchLimitReason =
      scanLimited && matchLimited
        ? "matches-and-scan-bytes"
        : matchLimited
          ? "matches"
          : "scan-bytes";
    return Object.freeze({
      kind: "limit" as const,
      query,
      matches: frozenMatches,
      scannedEntries,
      scannedBytes,
      reason,
      truncated: true as const,
    });
  }
  return Object.freeze({
    kind: frozenMatches.length === 0 ? ("not-found" as const) : ("matches" as const),
    query,
    matches: frozenMatches,
    scannedEntries,
    scannedBytes,
    truncated: false as const,
  });
}

function makeSnapshot(
  source: TranscriptSnapshot,
  revision: bigint,
  query: string,
  caseSensitive: boolean,
  wholeWord: boolean,
  wrap: boolean,
  maxMatches: number,
  maxScanBytes: number,
  windowSize: number,
  result: TranscriptSearchResult,
  activeIndex: number,
  window: TranscriptWindow,
): TranscriptSearchSnapshot {
  const safeIndex = activeIndex >= 0 && activeIndex < result.matches.length ? activeIndex : -1;
  const activeMatch = safeIndex < 0 ? undefined : result.matches[safeIndex];
  return Object.freeze({
    kind: "transcript-search" as const,
    revision,
    status: "active" as const,
    sourceRevision: source.revision,
    query,
    caseSensitive,
    wholeWord,
    wrap,
    maxMatches,
    maxScanBytes,
    windowSize,
    result,
    matches: result.matches,
    activeIndex: safeIndex,
    activeMatch,
    window,
    followTail: source.followTail,
    actions: actionDescriptors(query, result, safeIndex, window, source.followTail),
  });
}

function actionDescriptors(
  query: string,
  result: TranscriptSearchResult,
  activeIndex: number,
  window: TranscriptWindow,
  followTail: boolean,
): readonly TranscriptActionDescriptor[] {
  return Object.freeze([
    action("transcript.search.next", "next match", "Enter", result.matches.length > 0),
    action(
      "transcript.search.previous",
      "previous match",
      "Shift+Enter",
      result.matches.length > 0,
    ),
    action("transcript.search.first", "first match", undefined, result.matches.length > 0),
    action("transcript.search.last", "last match", undefined, result.matches.length > 0),
    action("transcript.search.clear", "clear search", "Escape", query.length > 0),
    action("transcript.search.select", "select match", undefined, activeIndex >= 0),
    action("transcript.search.toggle-case", "toggle case", undefined, true),
    action("transcript.search.toggle-word", "toggle whole word", undefined, true),
    action("transcript.search.toggle-wrap", "toggle wrap", undefined, true),
    action("transcript.history.older", "older entries", "PageUp", window.hasEarlier),
    action("transcript.history.newer", "newer entries", "PageDown", window.hasLater),
    action("transcript.follow-tail", "follow tail", "End", !followTail),
  ]);
}

function action(
  id: TranscriptActionId,
  label: string,
  shortcut: string | undefined,
  enabled: boolean,
): TranscriptActionDescriptor {
  return Object.freeze({
    id,
    label,
    ...(shortcut === undefined ? {} : { shortcut }),
    enabled,
  });
}

function searchDispatch(
  commandId: string,
  before: TranscriptSearchSnapshot,
  snapshot: TranscriptSearchSnapshot,
): ControllerResult<ControllerDispatch<TranscriptSearchSnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot.revision !== before.revision,
      activated: false,
      snapshot,
    }),
  );
}

function preserveMatch(
  matches: readonly TranscriptSearchMatch[],
  previous: TranscriptSearchMatch | undefined,
): number {
  if (matches.length === 0) return -1;
  if (previous !== undefined) {
    const index = matches.findIndex(
      (match) =>
        match.entryKey === previous.entryKey &&
        match.start === previous.start &&
        match.end === previous.end,
    );
    if (index >= 0) return index;
  }
  return 0;
}

function requireTranscript(value: TranscriptController): TranscriptController {
  if (!(value instanceof TranscriptController)) {
    throw new ControllerInputError("transcript must be a TranscriptController");
  }
  return value;
}

function normalizeQuery(value: string, operation: string): string {
  if (typeof value !== "string")
    throw new ControllerInputError(`${operation} query must be a string`);
  if (value.length > MAX_TRANSCRIPT_SEARCH_QUERY_LENGTH) {
    throw new ControllerInputError(
      `${operation} query exceeds ${String(MAX_TRANSCRIPT_SEARCH_QUERY_LENGTH)} UTF-16 units`,
    );
  }
  if (utf8ByteLength(value) > MAX_TRANSCRIPT_SEARCH_QUERY_BYTES) {
    throw new ControllerInputError(
      `${operation} query exceeds ${String(MAX_TRANSCRIPT_SEARCH_QUERY_BYTES)} UTF-8 bytes`,
    );
  }
  return value;
}

function normalizeQueryResult(value: string, operation: string): ControllerResult<string> {
  try {
    return success(normalizeQuery(value, operation));
  } catch (cause: unknown) {
    return failure(invalidInput(operation, describeValue(cause), "a bounded UTF-8 search query"));
  }
}

function normalizeBoolean(value: boolean, operation: string): boolean {
  if (typeof value !== "boolean") throw new ControllerInputError(`${operation} must be a boolean`);
  return value;
}

function boundedMaximum(value: number, maximum: number, name: string): number {
  if (!isFiniteInteger(value) || value < 1 || value > maximum) {
    throw new ControllerInputError(`${name} must be between 1 and ${String(maximum)}`);
  }
  return value;
}

function entryKey(value: TranscriptKey): string {
  return `${typeof value}:${String(value)}`;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isWholeWord(text: string, start: number, end: number): boolean {
  return (
    !isWordCharacter(previousCodePoint(text, start)) && !isWordCharacter(nextCodePoint(text, end))
  );
}

function previousCodePoint(text: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const previous = text.charCodeAt(index - 1);
  if (previous >= 0xdc00 && previous <= 0xdfff && index >= 2) {
    const leading = text.charCodeAt(index - 2);
    if (leading >= 0xd800 && leading <= 0xdbff) return text.slice(index - 2, index);
  }
  return text.slice(index - 1, index);
}

function nextCodePoint(text: string, index: number): string | undefined {
  const codePoint = text.codePointAt(index);
  return codePoint === undefined ? undefined : String.fromCodePoint(codePoint);
}

const WORD_CHARACTER = /^[\p{Letter}\p{Number}_]$/u;

function isWordCharacter(value: string | undefined): boolean {
  return value !== undefined && WORD_CHARACTER.test(value);
}

function describeValue(value: unknown): string {
  if (value instanceof Error) return `${value.name}:${value.message.length}`;
  return typeof value;
}
