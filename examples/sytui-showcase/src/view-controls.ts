import { type ShowcaseControllers, type ShowcaseState } from "./index.ts";
import { cx, type SytuiInputAttachment, type UIElement } from "sytui";
import {
  Alert,
  Button,
  Box,
  Checkbox,
  Combobox,
  CommandPalette,
  Composer,
  ConfirmDialog,
  ContextMenu,
  Column,
  Dialog,
  Drawer,
  Editor,
  EmptyState,
  FailureState,
  Focusable,
  Form,
  FormField,
  Input,
  LoadingState,
  Menu,
  Panel,
  Popover,
  Radio,
  Row,
  ResponsiveShell,
  SegmentedControl,
  Select,
  StatusState,
  Switch,
  Text,
  Toast,
} from "sytui/ui";
export function renderControlPanels(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  displayNameRef: SytuiInputAttachment,
  columns: number,
): UIElement {
  return Row({
    label: "control surfaces",
    gap: 1,
    className: "row gap-1",
    children: [
      renderFormControls(state, controllers, displayNameRef, columns),
      renderEditorControls(state, controllers, columns),
    ],
  });
}

export function renderThemePanel(): UIElement {
  return Panel({
    label: "theme modes",
    className: cx("row", "gap-1", "p-1", "bg-surface", "border-border"),
    children: [
      Text({ text: "themes", className: "fg-heading bold" }),
      Text({ text: "dark · light · no-color", className: "fg-accent" }),
      Text({ text: "NO_COLOR keeps focus and selection cues", className: "fg-muted" }),
    ],
  });
}

export function renderResponsiveRecipe(columns: number): UIElement {
  return Panel({
    label: "responsive recipe",
    className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
    children: ResponsiveShell({
      id: "responsive-recipe",
      label: "responsive recipe shell",
      columns,
      narrowMode: "stack",
      sidebarLabel: "responsive rail",
      sidebarWidth: 14,
      sidebar: Text({
        text: "rail",
        responsive: { narrowText: "r", wideText: "responsive rail" },
        className: "fg-accent",
      }),
      children: Text({
        text: "content",
        responsive: { narrowText: "c", wideText: "responsive content" },
        className: "fg-muted",
      }),
    }),
  });
}

function renderFormControls(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  displayNameRef: SytuiInputAttachment,
  columns: number,
): UIElement {
  return Panel({
    label: "forms and controls",
    className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
    children: [
      Form({
        label: "preferences",
        description: "controlled fields with an actionable submit",
        submitCommandId: "showcase.form.submit",
        children: FormField({
          label: "display name",
          description: "visible in the status bar",
          children: displayNameRef.attach(
            Input({
              controller: controllers.displayName,
              label: "display name",
              placeholder: "name",
            }),
          ),
        }),
      }),
      Box({
        label: "neutral box",
        className: "row gap-1",
        children: Text({ text: "Box composition", className: "fg-muted" }),
      }),
      Focusable({ label: "focusable surface", children: Text({ text: "focus me" }) }),
      Checkbox({
        label: "include diagnostics",
        checked: state.checked,
        columns,
        commandId: "showcase.checkbox.toggle",
      }),
      Radio({
        label: "compact density",
        selected: state.radioOn,
        commandId: "showcase.radio.select",
      }),
      Switch({
        label: "live updates",
        checked: state.switchOn,
        commandId: "showcase.switch.toggle",
      }),
      SegmentedControl({
        label: "density",
        activeId: "comfortable",
        items: [
          { id: "compact", label: "compact" },
          { id: "comfortable", label: "comfortable" },
        ],
      }),
      Select({
        id: "showcase.select",
        label: "theme select",
        items: [
          { id: "dark", label: "dark", commandId: "showcase.select.select" },
          { id: "light", label: "light", commandId: "showcase.select.select" },
          { id: "system", label: "system", commandId: "showcase.select.select" },
        ],
        open: state.selectOpen,
        controller: controllers.select,
        selectedId: "dark",
        openCommandId: "showcase.select.open",
        closeCommandId: "showcase.select.close",
        selectCommandId: "showcase.select.select",
      }),
      Combobox({
        id: "showcase.combo",
        label: "search option",
        items: [
          { id: "alpha", label: "alpha", commandId: "showcase.combo.select" },
          { id: "beta", label: "beta", commandId: "showcase.combo.select" },
          { id: "gamma", label: "gamma", commandId: "showcase.combo.select" },
        ],
        open: state.comboOpen,
        controller: controllers.combobox,
        openCommandId: "showcase.combo.open",
        closeCommandId: "showcase.combo.close",
        selectCommandId: "showcase.combo.select",
      }),
    ],
  });
}

