import { defaultConfig, type SypiConfig } from "../config/schema.ts";
import type { AppStore } from "../state/app-state.ts";
import type { ThemeCatalog } from "../theme/registry.ts";
import { buildCatalog, type ActionCatalog } from "./catalog.ts";
import type { ActionOverrides } from "./overrides.ts";
import { bundledActions } from "../client-extensions/modules.ts";
import { presetMeta } from "./preset-meta.ts";
import { withKeySettings } from "./key-settings.ts";
import { APP_SUSPEND } from "../suspend-key.tsx";
import type { ActionMeta, ActionRegistry, ActionResult, ActionSpec } from "./registry.ts";

export interface ActionDeps {
  readonly store: AppStore;
  readonly catalog: ThemeCatalog;
  readonly exit: () => void;
  readonly keys?: SypiConfig["keys"];
  readonly handlers?: Readonly<Record<string, ActionHandler>>;
}

export type ActionHandler = ActionSpec["run"];

const KEYED_ACTIONS = { themeNext: "theme.next", quit: "app.quit", exit: "app.exit" } as const;

/** Actions without the usual key, slash and palette routes, each with the reason. */
export const PARITY_EXCEPTIONS: Readonly<Record<string, string>> = {
  "session.branch.previous":
    "reached from the palette and the arrows under a message; no chord is free that a text field leaves alone",
  "session.branch.next":
    "reached from the palette and the arrows under a message; no chord is free that a text field leaves alone",
  "clipboard.copyCode": "typed as /copy code; the palette entry only saves the argument",
  "clipboard.copyPrompt": "palette-only, bindable in actions.keymap; no new slash command",
  "session.send": "pointer route is the composer's Send button, which is not a palette entry",
  "composer.newline": "a typing key inside the composer; there is nothing to click",
  "transcript.jumpTail": "pointer route is the transcript's jump-to-live pill",
  "approval.scrollUp": "pointer route is the mouse wheel over the approval panel",
  "approval.scrollDown": "pointer route is the mouse wheel over the approval panel",
  "approval.pageUp": "pointer route is the mouse wheel over the approval panel",
  "approval.pageDown": "pointer route is the mouse wheel over the approval panel",
  "transcript.top": "pointer route is the scrollbar and the mouse wheel over the conversation",
  "transcript.lineUp": "pointer route is the mouse wheel over the conversation",
  "transcript.lineDown": "pointer route is the mouse wheel over the conversation",
  "transcript.halfPageUp": "pointer route is the mouse wheel over the conversation",
  "transcript.halfPageDown": "pointer route is the mouse wheel over the conversation",
  "transcript.pageUp": "pointer route is the mouse wheel over the conversation",
  "transcript.pageDown": "pointer route is the mouse wheel over the conversation",
  "plan.fresh":
    "keyboard route is the plan approval question's Start fresh choice; it only applies after a plan is approved",
  "thinking.toggle": "unbound by default; the palette entry is the pointer route",
  "tools.activity.cycle": "unbound by default; the palette entry is the pointer route",
  "model.effortCycle":
    "Shift+Tab in the lean preset; unbound by default so Shift+Tab moves focus back",
  "composer.interrupt": "a typing key inside the composer; the pointer route to leaving is Quit",
  "composer.eof": "a typing key inside the composer; the pointer route to leaving is Quit",
  "model.preset": "the keyboard route is the Presets list of the model page that /model opens",
};

const bound = (chord: string): string[] => (chord === "" ? [] : [chord]);

function shipped(): ActionMeta[] {
  const { keys } = defaultConfig("");
  return [...declared(keys), ...bundledActions(keys)];
}

export const defaultMeta = (keys: SypiConfig["keys"]): ActionMeta[] =>
  withKeySettings(declared(keys), shipped);

