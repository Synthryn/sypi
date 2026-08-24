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

export const MAX_PROMPT_COMPLETION_CANDIDATES = 512;
export const MAX_PROMPT_COMPLETION_QUERY_LENGTH = 4_096;
export const MAX_PROMPT_COMPLETION_ID_LENGTH = 256;
export const MAX_PROMPT_COMPLETION_LABEL_LENGTH = 4_096;
export const MAX_PROMPT_COMPLETION_DETAIL_LENGTH = 4_096;
export const MAX_PROMPT_COMPLETION_INSERT_LENGTH = 16_384;

export interface PromptCompletionItem {
  readonly id: string;
  readonly label: string;
  readonly insertText?: string;
  readonly detail?: string;
  readonly disabled?: boolean;
}

export interface PromptCompletionProviderRequest {
  readonly query: string;
  readonly signal: AbortSignal;
  readonly generation: bigint;
}

export type PromptCompletionProvider = (
  request: PromptCompletionProviderRequest,
) => readonly PromptCompletionItem[] | Promise<readonly PromptCompletionItem[]>;

export interface PromptCompletionSnapshot extends ControllerSnapshot {
  readonly kind: "prompt-completion";
  readonly query: string;
  readonly open: boolean;
  readonly loading: boolean;
  readonly items: readonly PromptCompletionItem[];
  readonly activeIndex: number;
  readonly loop: boolean;
  readonly requestGeneration: bigint;
  readonly error?: string;
}

export interface PromptCompletionControllerOptions {
  readonly provider: PromptCompletionProvider;
  readonly query?: string;
  readonly open?: boolean;
  readonly loop?: boolean;
  readonly maxItems?: number;
}

/**
 * Owns the async completion lifecycle for a prompt without owning its editor.
 * Each query gets an AbortSignal and generation. Older provider results are
 * ignored even when a provider does not observe cancellation.
 */
export class PromptCompletionController extends ControllerBase<PromptCompletionSnapshot> {
  readonly #provider: PromptCompletionProvider;
  readonly #maxItems: number;
  #generation = 0n;
  #abortController: AbortController | undefined;

  constructor(options: PromptCompletionControllerOptions) {
    if (typeof options.provider !== "function") {
      throw new ControllerInputError("provider must be a function");
    }
    const maxItems = validateLimit(
      options.maxItems ?? MAX_PROMPT_COMPLETION_CANDIDATES,
      "maxItems",
      MAX_PROMPT_COMPLETION_CANDIDATES,
    );
    const query = normalizeQuery(options.query ?? "");
    super(
      Object.freeze({
        kind: "prompt-completion" as const,
        revision: 0n,
        status: "active" as const,
        query,
        open: options.open ?? false,
        loading: false,
        items: Object.freeze([]),
        activeIndex: -1,
        loop: options.loop ?? true,
        requestGeneration: 0n,
      }),
    );
    this.#provider = options.provider;
    this.#maxItems = maxItems;
  }

  /** Starts a new provider request and opens the completion surface. */
  setQuery(query: string): Promise<ControllerResult<PromptCompletionSnapshot>> {
    const active = this.active("prompt.completion.query");
    if (!active.ok) return Promise.resolve(active);
    if (typeof query !== "string") {
      return Promise.resolve(
        failure(invalidInput("prompt.completion.query", typeof query, "text")),
      );
    }
    const normalized = normalizeQuery(query);
    if (normalized === this.snapshot.query && this.snapshot.loading) {
      return Promise.resolve(success(this.snapshot));
    }
    return this.beginRequest(normalized);
  }

  /** Re-runs the provider for the current query. */
  refresh(): Promise<ControllerResult<PromptCompletionSnapshot>> {
    const active = this.active("prompt.completion.refresh");
    if (!active.ok) return Promise.resolve(active);
    return this.beginRequest(this.snapshot.query);
  }

  open(): ControllerResult<PromptCompletionSnapshot> {
    const active = this.active("prompt.completion.open");
    if (!active.ok) return active;
    if (this.snapshot.open) return success(this.snapshot);
    return this.commit(
      Object.freeze({ ...this.snapshot, revision: this.nextRevision(), open: true }),
    );
  }