function renderEditorControls(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
  columns: number,
): UIElement {
  return Panel({
    label: "editor and composer",
    className: cx("col", "gap-1", "p-1", "bg-surface", "border-border"),
    children: [
      Editor({
        id: "showcase.editor",
        label: "standalone editor",
        controller: controllers.editor,
        columns,
        height: 4,
        saveCommandId: "showcase.editor.save",
        cancelCommandId: "showcase.editor.cancel",
        className: cx("col", "gap-1", "focus-within:border-focus"),
      }),
      Row({
        label: "editor affordances",
        gap: 1,
        children: [
          Button({
            label: "select editor text",
            commandId: "showcase.editor.select",
            children: Text({ text: "select" }),
          }),
          Button({
            label: "copy editor selection",
            commandId: "showcase.editor.copy",
            children: Text({ text: "copy" }),
          }),
          Button({
            label: "cut editor selection",
            commandId: "showcase.editor.cut",
            children: Text({ text: "cut" }),
          }),
          Button({
            label: "paste into editor",
            commandId: "showcase.editor.paste",
            children: Text({ text: "paste" }),
          }),
        ],
      }),
      Row({
        label: "editor ime affordances",
        gap: 1,
        children: [
          Button({
            label: "start ime composition",
            commandId: "showcase.editor.ime.start",
            children: Text({ text: "ime start" }),
          }),
          Button({
            label: "update ime composition",
            commandId: "showcase.editor.ime.update",
            children: Text({ text: "ime update" }),
          }),
          Button({
            label: "commit ime composition",
            commandId: "showcase.editor.ime.end",
            children: Text({ text: "ime end" }),
          }),
          Button({
            label: "cancel ime composition",
            commandId: "showcase.editor.cancel",
            children: Text({ text: "ime cancel" }),
          }),
        ],
      }),
      Text({
        text: `selection ${controllers.editor.snapshot.selectedText.length} chars · clipboard ${
          state.clipboard.length
        } chars · ${state.editorStatus} · paste/IME commands`,
        className: "fg-muted",
      }),
      Composer({
        id: "showcase.composer",
        label: "assistant composer",
        controller: controllers.composer,
        columns,
        height: 3,
        status: state.status === "sent" ? "success" : "idle",
        statusMessage: state.status === "sent" ? "message sent" : "ready",
        submitCommandId: "composer.submit",
        cancelCommandId: "composer.cancel",
        tools: [
          { id: "search", label: "search", status: "success", detail: "ready" },
          { id: "write", label: "write", status: "queued" },
        ],
      }),
      Button({
        label: "advance progress",
        commandId: "showcase.progress",
        children: Text({ text: "advance" }),
      }),
    ],
  });
}

export function renderOverlaySamples(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
): UIElement {
  return Column({
    label: "overlay and feedback surfaces",
    className: "col gap-1",
    children: [
      Alert({
        label: "build alert",
        title: "build complete",
        message: "all showcase components rendered",
        tone: "success",
        dismissible: false,
      }),
      renderOverlayMenuRow(state, controllers),
      CommandPalette({
        id: "showcase.palette",
        label: "showcase command palette",
        description: "local catalogue actions",
        open: state.paletteOpen,
        controller: controllers.palette,
        queryController: controllers.paletteQuery,
        closeCommandId: "showcase.palette.close",
        items: [
          { id: "palette.toast", label: "show toast", commandId: "palette.execute" },
          { id: "palette.dialog", label: "open dialog", commandId: "palette.execute" },
          { id: "palette.progress", label: "advance progress", commandId: "palette.execute" },
        ],
      }),
      ...renderOverlayFeedback(state, controllers),
    ],
  });
}

