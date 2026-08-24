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
import { isWellFormedUtf16 } from "./text-input-commands.ts";
import { type TextInputController, type TextInputSnapshot } from "./text-input.ts";
import {
  MAX_EDITOR_REPLACEMENT_LENGTH,
  MAX_EDITOR_SEARCH_MATCHES,
  MAX_EDITOR_SEARCH_QUERY_LENGTH,
  MAX_EDITOR_SEARCH_TEXT_LENGTH,
} from "./editor-tool-limits.ts";

export interface EditorSearchMatch {
  readonly start: number;
  readonly end: number;
}

export interface EditorSearchQueryOptions {
  readonly query?: string;
  readonly caseSensitive?: boolean;
  readonly wholeWord?: boolean;
  readonly maxMatches?: number;
}

export interface EditorSearchResult {
  readonly matches: readonly EditorSearchMatch[];
  readonly truncated: boolean;
}

export interface EditorSearchSnapshot extends ControllerSnapshot {
  readonly kind: "editor-search";
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly wrap: boolean;
  readonly textLength: number;
  readonly matches: readonly EditorSearchMatch[];
  readonly activeIndex: number;
  readonly truncated: boolean;
}

export interface EditorSearchControllerOptions extends EditorSearchQueryOptions {
  readonly text?: string;
  readonly wrap?: boolean;
}

export interface EditorSearchOptionsPatch {
  readonly caseSensitive?: boolean;
  readonly wholeWord?: boolean;
  readonly wrap?: boolean;
}

/**
 * Bounded literal search for editor surfaces. Matching is deliberately
 * literal rather than user-supplied regular expression execution, so a
 * search cannot inject a pattern with unbounded backtracking.
 */
export function findEditorMatches(
  text: string,
  options: EditorSearchQueryOptions = {},
): EditorSearchResult {
  const normalizedText = validateEditorText(text, "editor.search.text");
  const query = validateSearchQuery(options.query ?? "", "editor.search.query");
  const caseSensitive = validateBoolean(options.caseSensitive ?? true, "caseSensitive");
  const wholeWord = validateBoolean(options.wholeWord ?? false, "wholeWord");
  const maxMatches = validateSearchMatchLimit(options.maxMatches ?? MAX_EDITOR_SEARCH_MATCHES);
  return searchText(normalizedText, query, caseSensitive, wholeWord, maxMatches);
}

export class EditorSearchController extends ControllerBase<EditorSearchSnapshot> {
  readonly #maxMatches: number;
  #text: string;

  constructor(options: EditorSearchControllerOptions = {}) {
    const text = validateEditorText(options.text ?? "", "editor.search.create");
    const query = validateSearchQuery(options.query ?? "", "editor.search.create");
    const caseSensitive = validateBoolean(options.caseSensitive ?? true, "caseSensitive");
    const wholeWord = validateBoolean(options.wholeWord ?? false, "wholeWord");
    const wrap = validateBoolean(options.wrap ?? true, "wrap");
    const maxMatches = validateSearchMatchLimit(options.maxMatches ?? MAX_EDITOR_SEARCH_MATCHES);
    const result = searchText(text, query, caseSensitive, wholeWord, maxMatches);
    super(
      Object.freeze({
        kind: "editor-search" as const,
        revision: 0n,
        status: "active" as const,
        query,
        caseSensitive,
        wholeWord,
        wrap,
        textLength: text.length,
        matches: result.matches,
        activeIndex: result.matches.length > 0 ? 0 : -1,
        truncated: result.truncated,
      }),
    );
    this.#maxMatches = maxMatches;
    this.#text = text;
  }

