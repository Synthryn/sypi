import {
  Input as NativeInput,
  Overlay as NativeOverlay,
  View as NativeView,
  type UIChild,
  type UIElement,
  type UIKey,
  type UIPropValue,
  type UILength,
} from "@sytui/jsx";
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
    ...(anchorId === undefined || rest.semantics?.relationships !== undefined
      ? {}
      : { relationships: [anchorId] }),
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
      semantics: withRole({ relationships: [anchorId] }, "region", `${label} surface`),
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
  const sourceSemantics = recordProp(children.props.semantics);
  const sourceRelationships = arrayProp(sourceSemantics?.relationships);
  const relationships = sourceRelationships.some(
    (relationship) => primitiveKey(relationship) === String(anchorId),
  )
    ? sourceRelationships
    : Object.freeze([anchorId, ...sourceRelationships]);
  return Object.freeze({
    ...children,
    props: Object.freeze({
      ...children.props,
      semantics: Object.freeze({
        ...sourceSemantics,
        relationships,
      }),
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

function recordProp(
  value: UIPropValue | undefined,
): Readonly<Record<string, UIPropValue>> | undefined {
  return isRecordProp(value) ? value : undefined;
}

function isRecordProp(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return (
    value !== undefined && typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

function arrayProp(value: UIPropValue | undefined): readonly UIPropValue[] {
  return Array.isArray(value) ? (value as readonly UIPropValue[]) : [];
}

function primitiveKey(value: UIPropValue): string | undefined {
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? String(value)
    : undefined;
}

/** A multiline, focusable editor with conventional save/cancel bindings. */
export const Editor = (props: EditorProps): UIElement => {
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
  const controllerViewport = snapshot?.viewport;
  const editorHeight = height ?? controllerViewport?.height;
  const narrow = responsiveMode(boundedColumns(columns ?? controllerViewport?.width)) === "narrow";
  const editorWidth = resolveEditorWidth(rest.style?.layout?.width, controllerViewport, narrow);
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
        withValue(withDisabled(rest.semantics, disabled), controllerValue ?? value),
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

function resolveEditorWidth(
  explicitWidth: UILength | undefined,
  controllerViewport: EditorViewport | undefined,
  narrow: boolean,
): UILength | undefined {
  if (explicitWidth !== undefined) return explicitWidth;
  if (controllerViewport !== undefined) return cells(controllerViewport.width);
  return narrow ? { kind: "percent", basisPoints: 10_000 } : undefined;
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
          })
        : binding,
    ),
  );
}
