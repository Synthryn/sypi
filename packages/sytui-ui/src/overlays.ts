import {
  Input as NativeInput,
  Overlay as NativeOverlay,
  View as NativeView,
  type UIChild,
  type UIElement,
  type UIKey,
  type UILength,
} from "@sytui/jsx";
import { inputLineRanges, segmentUnicode } from "@sytui/core";
import {
  cells,
  closedOverlayStyle,
  disableBindings,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { cleanProps, dismissBindings, editorBindings } from "./component-utils.ts";
import type { CatalogueComponent, EditorProps, PopoverProps } from "./component-types.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";

const EDITOR_POINTER_DESCRIPTION =
  "click to position caret; drag to select text; shift-click extends selection; double-click selects a word";

/** An opt-in popover overlay with a stable dialog/menu semantic surface. */
export const Popover: CatalogueComponent<PopoverProps> = (props: PopoverProps): UIElement => {
  const {
    children,
    label = "popover",
    description,
    open = false,
    dismissible = false,
    role = "dialog",
    layer = "popover",
    anchorId,
    closeCommandId = "popover.close",
    controller,
    bindings,
    ...rest
  } = props;
  if (!(controller?.snapshot.open ?? open)) {
    return NativeView(
      cleanProps({
        ...rest,
        children: undefined,
        semantics: undefined,
        bindings: undefined,
        style: closedOverlayStyle(),
      }),
    );
  }
  const sourceSemantics = {
    ...rest.semantics,
    ...(description === undefined ? {} : { description }),
  };
  return NativeOverlay(
    cleanProps({
      ...rest,
      children: anchoredPopoverChildren(children, anchorId, label),
      layer,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: rest.style?.layout?.direction ?? "column",
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        {
          disabled: false,
          focusable: true,
        },
      ),
      semantics: withRole(sourceSemantics, role, label),
      bindings:
        bindings ?? (dismissible ? dismissBindings(closeCommandId, `close ${label}`) : undefined),
    }),
  );
};

function anchoredPopoverChildren(
  children: UIChild | undefined,
  anchorId: PopoverProps["anchorId"],
  label: string,
): UIChild | undefined {
  if (anchorId === undefined) return children;
  if (children !== undefined && containsOverlay(children)) {
    return addAnchorToOverlayChildren(children, anchorId);
  }
  return NativeOverlay(
    cleanProps({
      layer: "popover",
      children,
      style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
        disabled: false,
        focusable: true,
      }),
      semantics: withRole({}, "region", `${label} surface`),
      anchorId,
    }),
  );
}

function addAnchorToOverlayChildren(children: UIChild, anchorId: UIKey): UIChild {
  if (Array.isArray(children)) {
    return Object.freeze(
      (children as readonly UIChild[]).map((child) => addAnchorToOverlayChildren(child, anchorId)),
    );
  }
  if (
    children === null ||
    typeof children !== "object" ||
    Array.isArray(children) ||
    !isUIElement(children) ||
    children.kind !== "overlay"
  ) {
    return children;
  }
  // A nested surface may own a different explicit anchor.  The enclosing
  // popover supplies a default only when that surface did not opt into one;
  // replacing it would silently change placement while leaving semantics
  // apparently unchanged.
  if (children.props.anchorId !== undefined && children.props.anchorId !== null) {
    return children;
  }
  return Object.freeze({
    ...children,
    props: Object.freeze({
      ...children.props,
      anchorId,
    }),
  });
}

function containsOverlay(children: UIChild | undefined): boolean {
  if (children === undefined || children === null || typeof children !== "object") return false;
  if (Array.isArray(children)) {
    return (children as readonly UIChild[]).some((child) => containsOverlay(child));
  }
  return isUIElement(children) && children.kind === "overlay";
}

function isUIElement(value: UIChild): value is UIElement {
  return value !== null && typeof value === "object" && !Array.isArray(value) && "kind" in value;
}

/** A multiline, focusable editor with conventional save/cancel bindings. */
export const Editor: CatalogueComponent<EditorProps> = (props: EditorProps): UIElement => {
  const {
    children,
    label = "editor",
    value,
    placeholder,
    disabled = false,
    height,
    columns,
    saveCommandId = "editor.save",
    cancelCommandId = "editor.cancel",
    controller,
    bindings,
    ...rest
  } = props;
  const snapshot = controller?.snapshot;
  const controllerValue = snapshot?.value;
  const controllerCursor = snapshot?.cursor;
  const controllerSelectionStart = snapshot?.selectionStart;
  const controllerSelectionEnd = snapshot?.selectionEnd;
  const snapshotViewport = snapshot?.viewport;
  const editorHeight = height ?? snapshotViewport?.height;
  const narrow = responsiveMode(boundedColumns(columns ?? snapshotViewport?.width)) === "narrow";
  const editorWidth = resolveEditorWidth(rest.style?.layout?.width, snapshotViewport, narrow);
  const controllerViewport = projectEditorViewport(snapshotViewport, height, snapshot, editorWidth);
  const controllerSelection =
    snapshot === undefined
      ? undefined
      : Object.freeze({
          start: snapshot.selectionStart,
          end: snapshot.selectionEnd,
        });
  return NativeInput(
    cleanProps({
      ...rest,
      children,
      cursor: controllerCursor ?? rest.cursor,
      selectionStart: controllerSelectionStart ?? rest.selectionStart,
      selectionEnd: controllerSelectionEnd ?? rest.selectionEnd,
      selection: controllerSelection ?? rest.selection,
      viewport: controllerViewport,
      value: controllerValue ?? value,
      placeholder,
      multiline: true,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          overflow: "clip",
          ...(editorWidth === undefined ? {} : { width: editorWidth }),
          ...(editorHeight === undefined ? {} : { height: cells(editorHeight) }),
        }),
        { disabled, focusable: true },
      ),
      semantics: withRole(
        withValue(
          withDisabled(
            {
              ...rest.semantics,
              description: rest.semantics?.description ?? EDITOR_POINTER_DESCRIPTION,
            },
            disabled,
          ),
          controllerValue ?? value,
        ),
        "textbox",
        label,
      ),
      bindings:
        bindings === undefined
          ? multilineEditorBindings(saveCommandId, cancelCommandId, disabled)
          : disabled
            ? disableBindings(bindings)
            : bindings,
    }),
  );
};