  setText(text: string): ControllerResult<EditorSearchSnapshot> {
    const active = this.active("editor.search.set-text");
    if (!active.ok) return active;
    const normalized = validateEditorTextResult(text, "editor.search.set-text");
    if (!normalized.ok) return normalized;
    if (normalized.value === this.#text) return success(this.snapshot);
    const previousText = this.#text;
    this.#text = normalized.value;
    const next = this.searchSnapshot(this.snapshot.query, this.snapshot.activeIndex, true);
    const committed = this.commit(next);
    if (!committed.ok) this.#text = previousText;
    return committed;
  }

  setQuery(query: string): ControllerResult<EditorSearchSnapshot> {
    const active = this.active("editor.search.set-query");
    if (!active.ok) return active;
    const normalized = validateSearchQueryResult(query, "editor.search.set-query");
    if (!normalized.ok) return normalized;
    if (normalized.value === this.snapshot.query) return success(this.snapshot);
    return this.commit(this.searchSnapshot(normalized.value, 0, true));
  }

  setOptions(options: EditorSearchOptionsPatch): ControllerResult<EditorSearchSnapshot> {
    const active = this.active("editor.search.set-options");
    if (!active.ok) return active;
    const nextCaseSensitive =
      options.caseSensitive === undefined
        ? this.snapshot.caseSensitive
        : validateBoolean(options.caseSensitive, "caseSensitive");
    const nextWholeWord =
      options.wholeWord === undefined
        ? this.snapshot.wholeWord
        : validateBoolean(options.wholeWord, "wholeWord");
    const nextWrap =
      options.wrap === undefined ? this.snapshot.wrap : validateBoolean(options.wrap, "wrap");
    if (
      nextCaseSensitive === this.snapshot.caseSensitive &&
      nextWholeWord === this.snapshot.wholeWord &&
      nextWrap === this.snapshot.wrap
    ) {
      return success(this.snapshot);
    }
    return this.commit(
      this.searchSnapshot(this.snapshot.query, 0, true, {
        caseSensitive: nextCaseSensitive,
        wholeWord: nextWholeWord,
        wrap: nextWrap,
      }),
    );
  }

  next(): ControllerResult<EditorSearchSnapshot> {
    const active = this.active("editor.search.next");
    if (!active.ok) return active;
    const index = this.snapshot.activeIndex;
    if (this.snapshot.matches.length === 0) return success(this.snapshot);
    if (index < 0) return this.selectMatch(0);
    if (index + 1 < this.snapshot.matches.length) return this.selectMatch(index + 1);
    return this.snapshot.wrap ? this.selectMatch(0) : success(this.snapshot);
  }

  previous(): ControllerResult<EditorSearchSnapshot> {
    const active = this.active("editor.search.previous");
    if (!active.ok) return active;
    const index = this.snapshot.activeIndex;
    if (this.snapshot.matches.length === 0) return success(this.snapshot);
    if (index <= 0) {
      return this.snapshot.wrap
        ? this.selectMatch(this.snapshot.matches.length - 1)
        : success(this.snapshot);
    }
    return this.selectMatch(index - 1);
  }

  first(): ControllerResult<EditorSearchSnapshot> {
    const active = this.active("editor.search.first");
    if (!active.ok) return active;
    return this.snapshot.matches.length === 0 ? success(this.snapshot) : this.selectMatch(0);
  }

  last(): ControllerResult<EditorSearchSnapshot> {
    const active = this.active("editor.search.last");
    if (!active.ok) return active;
    return this.snapshot.matches.length === 0
      ? success(this.snapshot)
      : this.selectMatch(this.snapshot.matches.length - 1);
  }

  clear(): ControllerResult<EditorSearchSnapshot> {
    return this.setQuery("");
  }

  /**
   * Replace the active match through TextInputController's public editing
   * path. The insert is one history unit and can therefore be undone without
   * reaching into the controller's private history implementation.
   */
  replaceCurrent(
    controller: TextInputController,
    replacement: string,
  ): ControllerResult<TextInputSnapshot> {
    const active = this.active("editor.search.replace-current");
    if (!active.ok) return active;
    const validReplacement = validateReplacementResult(
      replacement,
      "editor.search.replace-current",
    );
    if (!validReplacement.ok) return validReplacement;
    const match = this.activeMatch("editor.search.replace-current");
    if (!match.ok) return match;
    const fresh = this.requireFreshText(controller, "editor.search.replace-current");
    if (!fresh.ok) return fresh;
    const selected = controller.setSelection(match.value.start, match.value.end);
    if (!selected.ok) return selected;
    const inserted = controller.dispatch({
      kind: "command",
      commandId: "input.insert",
      text: validReplacement.value,
    });
    if (!inserted.ok) return failure(inserted.error);
    this.syncAfterEdit(inserted.value.snapshot.value, this.snapshot.activeIndex);
    return success(inserted.value.snapshot);
  }

  /** Replace every match as one TextInputController history unit. */
  replaceAll(
    controller: TextInputController,
    replacement: string,
  ): ControllerResult<TextInputSnapshot> {
    const active = this.active("editor.search.replace-all");
    if (!active.ok) return active;
    const validReplacement = validateReplacementResult(replacement, "editor.search.replace-all");
    if (!validReplacement.ok) return validReplacement;
    const fresh = this.requireFreshText(controller, "editor.search.replace-all");
    if (!fresh.ok) return fresh;
    if (this.snapshot.matches.length === 0) return success(controller.snapshot);
    if (this.snapshot.truncated) {
      return failure(
        invalidInput(
          "editor.search.replace-all",
          "truncated search matches",
          "a non-truncated search result",
        ),
      );
    }
    const replaced = replaceMatches(
      this.#text,
      this.snapshot.matches,
      validReplacement.value,
      "editor.search.replace-all",
    );
    if (!replaced.ok) return replaced;
    const updated = controller.setValue(replaced.value);
    if (!updated.ok) return updated;
    this.syncAfterEdit(updated.value.value, this.snapshot.activeIndex);
    return updated;
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<EditorSearchSnapshot>> {
    const active = this.active("editor.search.dispatch");
    if (!active.ok) return active;
    const before = this.snapshot;
    if (input.kind === "command") {
      const result = this.dispatchCommand(input.commandId, input.text, input.index);
      if (!result.ok) return result;
      return searchDispatch(input.commandId, before, result.value);
    }
    if (input.kind === "keyboard") {
      const shift = input.modifiers?.includes("shift") ?? false;
      const result =
        input.key === "Escape"
          ? this.clear()
          : input.key === "F3" || input.key === "Enter"
            ? shift
              ? this.previous()
              : this.next()
            : failure<EditorSearchSnapshot>(
                invalidInput("editor.search.keyboard", input.key, "Enter, F3, or Escape"),
              );
      if (!result.ok) return result;
      const commandId =
        input.key === "Escape"
          ? "editor.search.clear"
          : shift
            ? "editor.search.previous"
            : "editor.search.next";
      return searchDispatch(commandId, before, result.value);
    }
    if (input.gesture === "activate" && input.index !== undefined) {
      const result = this.selectMatch(input.index);
      if (!result.ok) return result;
      return searchDispatch("editor.search.select", before, result.value);
    }
    return failure(
      invalidInput("editor.search.pointer", input.gesture, "activate with a match index"),
    );
  }

  private dispatchCommand(
    commandId: string,
    text: string | undefined,
    index: number | undefined,
  ): ControllerResult<EditorSearchSnapshot> {
    switch (commandId) {
      case "editor.search.query":
      case "editor.search.set-query":
        return text === undefined
          ? failure(invalidInput(commandId, "missing text", "a bounded search query"))
          : this.setQuery(text);
      case "editor.search.text":
      case "editor.search.set-text":
        return text === undefined
          ? failure(invalidInput(commandId, "missing text", "bounded editor text"))
          : this.setText(text);
      case "editor.search.next":
        return this.next();
      case "editor.search.previous":
        return this.previous();
      case "editor.search.first":
        return this.first();
      case "editor.search.last":
        return this.last();
      case "editor.search.clear":
        return this.clear();
      case "editor.search.select":
        return index === undefined
          ? failure(invalidInput(commandId, "missing index", "an existing match index"))
          : this.selectMatch(index);
      case "editor.search.toggle-case":
        return this.setOptions({ caseSensitive: !this.snapshot.caseSensitive });
      case "editor.search.toggle-word":
        return this.setOptions({ wholeWord: !this.snapshot.wholeWord });
      case "editor.search.toggle-wrap":
        return this.setOptions({ wrap: !this.snapshot.wrap });
      default:
        return failure(
          invalidInput("editor.search.command", commandId, "an editor search command"),
        );
    }
  }

  private selectMatch(index: number): ControllerResult<EditorSearchSnapshot> {
    if (!isFiniteInteger(index) || index < 0 || index >= this.snapshot.matches.length) {
      return failure(
        invalidInput(
          "editor.search.select",
          String(index),
          `an integer match index between 0 and ${Math.max(0, this.snapshot.matches.length - 1)}`,
        ),
      );
    }
    if (index === this.snapshot.activeIndex) return success(this.snapshot);
    return this.commit(
      Object.freeze({ ...this.snapshot, revision: this.nextRevision(), activeIndex: index }),
    );
  }

  private activeMatch(operation: string): ControllerResult<EditorSearchMatch> {
    const index = this.snapshot.activeIndex;
    const match = index < 0 ? undefined : this.snapshot.matches[index];
    return match === undefined
      ? failure(invalidInput(operation, "no active match", "a search query with a match"))
      : success(match);
  }

  private requireFreshText(
    controller: TextInputController,
    operation: string,
  ): ControllerResult<true> {
    return controller.snapshot.value === this.#text
      ? success(true)
      : failure(invalidInput(operation, "stale search text", "search text matching the editor"));
  }

  private syncAfterEdit(text: string, activeIndex: number): void {
    this.#text = text;
    const next = this.searchSnapshot(this.snapshot.query, activeIndex, false);
    if (next.revision !== this.snapshot.revision) void this.commit(next);
  }

  private searchSnapshot(
    query: string,
    activeIndex: number,
    resetActive: boolean,
    overrides: EditorSearchOptionsPatch = {},
  ): EditorSearchSnapshot {
    const caseSensitive = overrides.caseSensitive ?? this.snapshot.caseSensitive;
    const wholeWord = overrides.wholeWord ?? this.snapshot.wholeWord;
    const wrap = overrides.wrap ?? this.snapshot.wrap;
    const result = searchText(this.#text, query, caseSensitive, wholeWord, this.#maxMatches);
    const nextActive = resetActive
      ? result.matches.length > 0
        ? 0
        : -1
      : activeSearchIndex(result.matches, activeIndex);
    return Object.freeze({
      ...this.snapshot,
      revision: this.nextRevision(),
      query,
      caseSensitive,
      wholeWord,
      wrap,
      textLength: this.#text.length,
      matches: result.matches,
      activeIndex: nextActive,
      truncated: result.truncated,
    });
  }
}

function searchDispatch(
  commandId: string,
  before: EditorSearchSnapshot,
  snapshot: EditorSearchSnapshot,
): ControllerResult<ControllerDispatch<EditorSearchSnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot.revision !== before.revision,
      activated: false,
      snapshot,
    }),
  );
}

