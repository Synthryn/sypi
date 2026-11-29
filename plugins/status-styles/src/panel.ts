import { PRESETS, preview } from "./presets.ts";
import type { SegmentId } from "./config.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface View {
  readonly notice: string;
  /** The live text of each segment, hidden ones included. */
  readonly live: Partial<Record<SegmentId, string>>;
  readonly focus: string;
  readonly shown: readonly SegmentId[];
  readonly overridden: boolean;
}

const text = (nodeId: string, body: string): Node => ({
  kind: "text",
  nodeId,
  text: body,
});

export function panelChildren(view: View): Node[] {
  return [
    ...(view.notice === "" ? [] : [text("notice", view.notice)]),
    ...PRESETS.map(
      (preset): Node => ({
        kind: "group",
        nodeId: `preset:${preset.id}`,
        label: preset.name,
        children: [
          text(`preview:${preset.id}`, `${preset.about}\n${preview(preset, view.live)}`),
          {
            kind: "button",
            nodeId: `apply:${preset.id}`,
            label: `Apply ${preset.name}`,
          },
        ],
      }),
    ),
    {
      kind: "group",
      nodeId: "focus",
      label: "Focus timer",
      children: [
        text("focus-state", view.focus),
        { kind: "button", nodeId: "focus:start", label: "Start focus" },
        { kind: "button", nodeId: "focus:stop", label: "Stop focus" },
      ],
    },
    text(
      "shown",
      `Segments on: ${view.shown.length === 0 ? "none" : view.shown.join(", ")}${view.overridden ? " (from the last applied preset)" : " (from the package settings)"}.`,
    ),
    ...(view.overridden
      ? [
          {
            kind: "button",
            nodeId: "reset",
            label: "Use package settings",
          } as Node,
        ]
      : []),
    { kind: "button", nodeId: "refresh", label: "Refresh" },
  ];
}
