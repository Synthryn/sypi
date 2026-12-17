/** Fixed surfaces. Families (`tool.card.<kind>`, ...) are matched by `FAMILIES`. */
export const FIXED_SLOTS = [
  "header",
  "header.items",
  "chat.banner",
  "transcript",
  "todos",
  "message.user",
  "message.assistant",
  "message.thinking",
  "approval",
  "approval.sheet",
  "ask",
  "composer",
  "composer.items",
  "composer.attachments",
  "composer.attachments.har",
  "composer.attachments.annotate",
  "composer.banner",
  "message.user.actions",
  "message.branch",
  "message.actions",
  "intent",
  "statusline",
  "sidebar.left",
  "sidebar.right",
  "palette",
  "panes",
  "split",
  "toasts",
  "empty.tip",
  "home",
  "hero",
  "hero.below",
  "search",
  "stop",
  "session.dock",
  "session.pills",
  "plugin.views",
  "launch",
  "takeover",
  "restore-default-layout",
] as const;

/** Prefixes whose suffix names the instance: `tool.card.read`, `pane.terminal`... */
export const FAMILIES = [
  "tool.card.",
  "settings.section.",
  "onboarding.step.",
  "pane.",
  "statusline.segment.",
  "home.card.",
] as const;

/** Slots a pack can never remove or move away: finding, approving, stopping and escaping must stay reachable. */
export const PROTECTED_SLOTS: readonly string[] = [
  "search",
  "approval",
  "approval.sheet",
  "stop",
  "restore-default-layout",
];

const FAMILY_SUFFIX = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/u;

export function isKnownSlot(id: string): boolean {
  if ((FIXED_SLOTS as readonly string[]).includes(id)) return true;
  return FAMILIES.some(
    (prefix) => id.startsWith(prefix) && FAMILY_SUFFIX.test(id.slice(prefix.length)),
  );
}
