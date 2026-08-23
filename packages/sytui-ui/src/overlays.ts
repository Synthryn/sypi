import {
  Input as NativeInput,
  Overlay as NativeOverlay,
  View as NativeView,
  type UIElement,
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
import type { EditorProps, PopoverProps } from "./component-types.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";

/** An opt-in popover overlay with a stable dialog/menu semantic surface. */
export const Popover = (props: PopoverProps): UIElement => {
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
      children,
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
  const controllerValue = controller?.snapshot.value;
  const controllerCursor = controller?.snapshot.cursor;
  const controllerSelectionStart = controller?.snapshot.selectionStart;
  const controllerSelectionEnd = controller?.snapshot.selectionEnd;
  const editorHeight = height ?? controller?.snapshot.viewport.height;
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  const controllerSelection =
    controller === undefined
      ? undefined
      : Object.freeze({
          start: controller.snapshot.selectionStart,
          end: controller.snapshot.selectionEnd,
        });
  return NativeInput(
    cleanProps({
      ...rest,
      children,
      cursor: controllerCursor ?? rest.cursor,
      selectionStart: controllerSelectionStart ?? rest.selectionStart,
      selectionEnd: controllerSelectionEnd ?? rest.selectionEnd,
      selection: controllerSelection ?? rest.selection,
      viewport: controller?.snapshot.viewport,
      value: controllerValue ?? value,
      placeholder,
      multiline: true,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: "column",
          overflow: "clip",
          ...(narrow ? { width: { kind: "percent", basisPoints: 10_000 } } : {}),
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
