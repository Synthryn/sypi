import {
  adaptTuiEventAuthority,
  type Component,
  type Container,
  type EditorComponent,
  type EditorDraftSnapshot,
  type OverlayHandle,
  type OverlayOptions,
  type TUI,
} from "@synthryn/sypi-tui";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { theme, type Theme } from "./theme/theme.ts";

type CustomSurfaceSettlement = "pending" | "resolved" | "rejected";

type CustomSurfaceEditorSnapshot = {
  readonly editor: EditorComponent;
  readonly draft: EditorDraftSnapshot;
  readonly children: readonly Component[];
  readonly focus: Component;
};

type CustomSurfaceMount = {
  readonly overlay: boolean;
  readonly editorSnapshot: CustomSurfaceEditorSnapshot;
  readonly editorRestoreSnapshot: CustomSurfaceEditorSnapshot;
  readonly previousEditorSurface: CustomSurfaceMount | undefined;
  readonly resolve: (result: unknown) => void;
  readonly reject: (reason: unknown) => void;
  component: Component | undefined;
  overlayHandle: OverlayHandle | undefined;
  settlement: CustomSurfaceSettlement;
  cleanupStarted: boolean;
  componentDisposed: boolean;
};

export type InteractiveCustomSurfaceOptions = {
  overlay?: boolean;
  overlayOptions?: OverlayOptions | (() => OverlayOptions);
  onHandle?: (handle: OverlayHandle) => void;
};

export type InteractiveCustomSurfaceFactory<T> = (
  tui: TUI,
  theme: Theme,
  keybindings: KeybindingsManager,
  done: (result: T) => void,
) => Component | Promise<Component>;

export interface InteractiveCustomSurfaceHost {
  readonly editor: EditorComponent;
  readonly editorContainer: Container;
  readonly keybindings: KeybindingsManager;
  readonly ui: TUI;
  activeCustomEditorSurface?: CustomSurfaceMount;
  customSurfaceMounts?: Set<CustomSurfaceMount>;
  showWarning(message: string): void;
}

function getCustomSurfaceMounts(host: InteractiveCustomSurfaceHost): Set<CustomSurfaceMount> {
  host.customSurfaceMounts ??= new Set<CustomSurfaceMount>();
  return host.customSurfaceMounts;
}

function captureEditorSnapshot(host: InteractiveCustomSurfaceHost): CustomSurfaceEditorSnapshot {
  const children = [...host.editorContainer.children];
  const activeComponent = host.activeCustomEditorSurface?.component;
  const capturedDraft = host.editor.captureDraftSnapshot?.();
  const editorText = host.editor.getText();
  return {
    editor: host.editor,
    draft:
      capturedDraft ??
      Object.freeze({
        text: editorText,
        expandedText: host.editor.getExpandedText?.() ?? editorText,
        cursor: Object.freeze({ line: 0, col: editorText.length }),
        pasteReferences: Object.freeze([]),
      }),
    children,
    focus: activeComponent ?? children.at(-1) ?? (host.editor as Component),
  };
}

function restoreEditor(
  host: InteractiveCustomSurfaceHost,
  mount: CustomSurfaceMount,
  failures: unknown[],
): void {
  if (host.activeCustomEditorSurface !== mount) return;

  let previous = mount.previousEditorSurface;
  while (previous !== undefined && previous.settlement !== "pending") {
    previous = previous.previousEditorSurface;
  }

  if (previous?.component) {
    host.activeCustomEditorSurface = previous;
    try {
      host.editorContainer.clear();
      host.editorContainer.addChild(previous.component);
      host.ui.setFocus(previous.component);
      host.ui.requestRender();
    } catch (error: unknown) {
      failures.push(error);
    }
    return;
  }

  host.activeCustomEditorSurface = undefined;
  try {
    host.editorContainer.clear();
    for (const child of mount.editorRestoreSnapshot.children) {
      host.editorContainer.addChild(child);
    }
    if (mount.editorRestoreSnapshot.children.length === 0) {
      host.editorContainer.addChild(host.editor as Component);
    }
    if (host.editor === mount.editorRestoreSnapshot.editor) {
      const onChange = host.editor.onChange;
      delete host.editor.onChange;
      try {
        if (host.editor.restoreDraftSnapshot) {
          host.editor.restoreDraftSnapshot(mount.editorRestoreSnapshot.draft);
        } else {
          host.editor.setText(mount.editorRestoreSnapshot.draft.expandedText);
        }
      } finally {
        if (onChange === undefined) delete host.editor.onChange;
        else host.editor.onChange = onChange;
      }
    }
    host.ui.setFocus(mount.editorRestoreSnapshot.focus);
    host.ui.requestRender();
  } catch (error: unknown) {
    failures.push(error);
  }
}