function searchText(
  text: string,
  query: string,
  caseSensitive: boolean,
  wholeWord: boolean,
  maxMatches: number,
): EditorSearchResult {
  if (query.length === 0) return Object.freeze({ matches: Object.freeze([]), truncated: false });
  const expression = new RegExp(escapeRegExp(query), caseSensitive ? "gu" : "giu");
  const matches: EditorSearchMatch[] = [];
  let truncated = false;
  let found: RegExpExecArray | null;
  while ((found = expression.exec(text)) !== null) {
    const start = found.index;
    const end = start + found[0].length;
    if (!wholeWord || isWholeWord(text, start, end)) {
      if (matches.length >= maxMatches) {
        truncated = true;
        break;
      }
      matches.push(Object.freeze({ start, end }));
    }
    if (found[0].length === 0) expression.lastIndex += 1;
  }
  return Object.freeze({ matches: Object.freeze(matches), truncated });
}

function replaceMatches(
  text: string,
  matches: readonly EditorSearchMatch[],
  replacement: string,
  operation: string,
): ControllerResult<string> {
  let nextLength = text.length;
  for (const match of matches) nextLength += replacement.length - (match.end - match.start);
  if (nextLength > MAX_EDITOR_SEARCH_TEXT_LENGTH) {
    return failure(
      invalidInput(
        operation,
        String(nextLength),
        `replacement result within ${MAX_EDITOR_SEARCH_TEXT_LENGTH} UTF-16 units`,
      ),
    );
  }
  let cursor = 0;
  let next = "";
  for (const match of matches) {
    next += text.slice(cursor, match.start);
    next += replacement;
    cursor = match.end;
  }
  next += text.slice(cursor);
  return success(next);
}

