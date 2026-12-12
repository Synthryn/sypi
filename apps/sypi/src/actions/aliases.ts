/**
 * The other names people already type for a command, keyed by its canonical slash name: leaving
 * (`/exit`), starting over (`/reset`), config (`/config`), cost (`/cost`) and so on. They apply to
 * any action whose canonical name is a key here, core or package, and only where no action
 * declares the same name itself, so an alias never takes a name from a real command.
 * `actions.commands` adds or renames per action on top of this.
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
