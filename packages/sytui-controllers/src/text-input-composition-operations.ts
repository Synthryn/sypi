import { cursorBoundary } from "./text-input-graphemes.ts";
import {
  snapshotComposition,
  validateCompositionCursor,
  validateCompositionSelection,
  type TextInputComposition,
} from "./text-input-composition.ts";
import {
  textHistoryState,
  type ActiveTextInputComposition,
  type TextHistory,
  type TextInputHistory,
} from "./text-input-history.ts";
import type { TextInputMetricsCache } from "./text-input-metrics.ts";
import type { TextInputViewport } from "./text-input-viewport.ts";
import { invalidInput, type ControllerError, type ControllerResult } from "./shared.ts";
import type { TextInputSnapshot } from "./text-input.ts";

export type TextInputCompositionKind =
  | "composition-start"
  | "composition-update"
  | "composition-end"
  | "composition-cancel";

export interface TextInputCompositionContext {
  readonly getSnapshot: () => TextInputSnapshot;
  readonly getComposition: () => ActiveTextInputComposition | null;
  readonly getAnchor: () => number;
  readonly getViewport: () => TextInputViewport;
  readonly setComposition: (composition: ActiveTextInputComposition | null) => void;
  readonly setAnchor: (anchor: number) => void;
  readonly setViewport: (viewport: TextInputViewport) => void;
  readonly setPreferredColumn: (column: number | undefined) => void;
  readonly metrics: TextInputMetricsCache;
  readonly history: TextInputHistory;
  readonly historySnapshot: () => TextHistory;
  readonly nextRevision: () => bigint;
  readonly commitState: (next: TextInputSnapshot) => ControllerResult<TextInputSnapshot>;
  readonly textState: (
    value: string,
    cursor: number,
    anchor: number,
    focused: boolean,
    boundaries?: readonly number[],
    composition?: TextInputComposition | null,
    revealCaret?: boolean,
  ) => TextInputSnapshot;
}

export function applyTextInputComposition(
  context: TextInputCompositionContext,
  kind: TextInputCompositionKind,
  text: string | undefined,
  compositionCursor: number | undefined,
  compositionSelectionStart: number | undefined,
  compositionSelectionEnd: number | undefined,
  operation: string,
  focusOverride?: boolean,
): ControllerResult<TextInputSnapshot> {
  if (kind === "composition-start") {
    return startComposition(
      context,
      text,
      compositionCursor,
      compositionSelectionStart,
      compositionSelectionEnd,
      operation,
    );
  }
  if (kind === "composition-update") {
    if (text === undefined) {
      return invalidComposition(operation, "missing text", "bounded text");
    }
    return updateComposition(
      context,
      text,
      compositionCursor,
      compositionSelectionStart,
      compositionSelectionEnd,
      operation,
    );
  }
  const active = context.getComposition();
  if (active === null) {
    if (kind === "composition-cancel") return cancelWithoutComposition(context, focusOverride);
    if (text !== undefined) {
      const cursor = compositionCursor ?? text.length;
      const validCursor = validateCompositionCursor(text, cursor, "input.composition-end");
      if (!validCursor.ok) return validCursor;
      const selection = validateSelection(
        text,
        compositionSelectionStart ?? cursor,
        compositionSelectionEnd ?? cursor,
        operation,
      );
      if (!selection.ok) return selection;
      return commitStandaloneComposition(context, text, validCursor.value, operation);
    }
    return invalidComposition(operation, "no active composition", "an active composition");
  }
  if (kind === "composition-end" && text !== undefined) {
    const updated = updateComposition(
      context,
      text,
      compositionCursor,
      compositionSelectionStart,
      compositionSelectionEnd,
      "input.composition-end",
    );
    if (!updated.ok) return updated;
  }
  if (kind === "composition-cancel") {
    return cancelComposition(context, active, focusOverride);
  }
  if (context.getSnapshot().value !== context.getComposition()?.baseValue) {
    context.history.pushUndo(
      textHistoryState(
        active.baseValue,
        active.baseCursor,
        active.baseAnchor,
        active.baseFocused,
        active.baseViewport,
      ),
    );
  }
  context.setComposition(null);
  const snapshot = context.getSnapshot();
  return context.commitState(
    context.textState(
      snapshot.value,
      snapshot.cursor,
      context.getAnchor(),
      snapshot.focused,
      context.metrics.get(snapshot.value).boundaries,
      null,
    ),
  );
}

function startComposition(
  context: TextInputCompositionContext,
  text: string | undefined,
  compositionCursor: number | undefined,
  compositionSelectionStart: number | undefined,
  compositionSelectionEnd: number | undefined,
  operation: string,
): ControllerResult<TextInputSnapshot> {
  if (context.getComposition() !== null) {
    return invalidComposition(operation, "active composition", "no active composition");
  }
  const snapshot = context.getSnapshot();
  const initialText = text ?? "";
  const initialCursor = compositionCursor ?? initialText.length;
  const validCursor = validateCompositionCursor(initialText, initialCursor, operation);
  if (!validCursor.ok) return validCursor;
  const selection = validateSelection(
    initialText,
    compositionSelectionStart ?? initialCursor,
    compositionSelectionEnd ?? initialCursor,
    operation,
  );
  if (!selection.ok) return selection;
  context.setComposition({
    baseValue: snapshot.value,
    baseCursor: snapshot.cursor,
    baseAnchor: context.getAnchor(),
    baseFocused: snapshot.focused,
    baseViewport: context.getViewport(),
    start: snapshot.selectionStart,
    end: snapshot.selectionEnd,
    text: "",
    cursor: snapshot.cursor,
    selectionStart: 0,
    selectionEnd: 0,
  });
  if (initialText.length === 0) {
    return context.commitState(
      context.textState(snapshot.value, snapshot.cursor, context.getAnchor(), true, undefined),
    );
  }
  const updated = updateComposition(
    context,
    initialText,
    initialCursor,
    selection.value.start,
    selection.value.end,
    operation,
  );
  if (!updated.ok) context.setComposition(null);
  return updated;
}

