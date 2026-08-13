import {
  mountFramedOverlay,
  type FramedOverlayOptions,
  type OverlayController,
  type OverlayFactory,
  type OverlayHost,
} from "./overlay.ts";
import { withManagedCommandOutputCapture } from "../output-guard.ts";

export type SettingsWorkspacePhase = "open" | "closed";

export interface SettingsWorkspace<T> {
  readonly result: Promise<T>;
  readonly phase: () => SettingsWorkspacePhase;
  cancel(): void;
}

export interface OpenSettingsWorkspaceOptions<T> {
  readonly host: OverlayHost;
  readonly factory: OverlayFactory<T>;
  readonly frame: Omit<FramedOverlayOptions<T>, "size">;
  readonly onClose?: () => void;
}

let openSettingsWorkspaces = 0;

/** Number of active package-owned Settings workspaces. */
export function openSettingsWorkspaceCount(): number {
  return openSettingsWorkspaces;
}

/**
 * Open Settings as a viewport workspace. The application owns terminal screen
 * lifetime; this owns only the focused Settings board and its close lifecycle.
 */
export function openSettingsWorkspace<T>(
  options: OpenSettingsWorkspaceOptions<T>,
): SettingsWorkspace<T> {
  let phase: SettingsWorkspacePhase = "open";
  let settled = false;
  openSettingsWorkspaces += 1;
  const controller: OverlayController<T> = mountFramedOverlay(options.host, options.factory, {
    ...options.frame,
    size: "fullscreen",
    pointerPolicy: options.frame.pointerPolicy ?? "full",
  });
  const settle = (): void => {
    if (settled) return;
    settled = true;
    phase = "closed";
    openSettingsWorkspaces = Math.max(0, openSettingsWorkspaces - 1);
    options.onClose?.();
  };
  const result = withManagedCommandOutputCapture(() => controller.result).then(
    (value) => {
      settle();
      return value;
    },
    (error: unknown) => {
      settle();
      throw error;
    },
  );
  return {
    result,
    phase: () => phase,
    cancel: () => controller.cancel(),
  };
}