  /** Cancels an in-flight request while preserving the current candidates. */
  cancel(): ControllerResult<PromptCompletionSnapshot> {
    const active = this.active("prompt.completion.cancel");
    if (!active.ok) return active;
    if (!this.snapshot.loading) return success(this.snapshot);
    this.invalidateRequest();
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        loading: false,
        error: undefined,
      }),
    );
  }

  close(): ControllerResult<PromptCompletionSnapshot> {
    const active = this.active("prompt.completion.close");
    if (!active.ok) return active;
    this.invalidateRequest();
    if (!this.snapshot.open && !this.snapshot.loading) return success(this.snapshot);
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        open: false,
        loading: false,
        error: undefined,
      }),
    );
  }

  move(amount = 1): ControllerResult<PromptCompletionSnapshot> {
    const active = this.active("prompt.completion.move");
    if (!active.ok) return active;
    if (!isFiniteInteger(amount) || Math.abs(amount) > MAX_PROMPT_COMPLETION_CANDIDATES) {
      return failure(
        invalidInput("prompt.completion.move", String(amount), "a bounded integer step"),
      );
    }
    const enabled = enabledIndexes(this.snapshot.items);
    if (enabled.length === 0 || amount === 0) return success(this.snapshot);
    const currentPosition = Math.max(0, enabled.indexOf(this.snapshot.activeIndex));
    const nextPosition = moveIndex(currentPosition, amount, enabled.length, this.snapshot.loop);
    return this.select(enabled[nextPosition] ?? enabled[0] ?? -1);
  }

  select(index: number): ControllerResult<PromptCompletionSnapshot> {
    const active = this.active("prompt.completion.select");
    if (!active.ok) return active;
    if (!isFiniteInteger(index) || index < 0 || index >= this.snapshot.items.length) {
      return failure(
        invalidInput("prompt.completion.select", String(index), "an existing item index"),
      );
    }
    const item = this.snapshot.items[index];
    if (item === undefined || item.disabled === true) {
      return failure(
        invalidInput("prompt.completion.select", String(index), "an enabled item index"),
      );
    }
    if (index === this.snapshot.activeIndex) return success(this.snapshot);
    return this.commit(
      Object.freeze({ ...this.snapshot, revision: this.nextRevision(), activeIndex: index }),
    );
  }

  dispatch(input: ControllerInput): ControllerResult<ControllerDispatch<PromptCompletionSnapshot>> {
    const active = this.active("prompt.completion.dispatch");
    if (!active.ok) return active;
    const before = this.snapshot;
    if (input.kind === "command") {
      if (input.commandId === "prompt.completion.query") {
        const request = this.setQuery(input.text ?? "");
        void request;
        return completionDispatch(input.commandId, before, this.snapshot, false);
      }
      const result = this.dispatchCommand(input.commandId, input.index, input.amount);
      if (!result.ok) return result;
      return completionDispatch(input.commandId, before, result.value, false);
    }
    if (input.kind === "keyboard") {
      if (input.key === "Escape") {
        const result = this.close();
        if (!result.ok) return result;
        return completionDispatch("prompt.completion.close", before, result.value, false);
      }
      if (input.key === "ArrowDown") {
        const result = this.move(1);
        if (!result.ok) return result;
        return completionDispatch("prompt.completion.next", before, result.value, false);
      }
      if (input.key === "ArrowUp") {
        const result = this.move(-1);
        if (!result.ok) return result;
        return completionDispatch("prompt.completion.previous", before, result.value, false);
      }
      if (input.key === "Home" || input.key === "End") {
        const result = this.selectBoundary(input.key === "Home");
        if (!result.ok) return result;
        return completionDispatch(
          input.key === "Home" ? "prompt.completion.first" : "prompt.completion.last",
          before,
          result.value,
          false,
        );
      }
      if (input.key === "Enter" || input.key === " ") {
        return this.activateDispatch("prompt.completion.accept", before);
      }
      return failure(
        invalidInput(
          "prompt.completion.keyboard",
          input.key,
          "ArrowUp, ArrowDown, Home, End, Enter, Space, or Escape",
        ),
      );
    }
    if (input.gesture === "activate") {
      if (input.index === undefined)
        return this.activateDispatch("prompt.completion.accept", before);
      const result = this.select(input.index);
      if (!result.ok) return result;
      return completionDispatch("prompt.completion.select", before, result.value, true);
    }
    if (input.gesture === "scroll") {
      const delta = input.delta ?? 0;
      if (!isFiniteInteger(delta) || delta === 0) {
        return failure(invalidInput("prompt.completion.scroll", String(delta), "a non-zero delta"));
      }
      const result = this.move(delta > 0 ? 1 : -1);
      if (!result.ok) return result;
      return completionDispatch("prompt.completion.scroll", before, result.value, false);
    }
    if (input.gesture === "context") {
      const result = this.close();
      if (!result.ok) return result;
      return completionDispatch("prompt.completion.close", before, result.value, false);
    }
    return failure(
      invalidInput("prompt.completion.pointer", input.gesture, "activate, scroll, or context"),
    );
  }

  private dispatchCommand(
    commandId: string,
    index: number | undefined,
    amount: number | undefined,
  ): ControllerResult<PromptCompletionSnapshot> {
    switch (commandId) {
      case "prompt.completion.open":
        return this.open();
      case "prompt.completion.close":
      case "prompt.completion.cancel":
        return this.close();
      case "prompt.completion.next":
        return this.move(amount ?? 1);
      case "prompt.completion.previous":
        return this.move(-(amount ?? 1));
      case "prompt.completion.first":
        return this.selectBoundary(true);
      case "prompt.completion.last":
        return this.selectBoundary(false);
      case "prompt.completion.select":
        return index === undefined
          ? failure(invalidInput(commandId, "missing index", "an existing item index"))
          : this.select(index);
      case "prompt.completion.accept":
        return success(this.snapshot);
      default:
        return failure(
          invalidInput("prompt.completion.command", commandId, "a prompt completion command"),
        );
    }
  }

  private selectBoundary(first: boolean): ControllerResult<PromptCompletionSnapshot> {
    const indexes = enabledIndexes(this.snapshot.items);
    if (indexes.length === 0) return success(this.snapshot);
    return this.select(first ? (indexes[0] ?? -1) : (indexes.at(-1) ?? -1));
  }

  private activateDispatch(
    commandId: string,
    before: PromptCompletionSnapshot,
  ): ControllerResult<ControllerDispatch<PromptCompletionSnapshot>> {
    if (!this.snapshot.open || this.snapshot.loading || this.snapshot.activeIndex < 0) {
      return failure(invalidInput(commandId, "no active completion", "an open enabled completion"));
    }
    return completionDispatch(commandId, before, this.snapshot, true);
  }

  private beginRequest(query: string): Promise<ControllerResult<PromptCompletionSnapshot>> {
    this.#abortController?.abort();
    const abortController = new AbortController();
    this.#abortController = abortController;
    const generation = this.#generation + 1n;
    this.#generation = generation;
    const loading = this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        query,
        open: true,
        loading: true,
        error: undefined,
        requestGeneration: generation,
      }),
    );
    if (!loading.ok) return Promise.resolve(loading);

    return Promise.resolve()
      .then(() => this.#provider({ query, signal: abortController.signal, generation }))
      .then(
        (items) => this.resolveRequest(generation, abortController, items),
        (cause: unknown) => this.rejectRequest(generation, abortController, cause),
      );
  }

  private resolveRequest(
    generation: bigint,
    abortController: AbortController,
    items: readonly PromptCompletionItem[],
  ): ControllerResult<PromptCompletionSnapshot> {
    if (generation !== this.#generation || abortController.signal.aborted) {
      return success(this.snapshot);
    }
    const active = this.active("prompt.completion.resolve");
    if (!active.ok) return active;
    try {
      const normalized = normalizeItems(items, this.#maxItems);
      const previousId = this.snapshot.items[this.snapshot.activeIndex]?.id;
      const retained =
        previousId === undefined ? -1 : normalized.findIndex((item) => item.id === previousId);
      const activeIndex = retained >= 0 ? retained : firstEnabled(normalized);
      this.#abortController = undefined;
      return this.commit(
        Object.freeze({
          ...this.snapshot,
          revision: this.nextRevision(),
          loading: false,
          items: normalized,
          activeIndex,
          error: undefined,
        }),
      );
    } catch (cause: unknown) {
      return this.publishProviderError(generation, abortController, cause);
    }
  }

  private rejectRequest(
    generation: bigint,
    abortController: AbortController,
    cause: unknown,
  ): ControllerResult<PromptCompletionSnapshot> {
    if (generation !== this.#generation || abortController.signal.aborted) {
      return success(this.snapshot);
    }
    return this.publishProviderError(generation, abortController, cause);
  }

  private publishProviderError(
    generation: bigint,
    abortController: AbortController,
    _cause: unknown,
  ): ControllerResult<PromptCompletionSnapshot> {
    const active = this.active("prompt.completion.error");
    if (!active.ok) return active;
    if (generation !== this.#generation || abortController.signal.aborted) {
      return success(this.snapshot);
    }
    this.#abortController = undefined;
    return this.commit(
      Object.freeze({
        ...this.snapshot,
        revision: this.nextRevision(),
        loading: false,
        error: "completion unavailable",
      }),
    );
  }

  private invalidateRequest(): void {
    this.#abortController?.abort();
    this.#abortController = undefined;
    this.#generation += 1n;
  }
}

