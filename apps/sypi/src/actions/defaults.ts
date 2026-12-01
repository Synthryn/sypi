import { defaultConfig, type SypiConfig } from "../config/schema.ts";
import type { AppStore } from "../state/app-state.ts";
import type { ThemeCatalog } from "../theme/registry.ts";
import { buildCatalog, type ActionCatalog, type ActionOverrides } from "./catalog.ts";
import { bundledActions } from "../client-extensions/modules.ts";
import { tabActionMeta, TAB_PARITY } from "../features/session-tabs/actions.ts";
import { presetMeta } from "./preset-meta.ts";
import type { ActionMeta, ActionRegistry, ActionResult } from "./registry.ts";

export interface ActionDeps {
  readonly store: AppStore;
  readonly catalog: ThemeCatalog;
  readonly exit: () => void;
  /** The user's key settings; the shipped defaults when omitted. */
  readonly keys?: SypiConfig["keys"];
  /** Behaviour supplied by the runtime wiring (`session.send`, `run.stop`...); the rest stay as shipped. */
  readonly handlers?: Readonly<Record<string, ActionHandler>>;
  /** The late features' installation, once started: a declared action without a handler waits for it. */
  readonly ready?: () => Promise<void> | undefined;
}

export type ActionHandler = (
  argument?: string,
) => ActionResult | void | Promise<ActionResult | void>;

/** The ids of the shipped actions that have a default key, keyed by their `keys` setting. */
const KEYED_ACTIONS = { themeNext: "theme.next", quit: "app.quit" } as const;

/** Parity exceptions: actions whose key route has no palette twin, with the reason. */
export const PARITY_EXCEPTIONS: Readonly<Record<string, string>> = {
  "session.send": "pointer route is the composer's Send button, which is not a palette entry",
  "composer.newline": "a typing key inside the composer; there is nothing to click",
  "transcript.jumpTail": "pointer route is the transcript's jump-to-live pill",
  "approval.scrollUp": "pointer route is the mouse wheel over the approval panel",
  "approval.scrollDown": "pointer route is the mouse wheel over the approval panel",
  "approval.pageUp": "pointer route is the mouse wheel over the approval panel",
  "approval.pageDown": "pointer route is the mouse wheel over the approval panel",
  ...TAB_PARITY,
};