function updateComposition(
  context: TextInputCompositionContext,
  text: string,
  cursor: number | undefined,
  selectionStart: number | undefined,
  selectionEnd: number | undefined,
  operation: string,
): ControllerResult<TextInputSnapshot> {
  const resolvedCursor = cursor ?? text.length;
  const validCursor = validateCompositionCursor(text, resolvedCursor, operation);
  if (!validCursor.ok) return validCursor;
  const validSelection = validateSelection(
    text,
    selectionStart ?? validCursor.value,
    selectionEnd ?? validCursor.value,
    operation,
  );
  if (!validSelection.ok) return validSelection;
  const active = context.getComposition();
  if (active === null) {
    const started = startComposition(
      context,
      undefined,
      undefined,
      undefined,
      undefined,
      operation,
    );
    if (!started.ok) return started;
    return updateComposition(
      context,
      text,
      validCursor.value,
      validSelection.value.start,
      validSelection.value.end,
      operation,
    );
  }
  const snapshot = context.getSnapshot();
  const retainedLength = active.start + snapshot.value.length - active.end;
  if (text.length > snapshot.maxLength - retainedLength) {
    return invalidComposition(
      operation,
      String(retainedLength + text.length),
      "text within maxLength",
    );
  }
  const nextValue = `${snapshot.value.slice(0, active.start)}${text}${snapshot.value.slice(active.end)}`;
  const nextEnd = active.start + text.length;
  const metrics = context.metrics.edit(snapshot.value, nextValue, active.start, active.end, text);
  const nextCursor = cursorBoundary(metrics.boundaries, active.start + validCursor.value);
  context.setComposition({
    ...active,
    end: nextEnd,
    text,
    cursor: nextCursor,
    selectionStart: validSelection.value.start,
    selectionEnd: validSelection.value.end,
  });
  context.setAnchor(nextCursor);
  context.setPreferredColumn(undefined);
  return context.commitState(
    context.textState(
      nextValue,
      nextCursor,
      nextCursor,
      true,
      metrics.boundaries,
      snapshotComposition(context.getComposition()),
    ),
  );
}

function commitStandaloneComposition(
  context: TextInputCompositionContext,
  text: string,
  cursor: number,
  operation: string,
): ControllerResult<TextInputSnapshot> {
  const snapshot = context.getSnapshot();
  const retainedLength = snapshot.selectionStart + snapshot.value.length - snapshot.selectionEnd;
  if (text.length > snapshot.maxLength - retainedLength) {
    return invalidComposition(
      operation,
      String(retainedLength + text.length),
      "text within maxLength",
    );
  }
  if (text.length === 0) {
    context.setPreferredColumn(undefined);
    return context.commitState(
      context.textState(
        snapshot.value,
        snapshot.cursor,
        context.getAnchor(),
        true,
        context.metrics.get(snapshot.value).boundaries,
        null,
      ),
    );
  }
  const nextValue = `${snapshot.value.slice(0, snapshot.selectionStart)}${text}${snapshot.value.slice(snapshot.selectionEnd)}`;
  if (nextValue !== snapshot.value) context.history.pushUndo(context.historySnapshot());
  const metrics = context.metrics.edit(
    snapshot.value,
    nextValue,
    snapshot.selectionStart,
    snapshot.selectionEnd,
    text,
  );
  const nextCursor = cursorBoundary(metrics.boundaries, snapshot.selectionStart + cursor);
  context.setAnchor(nextCursor);
  context.setPreferredColumn(undefined);
  return context.commitState(
    context.textState(nextValue, nextCursor, nextCursor, true, metrics.boundaries, null),
  );
}

function cancelComposition(
  context: TextInputCompositionContext,
  composition: ActiveTextInputComposition,
  focusOverride: boolean | undefined,
): ControllerResult<TextInputSnapshot> {
  context.setComposition(null);
  context.setAnchor(composition.baseAnchor);
  context.setPreferredColumn(undefined);
  context.setViewport(composition.baseViewport);
  const boundaries = context.metrics.get(composition.baseValue).boundaries;
  return context.commitState(
    context.textState(
      composition.baseValue,
      composition.baseCursor,
      composition.baseAnchor,
      focusOverride ?? composition.baseFocused,
      boundaries,
      null,
      false,
    ),
  );
}

function cancelWithoutComposition(
  context: TextInputCompositionContext,
  focusOverride: boolean | undefined,
): ControllerResult<TextInputSnapshot> {
  const snapshot = context.getSnapshot();
  if (focusOverride === undefined || focusOverride === snapshot.focused) return success(snapshot);
  return context.commitState(
    Object.freeze({ ...snapshot, revision: context.nextRevision(), focused: focusOverride }),
  );
}

function validateSelection(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  operation: string,
): ControllerResult<Readonly<{ readonly start: number; readonly end: number }>> {
  return validateCompositionSelection(text, selectionStart, selectionEnd, operation);
}

function invalidComposition(
  operation: string,
  received: string,
  expected: string,
): ControllerResult<TextInputSnapshot> {
  return failure(invalidInput(operation, received, expected));
}

function success<Value>(value: Value): ControllerResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: ControllerError): ControllerResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
