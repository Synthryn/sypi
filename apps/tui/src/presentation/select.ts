import type { UIElement, UIViewport } from "sytui";
import { renderFullPresentation } from "./full.tsx";
import { renderMinimalPresentation } from "./minimal.tsx";

export type PresentationMode = "full" | "minimal";
export type WorkspaceView = "session" | "profiles" | "approval";

export interface PresentationPalette {
  readonly canvas: string;
  readonly surface: string;
  readonly raised: string;
  readonly actionForeground: string;
  readonly indigo: string;
  readonly selectionForeground: string;
  readonly mist: string;
  readonly muted: string;
  readonly coral: string;
  readonly border: string;
}

export interface WorkspacePresentationFrame {
  readonly viewport: UIViewport;
  readonly palette?: PresentationPalette;
  readonly renderToolbar: (mode: PresentationMode) => UIElement;
  readonly renderContent: (viewport: UIViewport) => UIElement;
}

export type WorkspacePresentation = (frame: WorkspacePresentationFrame) => UIElement;

export function parsePresentationArguments(args: readonly string[]): PresentationMode {
  let selected: PresentationMode | undefined;
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== "--ui") continue;
    if (selected !== undefined) throw new Error("--ui may be specified only once");

    const value = args[index + 1];
    if (!value || value.startsWith("--"))
      throw new Error("--ui requires exactly one value: full or minimal");
    if (value !== "full" && value !== "minimal") throw new Error("--ui must be full or minimal");
    selected = value;
    index++;
  }
  return selected ?? "full";
}

export function selectPresentation(mode: PresentationMode): WorkspacePresentation {
  switch (mode) {
    case "full":
      return renderFullPresentation;
    case "minimal":
      return renderMinimalPresentation;
    default:
      throw new Error(`unsupported SyPi presentation: ${String(mode)}`);
  }
}