function declared(keys: SypiConfig["keys"]): ActionMeta[] {
  return [
    { id: KEYED_ACTIONS.themeNext, title: "Next theme", keys: [keys.themeNext] },
    { id: "theme.set", title: "Switch theme", slash: ["theme"] },
    { id: KEYED_ACTIONS.quit, title: "Quit", keys: [keys.quit], slash: ["quit"] },
    { id: KEYED_ACTIONS.exit, title: "Exit now", palette: false },
    {
      id: "composer.interrupt",
      title: "Stop the turn, clear the draft, or quit",
      keys: ["ctrl+c"],
      palette: false,
    },
    { id: "composer.pasteImage", title: "Paste image from clipboard", keys: ["ctrl+v"] },
    { id: "composer.eof", title: "Quit when the draft is empty", keys: ["ctrl+d"], palette: false },
    {
      id: "session.send",
      title: "Send message",
      keys: ["enter"],
      keyScope: "composer",
      palette: false,
    },
    {
      id: "composer.newline",
      title: "Insert newline",
      keys: ["shift+enter"],
      keyScope: "composer",
      palette: false,
    },
    {
      id: "run.stop",
      title: "Stop current task",
      keys: ["escape"],
      keyScope: "session",
      slash: ["stop"],
      when: (context) => context.overlayOpen !== true,
      whyNot: "close the open overlay first",
      applies: (context) => context.running === true,
      notApplicable: "Nothing is running",
    },
    {
      id: "approval.allowOnce",
      title: "Approval: allow once",
      // Konsole takes Alt+O for its own menu, so the chord the card shows is one it leaves alone.
      keys: ["alt+w", "alt+o"],
      keyScope: "session",
      applies: (context) => context.approvalPending === true,
      notApplicable: "No approval is waiting",
    },
    {
      id: "approval.allowSession",
      title: "Approval: allow for this session",
      keys: ["alt+y"],
      keyScope: "session",
      applies: (context) => context.approvalPending === true,
      notApplicable: "No approval is waiting",
    },
    {
      id: "approval.allowAlways",
      title: "Approval: always allow",
      keys: ["ctrl+g", "alt+shift+w"],
      keyScope: "session",
      applies: (context) => context.approvalPending === true,
      notApplicable: "No approval is waiting",
    },
    {
      id: "approval.deny",
      title: "Approval: deny",
      keys: ["ctrl+x"],
      keyScope: "session",
      applies: (context) => context.approvalPending === true,
      notApplicable: "No approval is waiting",
    },
    {
      id: "approval.scrollUp",
      title: "Approval: scroll up",
      keys: ["alt+up"],
      keyScope: "session",
      palette: false,
    },
    {
      id: "approval.scrollDown",
      title: "Approval: scroll down",
      keys: ["alt+down"],
      keyScope: "session",
      palette: false,
    },
    {
      id: "approval.pageUp",
      title: "Approval: page up",
      keys: ["alt+pageup"],
      keyScope: "session",
      palette: false,
    },
    {
      id: "approval.pageDown",
      title: "Approval: page down",
      keys: ["alt+pagedown"],
      keyScope: "session",
      palette: false,
    },
    {
      id: "run.stopContinue",
      title: "Stop and continue queue",
      keys: ["shift+escape"],
      keyScope: "session",
      applies: (context) => context.running === true,
      notApplicable: "Nothing is running",
    },
    {
      id: "palette.open",
      title: "Command palette",
      keys: ["ctrl+k", "alt+k"],
    },
    { id: "sidebar.left.toggle", title: "Toggle left sidebar", keys: ["ctrl+b"] },
    { id: "sidebar.right.toggle", title: "Toggle right sidebar", keys: ["ctrl+alt+b"] },
    { id: "focus.next", title: "Focus next region", keys: ["f6"] },
    { id: "focus.previous", title: "Focus previous region", keys: ["shift+f6"] },
    { id: "session.new", title: "New session", keys: ["ctrl+n", "alt+shift+n"], slash: ["new"] },
    { id: "center.open", title: "Notification center", keys: [keys.center], slash: ["inbox"] },
    { id: "toast.focus", title: "Focus the newest notification", keys: ["alt+j"] },
    { id: "find.open", title: "Find in conversation", keys: [keys.find], slash: ["find"] },
    { id: "session.switch", title: "Switch session", keys: ["ctrl+o"], slash: ["resume"] },
    // Ctrl+, needs enhanced key reporting; Ctrl+S also reaches tmux, Terminal.app and phone SSH.
    { id: "settings.open", title: "Settings", keys: ["ctrl+,", "ctrl+s"], slash: ["settings"] },
    { id: "tool.expandLast", title: "Expand last tool card", keys: ["ctrl+e", "alt+shift+c"] },
    { id: "todos.toggle", title: "Collapse or expand the todo list", keys: ["alt+t"] },
    {
      id: "todos.togglePhase",
      title: "Collapse or expand the current todo phase",
      keys: ["alt+shift+t"],
    },
    {
      id: "transcript.jumpTail",
      title: "Jump to live tail",
      keys: ["ctrl+end"],
    },
    { id: "transcript.previousTurn", title: "Previous turn", keys: ["ctrl+pageup"] },
    { id: "transcript.nextTurn", title: "Next turn", keys: ["ctrl+pagedown"] },
    { id: "agents.open", title: "Open a subagent", keys: [keys.agents], slash: ["agents"] },
    { id: "agents.close", title: "Close the subagent view", palette: false },
    { id: "agents.stop", title: "Stop a subagent", keys: [keys.agentsStop] },
    { id: "subagents.steer", title: "Steer a subagent directly", palette: false },
    { id: "jobs.open", title: "Open a background job", slash: ["jobs"] },
    { id: "jobs.close", title: "Close the job view", palette: false },
    { id: "focus.toggle", title: "Focus mode", keys: [keys.focus], slash: ["focus"] },
    { id: "toast.show", title: "Show a toast", palette: false },
    { id: "jobs.cancel", title: "Cancel a background job", slash: ["canceljob"] },
    { id: "model.pick", title: "Choose model", slash: ["model"] },
    { id: "model.preset", title: "Switch model preset" },
    { id: "model.cycle", title: "Next model", keys: ["alt+m"] },
    { id: "model.cycleBack", title: "Previous model", keys: ["alt+shift+m"] },
    { id: "model.effort", title: "Reasoning effort", slash: ["effort", "think"] },
    { id: "app.redraw", title: "Redraw screen", keys: ["ctrl+l"] },
    {
      id: "app.reconnect",
      title: "Reconnect now",
      // Not with Alt: an old terminal drops Shift there, and every plain Alt letter means something.
      keys: ["f8"],
      slash: ["reconnect"],
      applies: (context) => context.disconnected === true,
      notApplicable: "SyPi is connected to its runtime",
    },
    { id: APP_SUSPEND, title: "Suspend", keys: bound(keys.suspend) },
    { id: "message.retryLast", title: "Retry last request", keys: ["alt+r"] },
    { id: "model.effortCycle", title: "Next reasoning effort" },
    { id: "model.role.pick", title: "Choose model for a role", palette: false },
    { id: "model.levels", title: "Reasoning levels", palette: false },
    { id: "provider.login", title: "Sign in to a provider", slash: ["login"] },
    { id: "session.logout", title: "Sign out", slash: ["logout"] },
    { id: "clipboard.copyLast", title: "Copy last reply", slash: ["copy"] },
    { id: "clipboard.copyCode", title: "Copy last code block" },
    { id: "clipboard.copyPrompt", title: "Copy last prompt" },
    { id: "grants.open", title: "Permissions", slash: ["permissions"] },
    { id: "mcp.open", title: "MCP servers", slash: ["mcp"] },
    { id: "bug.report", title: "Report a bug", slash: ["bug"] },
    { id: "status.open", title: "Status", slash: ["status"] },
    { id: "profile.pick", title: "Choose profile", slash: ["profile"] },
    { id: "workspace.cd", title: "Change working directory", slash: ["cd", "move"] },
    { id: "session.side", title: "Side question", slash: ["side", "btw"] },
    { id: "session.compact", title: "Compact context", slash: ["compact"] },
    { id: "session.clear", title: "Clear context", slash: ["clear"] },
    { id: "session.rename", title: "Rename session", slash: ["rename"] },
    { id: "context.open", title: "Context viewer", slash: ["context"] },
    { id: "session.fork", title: "Fork session", slash: ["fork"] },
    { id: "session.fork.pick", title: "Fork from a message", slash: ["fork-from"] },
    { id: "session.tree", title: "Session tree", slash: ["tree"] },
    { id: "session.branch.previous", title: "Previous branch" },
    { id: "session.branch.next", title: "Next branch" },
    {
      id: "session.fork.summary",
      title: "Summarize the branch left behind",
      slash: ["fork-summary"],
    },
    {
      id: "prompt.history.search",
      title: "Search prompt history",
      keys: ["ctrl+r"],
      slash: ["recall"],
    },
    {
      id: "message.edit.last",
      title: "Edit last message",
      keys: ["alt+shift+e"],
      slash: ["edit"],
    },
    { id: "composer.editDraft", title: "Edit draft in editor", keys: bound(keys.editDraft) },
    { id: "goal.toggle", title: "Pause or resume goal", keys: ["alt+shift+g"] },
    { id: "goal.complete", title: "Mark goal complete", keys: ["alt+shift+d"] },
    { id: "plan.toggle", title: "Toggle plan mode", keys: bound(keys.planToggle) },
    { id: "plan.fresh", title: "Continue the approved plan in a fresh session" },
    { id: "thinking.toggle", title: "Show or hide thinking", keys: bound(keys.thinkingToggle) },
    {
      id: "tools.activity.cycle",
      title: "Cycle tool activity",
      keys: bound(keys.toolActivity),
    },
    { id: "message.edit", title: "Edit a message", palette: false },
    { id: "message.edit.cancel", title: "Cancel editing", slash: ["cancel-edit"] },
    { id: "message.resend", title: "Resend edited message", palette: false },
    { id: "help.open", title: "Help", slash: ["help"] },
    {
      id: "cheatsheet.open",
      title: "Hotkeys",
      keys: [keys.cheatsheet],
      slash: ["keys"],
    },
    { id: "palette.clearRecents", title: "Clear palette recents", slash: ["clear-recents"] },
    {
      id: "contextmenu.open",
      title: "Open context menu",
      keys: [keys.contextMenu, keys.contextMenuAlt],
    },
    { id: "pins.open", title: "Pinned messages", slash: ["pins"] },
    { id: "home.focus", title: "Focus the home dashboard", keys: ["alt+h"], slash: ["home"] },
    { id: "projects.open", title: "Projects", keys: ["alt+p"], slash: ["projects", "p", "open"] },
    { id: "extensions.open", title: "Plugins", slash: ["plugins"] },
    ...presetMeta(keys),
  ];
}

