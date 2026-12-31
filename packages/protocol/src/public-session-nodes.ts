import { types as runtimeTypes } from "node:util";
import {
  type Schema,
  type Infer,
  invalid,
  literal,
  integer,
  text,
  object,
  array,
  union,
  unique,
  id,
  content,
  icon,
  label,
  boolean,
  type interaction,
} from "./public-session-schema.ts";

type TextNode = { readonly kind: "text"; readonly nodeId: string; readonly text: string };
type GroupNode = {
  readonly kind: "group";
  readonly nodeId: string;
  readonly label: string;
  readonly children: readonly PublicNode[];
};
type ChoiceNode = {
  readonly kind: "choice";
  readonly nodeId: string;
  readonly label: string;
  readonly options: readonly {
    readonly id: string;
    readonly label: string;
    /** An icon id from the client's icon pack; a client that lacks it draws the words alone. */
    readonly icon?: string;
  }[];
  readonly selectedId: string | null;
};
type InputNode = {
  readonly kind: "input";
  readonly nodeId: string;
  readonly label: string;
  readonly value: string;
  readonly maxBytes: number;
  /** A text area: Enter inserts a new line, `rows` lines show and the rest scrolls. */
  readonly multiline?: true;
  /** Single line only: the client sends the text a moment after each edit instead of waiting for Enter (search as you type). */
  readonly live?: true;
  readonly rows?: number;
};
type ButtonNode = {
  readonly kind: "button";
  readonly nodeId: string;
  readonly label: string;
  /** An icon id from the client's icon pack, drawn before the label. */
  readonly icon?: string;
  /**
   * Set on every button of a run that picks one of several (tabs, a root, a workspace): the client
   * draws the run as one segmented control and marks the `true` one.
   */
  readonly selected?: boolean;
  /** The look the package asks for; without it the host picks one from the label's words. */
  readonly emphasis?: "primary" | "danger";
  /** Pressing it approves what the view says: the client takes the press only once all of that was on screen. */
  readonly approves?: true;
};
type DiffNode = {
  readonly kind: "diff";
  readonly nodeId: string;
  /** The file the change is to, shown as the header. */
  readonly label: string;
  readonly text: string;
  /** Side-by-side or one column; the client's own setting applies when absent. A narrow view always draws one column. */
  readonly layout?: "split" | "unified";
};
type TableNode = {
  readonly kind: "table";
  readonly nodeId: string;
  readonly columns: readonly {
    readonly label: string;
    readonly align: "left" | "right" | "center";
  }[];
  readonly rows: readonly (readonly string[])[];
};
type CodeNode = {
  readonly kind: "code";
  readonly nodeId: string;
  readonly language: string;
  readonly text: string;
};
type ImageNode = {
  readonly kind: "image";
  readonly nodeId: string;
  /** A file in the workspace or the package's own data folder; the client reads it. */
  readonly path: string;
  readonly alt: string;
};
type ProgressNode = {
  readonly kind: "progress";
  readonly nodeId: string;
  readonly label: string;
  readonly value: number;
  readonly max: number;
};
type BadgesNode = {
  readonly kind: "badges";
  readonly nodeId: string;
  readonly items: readonly {
    readonly label: string;
    readonly tone: "neutral" | "info" | "success" | "warning" | "danger";
  }[];
};
export type PublicNode =
  | TextNode
  | GroupNode
  | ChoiceNode
  | InputNode
  | ButtonNode
  | DiffNode
  | TableNode
  | CodeNode
  | ImageNode
  | ProgressNode
  | BadgesNode;
