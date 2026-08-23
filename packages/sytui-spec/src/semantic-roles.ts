/** Closed semantic role vocabulary shared by every versioned projection. */
export const SEMANTIC_ROLE_VALUES = Object.freeze([
  "application",
  "alert",
  "button",
  "checkbox",
  "chart",
  "cell",
  "columnheader",
  "combobox",
  "dialog",
  "document",
  "form",
  "grid",
  "heading",
  "link",
  "listbox",
  "list",
  "listitem",
  "log",
  "menu",
  "menuitem",
  "option",
  "progressbar",
  "radio",
  "region",
  "row",
  "separator",
  "status",
  "switch",
  "tab",
  "tablist",
  "tabpanel",
  "textbox",
  "toolbar",
  "tree",
  "treeitem",
] as const);

export type SemanticRole = (typeof SEMANTIC_ROLE_VALUES)[number];

export function isSemanticRole(value: unknown): value is SemanticRole {
  return typeof value === "string" && SEMANTIC_ROLE_VALUES.some((role) => role === value);
}