function renderOverlayMenuRow(state: ShowcaseState, controllers: ShowcaseControllers): UIElement {
  return Row({
    label: "menus",
    gap: 1,
    children: [
      Menu({
        label: "quick menu",
        items: [
          { id: "open", label: "open", commandId: "showcase.menu.select" },
          { id: "rename", label: "rename", commandId: "showcase.menu.select" },
        ],
        controller: controllers.menu,
      }),
      ContextMenu({
        id: "showcase.context",
        label: "context actions",
        open: state.contextOpen,
        controller: controllers.contextMenu,
        openCommandId: "showcase.context.open",
        closeCommandId: "showcase.context.close",
        selectCommandId: "showcase.context.select",
        items: [
          { id: "copy", label: "copy", commandId: "showcase.context.select" },
          { id: "inspect", label: "inspect", commandId: "showcase.context.select" },
        ],
        children: Button({
          label: "open context menu",
          commandId: "showcase.context.open",
          children: Text({ text: "context" }),
        }),
      }),
      Button({
        label: "open popover",
        commandId: "showcase.popover.open",
        children: Text({ text: "popover" }),
      }),
    ],
  });
}

function renderOverlayFeedback(
  state: ShowcaseState,
  controllers: ShowcaseControllers,
): UIElement[] {
  return [
    EmptyState({ label: "empty preview", message: "no queued work" }),
    LoadingState({ label: "loading preview", message: "loading optional data" }),
    FailureState({ label: "failure preview", message: "retry is available" }),
    StatusState({
      label: "generic status preview",
      kind: "loading",
      message: "status state contract",
      description: "the generic lifecycle surface is available for custom states",
    }),
    Dialog({
      id: "showcase.sample-dialog",
      label: "standalone dialog sample",
      open: state.sampleDialogOpen,
      children: [
        Text({ text: "this dialog is independently reachable" }),
        Button({
          label: "close dialog sample",
          commandId: "showcase.sample-dialog.close",
          children: Text({ text: "close" }),
        }),
      ],
    }),
    Drawer({
      id: "showcase.sample-drawer",
      label: "standalone drawer sample",
      open: state.sampleDrawerOpen,
      closeCommandId: "showcase.sample-drawer.close",
      children: [
        Text({ text: "this drawer is independently reachable" }),
        Button({
          label: "close drawer sample",
          commandId: "showcase.sample-drawer.close",
          children: Text({ text: "close" }),
        }),
      ],
    }),
    Popover({
      id: "showcase.popover",
      label: "help popover",
      description: "short contextual help",
      open: state.popoverOpen,
      dismissible: true,
      closeCommandId: "showcase.popover.close",
      children: Text({ text: "popover content" }),
    }),
    ConfirmDialog({
      id: "showcase.confirm-dialog",
      label: "release confirmation",
      title: "publish showcase?",
      message: "this is a local demonstration",
      open: state.dialogOpen,
      controller: controllers.dialog,
      confirmLabel: "publish",
      cancelLabel: "cancel",
      confirmCommandId: "showcase.confirm",
      cancelCommandId: "showcase.cancel",
      closeCommandId: "showcase.cancel",
      confirmId: "showcase.confirm",
      cancelId: "showcase.cancel",
    }),
    Toast({
      id: "showcase.toast",
      label: "showcase toast",
      title: "saved",
      message: "the local action completed",
      tone: "success",
      open: state.toastOpen,
      closeCommandId: "showcase.toast.close",
    }),
  ];
}