export type PublicClientNode = PublicNode;
export type PublicClientInteraction = Infer<typeof interaction>;
/** A picture path is a plain file path: no control characters and no `..` step. */
function isPanelImagePath(path: string): boolean {
  // oxlint-disable-next-line no-control-regex -- refusing control characters is the point
  return !/[\u0000-\u001f]/u.test(path) && !path.split(/[\\/]/u).includes("..");
}
export const node: Schema<PublicNode> = (value) => {
  const ids = new Set<string>();
  const read = (input: unknown, depth: number): PublicNode => {
    if (depth > 16 || ids.size >= 128) return invalid();
    // Decode the discriminator without invoking accessors on supplied in-memory data.
    if (!input || typeof input !== "object" || runtimeTypes.isProxy(input)) return invalid();
    const kind = Object.getOwnPropertyDescriptor(input, "kind");
    if (!kind || !Object.hasOwn(kind, "value")) return invalid();
    let result: PublicNode;
    switch (kind.value) {
      case "text":
        result = object({ kind: literal("text"), nodeId: id, text: content })(input);
        break;
      case "group": {
        // Reserve this ID before descending so cycles and duplicate ancestors fail boundedly.
        const descriptor = Object.getOwnPropertyDescriptor(input, "nodeId");
        if (!descriptor || !Object.hasOwn(descriptor, "value")) return invalid();
        const nodeId = id(descriptor.value);
        if (ids.has(nodeId)) return invalid();
        ids.add(nodeId);
        return object({
          kind: literal("group"),
          nodeId: id,
          label,
          children: array((child) => read(child, depth + 1), 32),
        })(input);
      }
      case "choice":
        result = object({
          kind: literal("choice"),
          nodeId: id,
          label,
          options: unique(
            array(union(object({ id, label }), object({ id, label, icon })), 32),
            (option) => option.id,
          ),
          selectedId: union(id, literal(null)),
        })(input);
        break;
      case "input": {
        const base = { kind: literal("input"), nodeId: id, label, value: content };
        result = union(
          object({ ...base, maxBytes: integer(1, 65_536) }),
          object({ ...base, maxBytes: integer(1, 65_536), live: literal(true) }),
          object({
            ...base,
            maxBytes: integer(1, 65_536),
            multiline: literal(true),
            rows: integer(2, 16),
          }),
        )(input);
        break;
      }
      case "button": {
        // Only the fields that are there are asked for: each of these may be left out.
        result = object({
          kind: literal("button"),
          nodeId: id,
          label,
          ...(Object.hasOwn(input, "icon") ? { icon } : {}),
          ...(Object.hasOwn(input, "selected") ? { selected: boolean } : {}),
          ...(Object.hasOwn(input, "emphasis")
            ? { emphasis: union(literal("primary"), literal("danger")) }
            : {}),
          ...(Object.hasOwn(input, "approves") ? { approves: literal(true) } : {}),
        })(input);
        break;
      }
      case "diff": {
        const base = { kind: literal("diff"), nodeId: id, label, text: content };
        result = union(
          object(base),
          object({ ...base, layout: union(literal("split"), literal("unified")) }),
        )(input);
        break;
      }
      case "table":
        result = object({
          kind: literal("table"),
          nodeId: id,
          columns: array(
            object({
              label: text(128, 1),
              align: union(literal("left"), literal("right"), literal("center")),
            }),
            8,
          ),
          rows: array(array(text(1024), 8), 64),
        })(input);
        break;
      case "code":
        result = object({
          kind: literal("code"),
          nodeId: id,
          language: text(64),
          text: content,
        })(input);
        break;
      case "image":
        result = object({ kind: literal("image"), nodeId: id, path: text(1024, 1), alt: label })(
          input,
        );
        break;
      case "progress":
        result = object({
          kind: literal("progress"),
          nodeId: id,
          label,
          value: integer(0, 1_000_000),
          max: integer(1, 1_000_000),
        })(input);
        break;
      case "badges":
        result = object({
          kind: literal("badges"),
          nodeId: id,
          items: array(
            object({
              label: text(128, 1),
              tone: union(
                literal("neutral"),
                literal("info"),
                literal("success"),
                literal("warning"),
                literal("danger"),
              ),
            }),
            32,
          ),
        })(input);
        break;
      default:
        return invalid();
    }
    if (ids.has(result.nodeId)) return invalid();
    ids.add(result.nodeId);
    if (
      result.kind === "choice" &&
      result.selectedId !== null &&
      !result.options.some((option) => option.id === result.selectedId)
    )
      return invalid();
    if (result.kind === "input" && Buffer.byteLength(result.value, "utf8") > result.maxBytes)
      return invalid();
    if (result.kind === "table") {
      const width = result.columns.length;
      // A table is at most 16 KiB, like the supervised rich table.
      if (
        width === 0 ||
        result.rows.some((row) => row.length !== width) ||
        Buffer.byteLength(JSON.stringify(result), "utf8") > 16_384
      )
        return invalid();
    }
    if (result.kind === "progress" && result.value > result.max) return invalid();
    if (result.kind === "image" && !isPanelImagePath(result.path)) return invalid();
    return result;
  };
  return read(value, 1);
};
export function nodes(root: PublicNode): readonly PublicNode[] {
  const result: PublicNode[] = [];
  const visit = (current: PublicNode) => {
    result.push(current);
    if (current.kind === "group") for (const child of current.children) visit(child);
  };
  visit(root);
  return result;
}
export function isPublicClientInteraction(value: unknown): value is PublicClientInteraction {
  return (
    value === "text" ||
    value === "group" ||
    value === "choice" ||
    value === "input" ||
    value === "button" ||
    value === "diff" ||
    value === "table" ||
    value === "code" ||
    value === "image" ||
    value === "progress" ||
    value === "badges"
  );
}
export function getPublicClientNodeInteractions(
  value: unknown,
): readonly PublicClientInteraction[] | null {
  try {
    const root = node(value);
    return [...new Set(nodes(root).map((item) => item.kind))];
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}
export function isPublicClientNode(value: unknown): value is PublicClientNode {
  return getPublicClientNodeInteractions(value) !== null;
}

const richTableShape = object({
  kind: literal("table"),
  columns: array(text(128, 1), 8),
  rows: array(array(text(1024), 8), 64),
});
export const richTable: typeof richTableShape = (value) => {
  const result = richTableShape(value);
  if (
    result.columns.length === 0 ||
    result.rows.some((row) => row.length !== result.columns.length) ||
    Buffer.byteLength(JSON.stringify(result), "utf8") > 16_384
  )
    return invalid();
  return result;
};
export type PublicRichView = Infer<typeof richTable>;
export function isPublicRichView(value: unknown): value is PublicRichView {
  try {
    richTable(value);
    return true;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}
