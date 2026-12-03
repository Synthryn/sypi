import type { Tab } from "./tab.ts";

type Params = Record<string, unknown>;
const MAX_LINES = 400;
const MAX_CHARS = 16_000;
const NAME_CHARS = 80;
// Elements a model acts on get a ref; everything else is context.
const INTERACTIVE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
]);
const TRANSPARENT = new Set(["generic", "none", "presentation", "InlineTextBox", "LineBreak"]);

/** Refs (`e12`) of one tab's page: stable while the page lives, retired for good by a navigation. */
export class Refs {
  private readonly byNode = new Map<number, string>();
  private readonly byRef = new Map<string, number>();
  private serial = 0;
  private retired = 0;
  assign(node: number): string {
    let ref = this.byNode.get(node);
    if (!ref) {
      ref = `e${++this.serial}`;
      this.byNode.set(node, ref);
      this.byRef.set(ref, node);
    }
    return ref;
  }
  node(ref: string): number {
    const node = this.byRef.get(ref);
    if (node !== undefined) return node;
    const number = Number(ref.slice(1));
    throw new Error(
      number <= this.retired
        ? `Ref ${ref} is no longer valid: the page navigated. Take a new browser.snapshot`
        : `Unknown ref ${ref}. Take a browser.snapshot first`,
    );
  }
  invalidate(): void {
    this.retired = this.serial;
    this.byNode.clear();
    this.byRef.clear();
  }
  get count(): number {
    return this.byRef.size;
  }
}

const text = (value: unknown): string => {
  const inner =
    typeof value === "object" && value !== null ? (value as Params)["value"] : undefined;
  return typeof inner === "string" || typeof inner === "number" ? String(inner) : "";
};

/** The accessibility tree of the page (or one frame) as indented lines, with a ref on each actionable element. */
export async function snapshot(
  tab: Tab,
  frame: string | undefined,
): Promise<{ tree: string; refs: number; truncated: boolean }> {
  tab.ready();
  const result = await tab.send(
    "Accessibility.getFullAXTree",
    frame === undefined ? {} : { frameId: tab.frameId(frame) },
  );
  const nodes = new Map<string, Params>();
  const list = Array.isArray(result["nodes"]) ? (result["nodes"] as Params[]) : [];
  for (const node of list) nodes.set(String(node["nodeId"]), node);
  const lines: string[] = [];
  let size = 0;
  let truncated = false;
  const walk = (id: string, depth: number, parentName: string): void => {
    const node = nodes.get(id);
    if (!node || truncated) return;
    const role = text(node["role"]);
    const name = text(node["name"]).replace(/\s+/gu, " ").trim().slice(0, NAME_CHARS);
    const skip =
      node["ignored"] === true ||
      TRANSPARENT.has(role) ||
      (role === "StaticText" && (name === "" || name === parentName));
    let next = depth;
    if (!skip) {
      const backend = node["backendDOMNodeId"];
      const ref =
        INTERACTIVE.has(role) && typeof backend === "number"
          ? ` [ref=${tab.refs.assign(backend)}]`
          : "";
      const line = `${"  ".repeat(depth)}- ${role}${name ? ` "${name}"` : ""}${ref}`;
      if (lines.length >= MAX_LINES || size + line.length > MAX_CHARS) {
        truncated = true;
        return;
      }
      lines.push(line);
      size += line.length + 1;
      next = depth + 1;
    }
    const children = Array.isArray(node["childIds"]) ? (node["childIds"] as unknown[]) : [];
    for (const child of children) walk(String(child), next, skip ? parentName : name);
  };
  const root = list[0];
  if (root) walk(String(root["nodeId"]), 0, "");
  return { tree: lines.join("\n"), refs: tab.refs.count, truncated };
}