export type { EditorProps, PopoverProps };

type EditorViewport = NonNullable<EditorProps["controller"]>["snapshot"]["viewport"];
type EditorSnapshot = NonNullable<EditorProps["controller"]>["snapshot"];

function resolveEditorWidth(
  explicitWidth: UILength | undefined,
  controllerViewport: EditorViewport | undefined,
  narrow: boolean,
): UILength | undefined {
  if (explicitWidth !== undefined) return explicitWidth;
  if (controllerViewport !== undefined) return cells(controllerViewport.width);
  return narrow ? { kind: "percent", basisPoints: 10_000 } : undefined;
}

function projectEditorViewport(
  viewport: EditorViewport | undefined,
  height: number | undefined,
  snapshot: EditorSnapshot | undefined,
  editorWidth: UILength | undefined,
): EditorViewport | undefined {
  if (viewport === undefined) return undefined;
  const caretLine = snapshot?.caret.line;
  const caretColumn = snapshot?.caret.column;
  const value = snapshot?.value;
  const nextHeight =
    height !== undefined && Number.isSafeInteger(height) && height >= 1 ? height : viewport.height;
  const fixedWidth = fixedEditorWidth(editorWidth);
  const nextWidth = fixedWidth ?? viewport.width;
  const heightChanged = nextHeight !== viewport.height;
  const widthChanged = nextWidth !== viewport.width;
  if (!heightChanged && !widthChanged) return viewport;

  const maxTopLine =
    value === undefined
      ? Number.MAX_SAFE_INTEGER
      : Math.max(0, inputLineRanges(value).length - nextHeight);
  let topLine = Math.min(Math.max(0, viewport.topLine), maxTopLine);
  if (caretLine !== undefined) {
    topLine =
      caretLine < topLine
        ? caretLine
        : caretLine >= topLine + nextHeight
          ? caretLine - nextHeight + 1
          : topLine;
    topLine = Math.min(Math.max(0, topLine), maxTopLine);
  }

  const leftColumn =
    widthChanged && caretColumn !== undefined && caretLine !== undefined && value !== undefined
      ? revealEditorColumn(
          viewport.leftColumn,
          fixedWidth ?? viewport.width,
          value,
          caretLine,
          caretColumn,
        )
      : viewport.leftColumn;
  return Object.freeze({ ...viewport, height: nextHeight, leftColumn, topLine, width: nextWidth });
}

function fixedEditorWidth(value: UILength | undefined): number | undefined {
  if (value?.kind !== "cells" || !Number.isSafeInteger(value.value) || value.value < 1) {
    return undefined;
  }
  return value.value;
}

function revealEditorColumn(
  current: number,
  width: number,
  value: string,
  lineIndex: number,
  caret: number,
): number {
  const lines = inputLineRanges(value);
  const line = lines[lineIndex];
  if (line === undefined || width < 1) {
    return revealGraphemeColumn(current, width, caret);
  }
  const segmented = segmentUnicode({ text: value.slice(line.start, line.end) });
  if (!segmented.ok) return revealGraphemeColumn(current, width, caret);
  const clusters = segmented.value.clusters;
  const offsets = [0];
  for (const cluster of clusters) {
    offsets.push((offsets.at(-1) ?? 0) + cluster.width);
  }
  const currentIndex = Math.min(Math.max(0, current), clusters.length);
  const caretIndex = Math.min(Math.max(0, caret), clusters.length);
  const currentCell = offsets[currentIndex] ?? 0;
  const caretCell = offsets[caretIndex] ?? currentCell;
  if (caretCell < currentCell) return caretIndex;
  if (caretCell < currentCell + width) return currentIndex;
  const targetCell = caretCell - width + 1;
  return Math.min(clusters.length, Math.max(0, lowerBound(offsets, targetCell)));
}

function revealGraphemeColumn(current: number, width: number, caret: number): number {
  return caret < current ? caret : caret >= current + width ? caret - width + 1 : current;
}

function lowerBound(values: readonly number[], target: number): number {
  let lower = 0;
  let upper = values.length;
  while (lower < upper) {
    const middle = lower + Math.floor((upper - lower) / 2);
    const value = values[middle];
    if (value === undefined || value >= target) upper = middle;
    else lower = middle + 1;
  }
  return lower;
}

function multilineEditorBindings(
  saveCommandId: string,
  cancelCommandId: string,
  disabled: boolean,
): ReturnType<typeof editorBindings> {
  return Object.freeze(
    editorBindings(saveCommandId, cancelCommandId, disabled).map((binding) =>
      binding.commandId === "editor.focus"
        ? Object.freeze({
            ...binding,
            keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Control+Enter"]) }]),
            pointerRoutes: Object.freeze([
              ...(binding.pointerRoutes ?? []),
              Object.freeze({ gesture: "drag" as const, button: "primary" as const }),
            ]),
          })
        : binding,
    ),
  );
}