const unavailable = (title: string): ActionResult => ({
  ok: false,
  reason: `${title} is not available yet`,
});

const placeholders = new WeakSet<ActionHandler>();

/** A declared action no feature has given a handler to yet. */
export const unprovided = (action: ActionSpec): boolean => placeholders.has(action.run);

export function registerDefaultActions(registry: ActionRegistry, deps: ActionDeps): void {
  const { store, catalog } = deps;
  const select = (id: string): void => {
    if (catalog.get(id) === undefined) throw new Error(`unknown theme: ${id}`);
    store.set((state) => ({ ...state, themeId: id }));
  };
  const handlers: Record<string, ActionHandler> = {
    "theme.set"(id) {
      if (id === undefined) throw new Error("theme.set needs a theme id");
      select(id);
    },
    [KEYED_ACTIONS.themeNext]() {
      const ids = catalog.themes.map((theme) => theme.id);
      const at = ids.indexOf(store.get().themeId);
      const next = ids[(at + 1) % ids.length];
      if (next !== undefined) select(next);
    },
    [KEYED_ACTIONS.quit]: deps.exit,
    [KEYED_ACTIONS.exit]: deps.exit,
    ...deps.handlers,
  };
  for (const meta of defaultMeta(deps.keys ?? defaultConfig("").keys)) {
    const handler = handlers[meta.id];
    if (handler !== undefined) {
      registry.register({ ...meta, run: handler });
      continue;
    }
    const run = (): ActionResult => unavailable(registry.title(meta));
    placeholders.add(run);
    registry.register({ ...meta, run });
  }
}