function disposeComponent(mount: CustomSurfaceMount, failures: unknown[]): void {
  if (mount.componentDisposed || !mount.component) return;
  mount.componentDisposed = true;
  try {
    mount.component.dispose?.();
  } catch (error: unknown) {
    failures.push(error);
  }
}

function cleanupSurface(host: InteractiveCustomSurfaceHost, mount: CustomSurfaceMount): unknown[] {
  const failures: unknown[] = [];
  if (mount.cleanupStarted) {
    disposeComponent(mount, failures);
    return failures;
  }

  mount.cleanupStarted = true;
  getCustomSurfaceMounts(host).delete(mount);
  if (mount.overlayHandle) {
    try {
      mount.overlayHandle.hide();
    } catch (error: unknown) {
      failures.push(error);
    }
  }
  if (!mount.overlay) {
    restoreEditor(host, mount, failures);
  }
  disposeComponent(mount, failures);
  return failures;
}

function reportCleanupFailures(
  host: InteractiveCustomSurfaceHost,
  failures: readonly unknown[],
): void {
  for (const failure of failures) {
    const message = failure instanceof Error ? failure.message : String(failure);
    host.showWarning(`extension ui: custom surface cleanup failed: ${message}`);
  }
}

function resolveSurface(
  host: InteractiveCustomSurfaceHost,
  mount: CustomSurfaceMount,
  result: unknown,
): void {
  if (mount.settlement !== "pending") return;
  mount.settlement = "resolved";
  const failures = cleanupSurface(host, mount);
  mount.resolve(result);
  reportCleanupFailures(host, failures);
}

function rejectSurface(
  host: InteractiveCustomSurfaceHost,
  mount: CustomSurfaceMount,
  reason: unknown,
): void {
  if (mount.settlement !== "pending") return;
  mount.settlement = "rejected";
  const failures = cleanupSurface(host, mount);
  mount.reject(reason);
  reportCleanupFailures(host, failures);
}

function attachSurface(
  host: InteractiveCustomSurfaceHost,
  mount: CustomSurfaceMount,
  component: Component,
  options: InteractiveCustomSurfaceOptions | undefined,
): void {
  // The package adapter implements Component, but its legacy declaration exposes optional accessors as undefined.
  const mountedComponent = adaptTuiEventAuthority(component) as unknown as Component;
  mount.component = mountedComponent;
  if (mount.settlement !== "pending") {
    reportCleanupFailures(host, cleanupSurface(host, mount));
    return;
  }

  try {
    if (mount.overlay) {
      const resolveOptions = (): OverlayOptions | undefined => {
        if (options?.overlayOptions) {
          return typeof options.overlayOptions === "function"
            ? options.overlayOptions()
            : options.overlayOptions;
        }
        const width = (component as { width?: number }).width;
        return width ? { width } : undefined;
      };
      const handle = host.ui.showOverlay(mountedComponent, resolveOptions());
      mount.overlayHandle = handle;
      options?.onHandle?.(handle);
    } else {
      host.activeCustomEditorSurface = mount;
      host.editorContainer.clear();
      host.editorContainer.addChild(mountedComponent);
      host.ui.setFocus(mountedComponent);
      host.ui.requestRender();
    }
  } catch (error: unknown) {
    rejectSurface(host, mount, error);
  }
}

export function showInteractiveCustomSurface<T>(
  host: InteractiveCustomSurfaceHost,
  factory: InteractiveCustomSurfaceFactory<T>,
  options?: InteractiveCustomSurfaceOptions,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const editorSnapshot = captureEditorSnapshot(host);
    const previousEditorSurface = host.activeCustomEditorSurface;
    const mount: CustomSurfaceMount = {
      overlay: options?.overlay ?? false,
      editorSnapshot,
      editorRestoreSnapshot: previousEditorSurface?.editorRestoreSnapshot ?? editorSnapshot,
      previousEditorSurface,
      resolve: (result) => resolve(result as T),
      reject,
      component: undefined,
      overlayHandle: undefined,
      settlement: "pending",
      cleanupStarted: false,
      componentDisposed: false,
    };
    getCustomSurfaceMounts(host).add(mount);

    Promise.resolve()
      .then(() =>
        factory(host.ui, theme, host.keybindings, (result) => resolveSurface(host, mount, result)),
      )
      .then((component) => attachSurface(host, mount, component, options))
      .catch((error: unknown) => rejectSurface(host, mount, error));
  });
}

export function cancelInteractiveCustomSurfaces(host: InteractiveCustomSurfaceHost): void {
  for (const mount of Array.from(getCustomSurfaceMounts(host))) {
    resolveSurface(host, mount, undefined);
  }
}
