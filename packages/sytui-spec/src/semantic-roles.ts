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

/** State fields that can be projected on a semantic node. */
export type SemanticStateKey = "checked" | "disabled" | "expanded" | "selected";

/**
 * Compatibility-aware support level for a role state field.
 *
 * `required` describes the canonical ARIA-style state for the role. The
 * projection remains permissive so older callers that omit a state continue
 * to be accepted and can be upgraded by the JSX projector.
 */
export type SemanticStateSupport = "optional" | "required" | "unsupported";

/**
 * Role semantics shared by the scene, accessibility, and events contracts.
 * This is metadata, not an additional wire field, so it can evolve without
 * invalidating the immutable contract revision.
 */
export interface SemanticRoleSemantics {
  readonly role: SemanticRole;
  readonly primaryState: SemanticStateKey | null;
  readonly state: Readonly<Record<SemanticStateKey, SemanticStateSupport>>;
  readonly defaultLive: "assertive" | "off" | "polite";
}

const BASE_STATE: Readonly<Record<SemanticStateKey, SemanticStateSupport>> = Object.freeze({
  checked: "unsupported",
  disabled: "unsupported",
  expanded: "unsupported",
  selected: "unsupported",
});

function roleSemantics(
  role: SemanticRole,
  primaryState: SemanticStateKey | null,
  state: Partial<Readonly<Record<SemanticStateKey, SemanticStateSupport>>> = {},
  defaultLive: SemanticRoleSemantics["defaultLive"] = "off",
): SemanticRoleSemantics {
  return Object.freeze({
    role,
    primaryState,
    state: Object.freeze({ ...BASE_STATE, ...state }),
    defaultLive,
  });
}

/**
 * Canonical state policy for every public role.
 *
 * The policy makes the most important distinctions explicit: controls with a
 * checked value use `checked`, collection members use `selected`, expandable
 * containers use `expanded`, and live regions have a safe announcement
 * default. Existing state fields remain accepted for compatibility.
 */
export const SEMANTIC_ROLE_SEMANTICS: Readonly<Record<SemanticRole, SemanticRoleSemantics>> =
  Object.freeze({
    application: roleSemantics("application", null),
    alert: roleSemantics("alert", null, {}, "assertive"),
    button: roleSemantics("button", null, {
      disabled: "optional",
      expanded: "optional",
      selected: "optional",
    }),
    checkbox: roleSemantics("checkbox", "checked", { checked: "required", disabled: "optional" }),
    chart: roleSemantics("chart", null),
    cell: roleSemantics("cell", "selected", { disabled: "optional", selected: "optional" }),
    columnheader: roleSemantics("columnheader", null),
    combobox: roleSemantics("combobox", null, { disabled: "optional", expanded: "required" }),
    dialog: roleSemantics("dialog", null),
    document: roleSemantics("document", null),
    form: roleSemantics("form", null),
    grid: roleSemantics("grid", null),
    heading: roleSemantics("heading", null),
    link: roleSemantics("link", null),
    listbox: roleSemantics("listbox", null, { disabled: "optional", expanded: "optional" }),
    list: roleSemantics("list", null),
    listitem: roleSemantics("listitem", "selected", { selected: "optional" }),
    log: roleSemantics("log", null, {}, "polite"),
    menu: roleSemantics("menu", null),
    menuitem: roleSemantics("menuitem", null, {
      disabled: "optional",
      expanded: "optional",
      selected: "optional",
    }),
    option: roleSemantics("option", "selected", { disabled: "optional", selected: "required" }),
    progressbar: roleSemantics("progressbar", null),
    radio: roleSemantics("radio", "checked", {
      checked: "required",
      disabled: "optional",
      selected: "optional",
    }),
    region: roleSemantics("region", null),
    row: roleSemantics("row", "selected", {
      disabled: "optional",
      expanded: "optional",
      selected: "optional",
    }),
    separator: roleSemantics("separator", null),
    status: roleSemantics("status", null, {}, "polite"),
    switch: roleSemantics("switch", "checked", { checked: "required", disabled: "optional" }),
    tab: roleSemantics("tab", "selected", { disabled: "optional", selected: "required" }),
    tablist: roleSemantics("tablist", null),
    tabpanel: roleSemantics("tabpanel", null),
    textbox: roleSemantics("textbox", null, { disabled: "optional" }),
    toolbar: roleSemantics("toolbar", null),
    tree: roleSemantics("tree", null),
    treeitem: roleSemantics("treeitem", "selected", {
      disabled: "optional",
      expanded: "optional",
      selected: "optional",
    }),
  });

/** Return the immutable semantics policy for a known role. */
export function semanticRoleSemantics(role: SemanticRole): SemanticRoleSemantics {
  return SEMANTIC_ROLE_SEMANTICS[role];
}

export function isSemanticRole(value: unknown): value is SemanticRole {
  return typeof value === "string" && SEMANTIC_ROLE_VALUES.some((role) => role === value);
}
