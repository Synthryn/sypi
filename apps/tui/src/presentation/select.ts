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
  readonly contrast?: "normal" | "high";
  readonly spacing?: "compact" | "comfortable";
  readonly textDisplay?: "unicode" | "ascii";
}

function luminance(value: string): number | undefined {
  const match = /^(?:truecolor:)?#?([\da-f]{6})$/iu.exec(value);
  if (!match) return undefined;
  const hex = match[1];
  if (hex === undefined) return undefined;
  const channels = [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
  const [red, green, blue] = channels.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  if (red === undefined || green === undefined || blue === undefined) return undefined;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function colorContrastRatio(left: string, right: string): number | undefined {
  const leftLuminance = luminance(left);
  const rightLuminance = luminance(right);
  if (leftLuminance === undefined || rightLuminance === undefined) return undefined;
  const lighter = Math.max(leftLuminance, rightLuminance);
  const darker = Math.min(leftLuminance, rightLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

export function appearanceTextColor(
  foreground: string,
  background: string,
  contrast: PresentationPalette["contrast"],
): string {
  if (contrast !== "high") return foreground;
  const whiteRatio = colorContrastRatio("truecolor:ffffff", background) ?? 1;
  const blackRatio = colorContrastRatio("truecolor:000000", background) ?? 1;
  return whiteRatio >= blackRatio ? "truecolor:ffffff" : "truecolor:000000";
}

export function displayAppearanceText(
  text: string,
  mode: PresentationPalette["textDisplay"],
): string {
  if (mode !== "ascii") return text;
  return text.replaceAll("·", " | ").replaceAll("▸", ">").replaceAll("…", "...");
}

/** Greedy left-to-right row packing; an oversized item still gets its own row. */
export function packToolbarRows<T extends { readonly width: number }>(
  items: readonly T[],
  available: number,
  gap: number,
): T[][] {
  const rows: T[][] = [];
  let used = 0;
  for (const item of items) {
    const current = rows[rows.length - 1];
    if (current !== undefined && used + gap + item.width <= available) {
      current.push(item);
      used += gap + item.width;
    } else {
      rows.push([item]);
      used = item.width;
    }
  }
  return rows;
}

export interface WorkspacePresentationFrame {
  readonly toolbarRows?: number;
  readonly viewport: UIViewport;
  readonly palette?: PresentationPalette;
  readonly renderToolbar: (
    mode: PresentationMode,
    region?: "navigation" | "priority" | "menu",
  ) => UIElement;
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
