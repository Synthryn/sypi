/**
 * sypi-theme/roles — the semantic vocabulary a component is allowed to name.
 * A component asks for a role; a theme answers with a colour. Nothing in the
 * shell names a colour, which is the whole reason a theme can be a data file.
 *
 * The vocabulary is the host's, not a second one invented beside it: the names
 * here are exactly the keys the host's theme schema requires, so a theme
 * authored against this file loads in the host unchanged. `surface` is
 * deliberately absent as a role — see {@link SURFACE_ROLES}.
 */

/** Roles that paint a background. */
export const SURFACE_ROLES = [
  "selectedBg",
  "userMessageBg",
  "customMessageBg",
  "toolPendingBg",
  "toolSuccessBg",
  "toolErrorBg",
] as const;

export type SurfaceRole = (typeof SURFACE_ROLES)[number];

/** Roles that paint text or a glyph. */
export const FOREGROUND_ROLES = [
  "accent",
  "border",
  "borderAccent",
  "borderMuted",
  "success",
  "error",
  "warning",
  "muted",
  "dim",
  "text",
  "thinkingText",
  "userMessageText",
  "customMessageText",
  "customMessageLabel",
  "toolTitle",
  "toolOutput",
  "mdHeading",
  "mdLink",
  "mdLinkUrl",
  "mdCode",
  "mdCodeBlock",
  "mdCodeBlockBorder",
  "mdQuote",
  "mdQuoteBorder",
  "mdHr",
  "mdListBullet",
  "toolDiffAdded",
  "toolDiffRemoved",
  "toolDiffContext",
  "syntaxComment",
  "syntaxKeyword",
  "syntaxFunction",
  "syntaxVariable",
  "syntaxString",
  "syntaxNumber",
  "syntaxType",
  "syntaxOperator",
  "syntaxPunctuation",
  "thinkingOff",
  "thinkingMinimal",
  "thinkingLow",
  "thinkingMedium",
  "thinkingHigh",
  "thinkingXhigh",
  "thinkingMax",
  "bashMode",
] as const;

export type ForegroundRole = (typeof FOREGROUND_ROLES)[number];

export type Role = ForegroundRole | SurfaceRole;

/** Every role a complete theme answers, in schema order. */
export const ROLES: readonly Role[] = [...FOREGROUND_ROLES, ...SURFACE_ROLES];

/**
 * How hard a role's colour has to work, which is what its contrast floor is
 * derived from rather than a per-role number someone tuned until it passed.
 *
 * - `primary`   text carrying meaning you have to read - WCAG AA, 4.5:1
 * - `secondary` deliberately quiet text still meant to be read - 3:1
 * - `signal`    a glyph or rule whose colour *is* the information - 3:1, the
 *               non-text contrast floor
 * - `decoration` separation only, carrying nothing - visible, no more
 * - `surface`   a background, measured as the ground under its own text
 */
export type RoleClass = "primary" | "secondary" | "signal" | "decoration" | "surface";

/** Contrast floor per class, against every background the theme claims. */
export const CONTRAST_FLOOR: Record<RoleClass, number> = {
  primary: 4.5,
  secondary: 3,
  signal: 3,
  decoration: 1.25,
  surface: 1,
};

const ROLE_CLASS_ENTRIES: ReadonlyArray<readonly [Role, RoleClass]> = [
  ["text", "primary"],
  ["accent", "primary"],
  ["success", "primary"],
  ["error", "primary"],
  ["warning", "primary"],
  ["userMessageText", "primary"],
  ["customMessageText", "primary"],
  ["customMessageLabel", "primary"],
  ["toolTitle", "primary"],
  ["mdHeading", "primary"],
  ["mdLink", "primary"],
  ["mdCode", "primary"],
  ["mdCodeBlock", "primary"],
  ["mdQuote", "primary"],
  ["toolDiffAdded", "primary"],
  ["toolDiffRemoved", "primary"],
  ["syntaxKeyword", "primary"],
  ["syntaxFunction", "primary"],
  ["syntaxVariable", "primary"],
  ["syntaxString", "primary"],
  ["syntaxNumber", "primary"],
  ["syntaxType", "primary"],
  ["syntaxOperator", "primary"],
  ["syntaxPunctuation", "primary"],

  ["muted", "secondary"],
  ["dim", "secondary"],
  ["thinkingText", "secondary"],
  ["toolOutput", "secondary"],
  ["mdLinkUrl", "secondary"],
  ["toolDiffContext", "secondary"],
  ["syntaxComment", "secondary"],

  ["borderAccent", "signal"],
  ["mdListBullet", "signal"],
  ["bashMode", "signal"],
  ["thinkingMinimal", "signal"],
  ["thinkingLow", "signal"],
  ["thinkingMedium", "signal"],
  ["thinkingHigh", "signal"],
  ["thinkingXhigh", "signal"],
  ["thinkingMax", "signal"],

  ["border", "decoration"],
  ["borderMuted", "decoration"],
  ["mdCodeBlockBorder", "decoration"],
  ["mdQuoteBorder", "decoration"],
  ["mdHr", "decoration"],
  ["thinkingOff", "decoration"],

  ...SURFACE_ROLES.map((role) => [role, "surface"] as const),
];

