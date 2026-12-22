/**
 * Familiar extra names, keyed by canonical slash name. An alias never takes a name some action
 * declares; `actions.commands` adds more per action.
 */
export const COMMAND_ALIASES: Readonly<Record<string, readonly string[]>> = {
  quit: ["exit", "q"],
  new: ["reset"],
  help: ["?", "h"],
  model: ["m", "models"],
  resume: ["continue", "sessions", "session"],
  compact: ["summarize", "condense"],
  settings: ["config", "preferences", "prefs", "options"],
  usage: ["cost", "tokens"],
  stats: ["statistics"],
  login: ["signin", "auth", "providers"],
  logout: ["signout"],
  copy: ["yank"],
  permissions: ["grants", "perms", "tools"],
  bug: ["feedback"],
  stop: ["abort", "interrupt"],
  fork: ["branch"],
  find: ["search"],
  keys: ["hotkeys", "shortcuts", "keybindings"],
  profile: ["profiles"],
  jobs: ["background", "bg"],
  cd: ["chdir"],
  changes: ["diff"],
  rewind: ["restore"],
  plugins: ["extensions", "marketplace"],
  goal: ["objective"],
};
