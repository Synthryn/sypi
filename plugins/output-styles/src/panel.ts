import type { Style } from "./builtin.ts";
import type { Configuration } from "./config.ts";
import { preview } from "./styles.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface View {
  readonly config: Configuration;
  readonly styles: readonly Style[];
  readonly active: string;
  readonly previewing: string;
  readonly problems: readonly string[];
  readonly notice: string;
}

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
export const USE = "use:";
export const PREVIEW = "preview:";

/** The picker: every style with its description and Use / Preview buttons, then the preview itself. */
export function panelChildren(view: View): Node[] {
  const { styles, active, previewing, config } = view;
  const nodes: Node[] = [];
  if (view.notice) nodes.push(text("notice", view.notice));
  nodes.push(
    text(
      "active",
      `Active style: ${active}. Pick another below; it applies from the next message.`,
    ),
  );
  nodes.push({
    kind: "group",
    nodeId: "styles",
    label: "Styles",
    children: styles.slice(0, 60).map(
      (style): Node => ({
        kind: "group",
        nodeId: `style:${style.name}`,
        label: `${style.name === active ? "● " : ""}${style.name}${style.source === "file" ? " (yours)" : ""}`,
        children: [
          text(`description:${style.name}`, style.description),
          ...(style.name === active
            ? []
            : [
                {
                  kind: "button",
                  nodeId: `${USE}${style.name}`,
                  label: `Use ${style.name}`,
                } as Node,
              ]),
          ...(style.name === previewing
            ? []
            : [{ kind: "button", nodeId: `${PREVIEW}${style.name}`, label: "Preview" } as Node]),
        ],
      }),
    ),
  });
  const shown = styles.find((style) => style.name === previewing);
  if (shown)
    nodes.push({
      kind: "group",
      nodeId: "preview",
      label: `Preview: ${shown.name}`,
      children: [text("preview-body", preview(shown, config.previewLines))],
    });
  if (view.problems.length > 0)
    nodes.push(text("problems", `Skipped style files:\n${view.problems.slice(0, 8).join("\n")}`));
  return nodes;
}

export const segmentText = (config: Configuration, name: string): string =>
  config.statusFormat.replace("{glyph}", config.glyph).replace("{style}", name).trim();