const ROLE_CLASS = new Map<Role, RoleClass>(ROLE_CLASS_ENTRIES);

export function roleClass(role: Role): RoleClass {
  const found = ROLE_CLASS.get(role);
  if (found === undefined) throw new Error(`role has no class: ${role}`);
  return found;
}

/**
 * The surface a foreground role is actually painted on. Absent means the
 * terminal's own background, which is the case for most of the vocabulary and
 * the reason a theme has to state the background range it promises.
 */
const ROLE_GROUND: Partial<Record<ForegroundRole, SurfaceRole>> = {
  userMessageText: "userMessageBg",
  customMessageText: "customMessageBg",
  customMessageLabel: "customMessageBg",
  toolTitle: "toolPendingBg",
  toolOutput: "toolPendingBg",
};

export function roleGround(role: ForegroundRole): SurfaceRole | undefined {
  return ROLE_GROUND[role];
}

/**
 * What each role paints, for the published schema and the authoring docs. One
 * line per role: an author picking a colour needs to know where it lands, not a
 * paragraph about it.
 */
export const ROLE_DOC: Record<Role, string> = {
  accent: "the identity colour - logo, cursor, selected item",
  border: "an ordinary frame or rule",
  borderAccent: "a frame that wants attention",
  borderMuted: "the quietest frame",
  success: "something finished cleanly",
  error: "something failed",
  warning: "something needs attention before it fails",
  muted: "secondary text, still meant to be read",
  dim: "the quietest text that is still text",
  text: "ordinary body text over the terminal background",
  thinkingText: "the model's reasoning block",
  userMessageText: "text inside the user-message surface",
  customMessageText: "text inside an injected-message surface",
  customMessageLabel: "the type label on an injected message",
  toolTitle: "a tool card's heading",
  toolOutput: "a tool card's output body",
  mdHeading: "a markdown heading",
  mdLink: "markdown link text",
  mdLinkUrl: "the URL beside a markdown link",
  mdCode: "inline code",
  mdCodeBlock: "code-block body where no language is highlighted",
  mdCodeBlockBorder: "the fence around a code block",
  mdQuote: "blockquote text",
  mdQuoteBorder: "the rule beside a blockquote",
  mdHr: "a horizontal rule",
  mdListBullet: "list bullets and numbers",
  toolDiffAdded: "an added line in a diff",
  toolDiffRemoved: "a removed line in a diff",
  toolDiffContext: "an unchanged line in a diff",
  syntaxComment: "comments",
  syntaxKeyword: "language keywords",
  syntaxFunction: "function and method names",
  syntaxVariable: "variable and attribute names",
  syntaxString: "string literals",
  syntaxNumber: "numeric literals",
  syntaxType: "type and class names",
  syntaxOperator: "operators",
  syntaxPunctuation: "brackets, commas, and separators",
  thinkingOff: "thinking-level border: off",
  thinkingMinimal: "thinking-level border: minimal",
  thinkingLow: "thinking-level border: low",
  thinkingMedium: "thinking-level border: medium",
  thinkingHigh: "thinking-level border: high",
  thinkingXhigh: "thinking-level border: extra high",
  thinkingMax: "thinking-level border: max - the one role that may be omitted",
  bashMode: "the editor border while bash mode is armed",
  selectedBg: "background behind the selected row",
  userMessageBg: "background behind a user message",
  customMessageBg: "background behind an injected message",
  toolPendingBg: "background of a tool card still running",
  toolSuccessBg: "background of a tool card that succeeded",
  toolErrorBg: "background of a tool card that failed",
};

/**
 * Pairs a reader has to tell apart under any colour vision. Added versus
 * removed and attention versus danger are the two a diff view gets wrong when
 * a palette separates them by hue alone.
 */
export const CRITICAL_PAIRS: ReadonlyArray<readonly [ForegroundRole, ForegroundRole]> = [
  ["toolDiffAdded", "toolDiffRemoved"],
  ["warning", "error"],
  ["success", "error"],
];