function completionDispatch(
  commandId: string,
  before: PromptCompletionSnapshot,
  snapshot: PromptCompletionSnapshot,
  activated: boolean,
): ControllerResult<ControllerDispatch<PromptCompletionSnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot.revision !== before.revision,
      activated,
      snapshot,
    }),
  );
}

function normalizeItems(items: unknown, maxItems: number): readonly PromptCompletionItem[] {
  if (!Array.isArray(items) || items.length > maxItems) {
    throw new ControllerInputError(`at most ${maxItems} completion candidates are supported`);
  }
  const candidates: readonly unknown[] = items;
  const seen = new Set<string>();
  const normalized: PromptCompletionItem[] = [];
  for (const candidate of candidates) {
    if (!isRecord(candidate)) {
      throw new ControllerInputError("completion candidates must be bounded records");
    }
    const id = candidate.id;
    const label = candidate.label;
    const insertText = candidate.insertText;
    const detail = candidate.detail;
    const disabled = candidate.disabled;
    if (
      typeof id !== "string" ||
      id.length === 0 ||
      id.length > MAX_PROMPT_COMPLETION_ID_LENGTH ||
      !isWellFormedUtf16(id) ||
      seen.has(id)
    ) {
      throw new ControllerInputError("completion candidate IDs must be bounded and unique");
    }
    if (
      typeof label !== "string" ||
      label.length === 0 ||
      label.length > MAX_PROMPT_COMPLETION_LABEL_LENGTH ||
      !isWellFormedUtf16(label)
    ) {
      throw new ControllerInputError("completion candidate labels must be bounded text");
    }
    if (
      insertText !== undefined &&
      (typeof insertText !== "string" ||
        insertText.length > MAX_PROMPT_COMPLETION_INSERT_LENGTH ||
        !isWellFormedUtf16(insertText))
    ) {
      throw new ControllerInputError("completion insert text must be bounded text");
    }
    if (
      detail !== undefined &&
      (typeof detail !== "string" ||
        detail.length > MAX_PROMPT_COMPLETION_DETAIL_LENGTH ||
        !isWellFormedUtf16(detail))
    ) {
      throw new ControllerInputError("completion details must be bounded text");
    }
    if (disabled !== undefined && typeof disabled !== "boolean") {
      throw new ControllerInputError("completion disabled state must be boolean");
    }
    seen.add(id);
    normalized.push(
      Object.freeze({
        id,
        label,
        ...(insertText === undefined ? {} : { insertText }),
        ...(detail === undefined ? {} : { detail }),
        ...(disabled === undefined ? {} : { disabled }),
      }),
    );
  }
  return Object.freeze(normalized);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function enabledIndexes(items: readonly PromptCompletionItem[]): readonly number[] {
  return Object.freeze(
    items.reduce<number[]>((indexes, item, index) => {
      if (item.disabled !== true) indexes.push(index);
      return indexes;
    }, []),
  );
}

function firstEnabled(items: readonly PromptCompletionItem[]): number {
  return items.findIndex((item) => item.disabled !== true);
}

function moveIndex(current: number, amount: number, length: number, loop: boolean): number {
  const next = current + amount;
  if (loop) return ((next % length) + length) % length;
  return Math.max(0, Math.min(length - 1, next));
}

function validateLimit(value: number, name: string, maximum: number): number {
  if (!isFiniteInteger(value) || value < 1 || value > maximum) {
    throw new ControllerInputError(`${name} must be between 1 and ${maximum}`);
  }
  return value;
}

function normalizeQuery(value: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ");
  if (normalized.length <= MAX_PROMPT_COMPLETION_QUERY_LENGTH) return normalized;
  return Array.from(normalized).slice(0, MAX_PROMPT_COMPLETION_QUERY_LENGTH).join("");
}