/** Every shipped action without its behaviour: titles, default chords, slash names. */
export function defaultMeta(keys: SypiConfig["keys"]): ActionMeta[] {
  return [
    { id: KEYED_ACTIONS.themeNext, title: "Next theme", keys: [keys.themeNext] },
    { id: "theme.set", title: "Switch theme", slash: ["theme"] },
    { id: KEYED_ACTIONS.quit, title: "Quit", keys: [keys.quit], slash: ["quit"] },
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
    },
    {
      id: "approval.allowOnce",
      title: "Approval: allow once",
      keys: ["alt+o"],
      keyScope: "session",
    },
    {
      id: "approval.allowSession",
      title: "Approval: allow for this session",
      keys: ["alt+y"],
      keyScope: "session",
    },
    {
      id: "approval.allowAlways",
      title: "Approval: always allow",
      keys: ["ctrl+g"],
      keyScope: "session",
    },
    { id: "approval.deny", title: "Approval: deny", keys: ["ctrl+x"], keyScope: "session" },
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
    },
    {
      id: "palette.open",
      title: "Command palette",
      keys: ["ctrl+shift+p", "super+shift+p", "ctrl+p"],
    },
    { id: "sidebar.left.toggle", title: "Toggle left sidebar", keys: ["ctrl+b"] },
    { id: "sidebar.right.toggle", title: "Toggle right sidebar", keys: ["ctrl+alt+b"] },
    { id: "focus.next", title: "Focus next region", keys: ["f6"] },
    { id: "focus.previous", title: "Focus previous region", keys: ["shift+f6"] },
    { id: "session.new", title: "New session", keys: ["ctrl+n"], slash: ["new"] },
    { id: "center.open", title: "Notification center", keys: [keys.center], slash: ["inbox"] },
    { id: "find.open", title: "Find in conversation", keys: [keys.find], slash: ["find"] },
    { id: "session.switch", title: "Switch session", keys: ["ctrl+o"], slash: ["resume"] },
    { id: "settings.open", title: "Settings", keys: ["ctrl+,"], slash: ["settings"] },
    { id: "tool.expandLast", title: "Expand last tool card", keys: ["ctrl+e"] },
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
    { id: "jobs.open", title: "Open a background job", slash: ["jobs"] },
    { id: "jobs.close", title: "Close the job view", palette: false },
    { id: "zen.toggle", title: "Zen mode", keys: [keys.zen], slash: ["zen"] },
    { id: "toast.show", title: "Show a toast", palette: false },
    { id: "jobs.cancel", title: "Cancel a background job", slash: ["canceljob"] },
    { id: "model.pick", title: "Choose model", slash: ["model"] },
    { id: "model.cycle", title: "Next model", keys: ["alt+m"] },
    { id: "model.cycleBack", title: "Previous model", keys: ["alt+shift+m"] },
    { id: "model.effort", title: "Reasoning effort", slash: ["effort", "think"] },
    { id: "model.role.pick", title: "Choose model for a role", palette: false },
    { id: "provider.login", title: "Sign in to a provider", slash: ["login"] },
    { id: "session.logout", title: "Sign out", slash: ["logout"] },
    { id: "clipboard.copyLast", title: "Copy last reply", slash: ["copy"] },
    { id: "grants.open", title: "Permissions", slash: ["permissions"] },
    { id: "mcp.open", title: "MCP servers", slash: ["mcp"] },
    { id: "bug.report", title: "Report a bug", slash: ["bug"] },
    { id: "status.open", title: "Status", slash: ["status"] },
    { id: "profile.pick", title: "Choose profile", slash: ["profile"] },
    { id: "workspace.cd", title: "Change working directory", slash: ["cd", "move"] },
    { id: "session.side", title: "Side question", slash: ["side", "btw"] },
    { id: "session.compact", title: "Compact context", slash: ["compact"] },
    { id: "session.fork", title: "Fork session", slash: ["fork"] },
    { id: "session.fork.pick", title: "Fork from a message", slash: ["fork-from"] },
    { id: "session.tree", title: "Session tree", slash: ["tree"] },
    {
      id: "prompt.history.search",
      title: "Search prompt history",
      keys: ["ctrl+r"],
      slash: ["recall"],
    },
    { id: "message.edit.last", title: "Edit last message", keys: ["alt+e"], slash: ["edit"] },
    { id: "message.edit", title: "Edit a message", palette: false },
    { id: "message.edit.cancel", title: "Cancel editing", slash: ["cancel-edit"] },
    { id: "message.resend", title: "Resend edited message", palette: false },
    { id: "help.open", title: "Help", slash: ["help"] },
    {
      id: "cheatsheet.open",
      title: "Keyboard shortcuts",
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
    { id: "extensions.open", title: "Extensions", slash: ["extensions"] },
    ...presetMeta(),
    ...tabActionMeta(),
  ];
}

const unavailable = (title: string): ActionResult => ({
  ok: false,
  reason: `${title} is not available yet`,
});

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
    ...deps.handlers,
  };
  for (const meta of defaultMeta(deps.keys ?? defaultConfig("").keys)) {
    const handler = handlers[meta.id];
    if (handler !== undefined) {
      registry.register({ ...meta, run: handler });
      continue;
    }
    // A command typed before the late features install waits for them, then runs: it never falls through to the model.
    const waiting: ActionHandler = async (argument) => {
      await deps.ready?.()?.catch(() => undefined);
      const now = registry.get(meta.id);
      return now === undefined || now.run === waiting
        ? unavailable(meta.title)
        : now.run(argument, undefined);
    };
    registry.register({
      ...meta,
      run: deps.ready === undefined ? () => unavailable(meta.title) : waiting,
    });
  }
}

/** The settled catalog of shipped actions under the user's key settings and overrides. */
export function defaultCatalog(
  config: SypiConfig,
  overrides: ActionOverrides = config.actions,
): ActionCatalog {
  return buildCatalog(defaultMeta(config.keys), overrides);
}

/** Every shipped action, those the bundled packages add included, under the user's key settings and overrides. */
export function shippedCatalog(
  config: SypiConfig,
  overrides: ActionOverrides = config.actions,
): ActionCatalog {
  return buildCatalog([...defaultMeta(config.keys), ...bundledActions(config.keys)], overrides);
}

type KeyBinding = { id: string; title: string; keys: readonly string[] };
const bindingsOf = new WeakMap<SypiConfig, readonly KeyBinding[]>();

/**
 * The global keymap entries: every bound action whose chords are not scoped to one region
 * (session-wide keys are global). A start asks for them several times with one config object
 * (launch check, keymap, mount, each render), so the default overrides' answer is kept per config.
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