function isWholeWord(text: string, start: number, end: number): boolean {
  return (
    !isWordCharacter(previousCodePoint(text, start)) && !isWordCharacter(nextCodePoint(text, end))
  );
}

function previousCodePoint(text: string, index: number): string | undefined {
  if (index <= 0) return undefined;
  const codePoint = text.codePointAt(index - 1);
  if (codePoint === undefined) return undefined;
  const width = codePoint > 0xffff ? 2 : 1;
  return text.slice(index - width, index);
}

function nextCodePoint(text: string, index: number): string | undefined {
  const codePoint = text.codePointAt(index);
  if (codePoint === undefined) return undefined;
  return String.fromCodePoint(codePoint);
}

const WORD_CHARACTER = /^[\p{Letter}\p{Number}_]$/u;

function isWordCharacter(value: string | undefined): boolean {
  return value !== undefined && WORD_CHARACTER.test(value);
}

function activeSearchIndex(matches: readonly EditorSearchMatch[], requested: number): number {
  if (matches.length === 0) return -1;
  if (requested < 0) return 0;
  return Math.min(requested, matches.length - 1);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function validateEditorText(value: string, operation: string): string {
  const result = validateEditorTextResult(value, operation);
  if (!result.ok) throw new ControllerInputError(result.error.received[0] ?? "invalid editor text");
  return result.value;
}

function validateEditorTextResult(value: string, operation: string): ControllerResult<string> {
  if (typeof value !== "string") {
    return failure(invalidInput(operation, typeof value, "bounded well-formed UTF-16 text"));
  }
  if (value.length > MAX_EDITOR_SEARCH_TEXT_LENGTH) {
    return failure(
      invalidInput(
        operation,
        String(value.length),
        `text within ${MAX_EDITOR_SEARCH_TEXT_LENGTH} UTF-16 units`,
      ),
    );
  }
  if (!isWellFormedUtf16(value)) {
    return failure(invalidInput(operation, "malformed UTF-16 text", "well-formed UTF-16 text"));
  }
  return success(value);
}

function validateSearchQuery(value: string, operation: string): string {
  const result = validateSearchQueryResult(value, operation);
  if (!result.ok)
    throw new ControllerInputError(result.error.received[0] ?? "invalid search query");
  return result.value;
}

function validateSearchQueryResult(value: string, operation: string): ControllerResult<string> {
  if (typeof value !== "string") {
    return failure(invalidInput(operation, typeof value, "a bounded search query"));
  }
  if (value.length > MAX_EDITOR_SEARCH_QUERY_LENGTH) {
    return failure(
      invalidInput(
        operation,
        String(value.length),
        `query within ${MAX_EDITOR_SEARCH_QUERY_LENGTH} UTF-16 units`,
      ),
    );
  }
  if (!isWellFormedUtf16(value)) {
    return failure(invalidInput(operation, "malformed UTF-16 text", "well-formed UTF-16 text"));
  }
  return success(value);
}

function validateReplacementResult(value: string, operation: string): ControllerResult<string> {
  if (typeof value !== "string") {
    return failure(invalidInput(operation, typeof value, "a bounded replacement"));
  }
  if (value.length > MAX_EDITOR_REPLACEMENT_LENGTH) {
    return failure(
      invalidInput(
        operation,
        String(value.length),
        `replacement within ${MAX_EDITOR_REPLACEMENT_LENGTH} UTF-16 units`,
      ),
    );
  }
  if (!isWellFormedUtf16(value)) {
    return failure(invalidInput(operation, "malformed UTF-16 text", "well-formed UTF-16 text"));
  }
  return success(value);
}

function validateSearchMatchLimit(value: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > MAX_EDITOR_SEARCH_MATCHES) {
    throw new ControllerInputError(`maxMatches must be between 1 and ${MAX_EDITOR_SEARCH_MATCHES}`);
  }
  return value;
}

function validateBoolean(value: boolean, name: string): boolean {
  if (typeof value !== "boolean") throw new ControllerInputError(`${name} must be boolean`);
  return value;
}