export function defaultCatalog(
  config: SypiConfig,
  overrides: ActionOverrides = config.actions,
): ActionCatalog {
  return buildCatalog(defaultMeta(config.keys), overrides);
}

/** `defaultCatalog` plus the actions bundled packages add. */
export function shippedCatalog(
  config: SypiConfig,
  overrides: ActionOverrides = config.actions,
): ActionCatalog {
  const bundled = withKeySettings(bundledActions(config.keys), shipped);
  return buildCatalog([...defaultMeta(config.keys), ...bundled], overrides);
}

type KeyBinding = { id: string; title: string; keys: readonly string[] };
const bindingsOf = new WeakMap<SypiConfig, readonly KeyBinding[]>();

/**
 * Bound actions not scoped to one region (session keys are global). Asked several times per start,
 * so the default overrides' answer is cached per config.
 */
export function keyBindings(
  config: SypiConfig,
  overrides: ActionOverrides = config.actions,
): readonly KeyBinding[] {
  const kept = overrides === config.actions ? bindingsOf.get(config) : undefined;
  if (kept !== undefined) return kept;
  const bindings = shippedCatalog(config, overrides)
    .actions.filter(
      (a) => a.keys.length > 0 && (a.keyScope === undefined || a.keyScope === "session"),
    )
    .map((a) => ({ id: a.id, title: a.title, keys: a.keys }));
  if (overrides === config.actions) bindingsOf.set(config, bindings);
  return bindings;
}
