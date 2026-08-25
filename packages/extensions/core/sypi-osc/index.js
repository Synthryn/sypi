import { isAbsolute, resolve, sep } from "node:path";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const OSC = `${ESC}]`;
const ST = `${ESC}${String.fromCharCode(0x5c)}`;
const NONE = Object.freeze({ hyperlinks: false, marks: false, progress: false });
const MAX_TEXT_CHARS = 262_144;
const CITATION_RE =
  /(?<![\w./:@-])((?:[\w.-]+\/)*[\w.-]+\.(?:tsx?|mts|cts|jsx?|mjs|cjs|json|mdx?|py|go|rs|java|rb|c|h|cc|cpp|hpp|cs|txt|toml|ya?ml|sh|bash|css|scss|less|html?|sql)):(\d{1,6})(?::\d{1,6})?/gi;

function has(env, key) {
  const value = env[key];
  return value !== undefined && value !== "";
}

export function detectTerminal(env, isTTY) {
  if (!isTTY || (env.SYPI_OSC ?? "").toLowerCase() === "off") return NONE;
  const term = (env.TERM ?? "").toLowerCase();
  if (term === "" || term === "dumb") return NONE;
  const program = env.TERM_PROGRAM ?? "";
  const iterm = program === "iTerm.app";
  const vscode = program === "vscode";
  const wezterm = program === "WezTerm" || has(env, "WEZTERM_PANE");
  const ghostty = program === "ghostty" || has(env, "GHOSTTY_RESOURCES_DIR");
  const kitty = term === "xterm-kitty" || has(env, "KITTY_WINDOW_ID");
  const windowsTerminal = has(env, "WT_SESSION");
  const conemu = env.ConEmuANSI === "ON" || has(env, "ConEmuPID");
  const vte = has(env, "VTE_VERSION");
  const konsole = has(env, "KONSOLE_VERSION");
  const alacritty = has(env, "ALACRITTY_WINDOW_ID") || term.includes("alacritty");
  const foot = term.includes("foot");
  const hyper = program === "Hyper";
  const tabby = program === "Tabby";
  return {
    hyperlinks:
      iterm ||
      vscode ||
      wezterm ||
      ghostty ||
      kitty ||
      windowsTerminal ||
      vte ||
      konsole ||
      alacritty ||
      foot ||
      hyper ||
      tabby,
    marks: iterm || vscode || wezterm || ghostty || kitty || windowsTerminal || vte || foot,
    progress: windowsTerminal || conemu || wezterm || ghostty || kitty || foot,
  };
}

export function hyperlink(uri, text) {
  return `${OSC}8;;${uri}${ST}${text}${OSC}8;;${ST}`;
}

export function promptMark() {
  return `${OSC}133;A${ST}`;
}

export function outputMark() {
  return `${OSC}133;C${ST}`;
}

export function commandFinishedMark(exitCode) {
  const code = Number.isInteger(exitCode) && exitCode >= 0 ? exitCode : 1;
  return `${OSC}133;D;${code}${ST}`;
}

export function progressIndeterminate() {
  return `${OSC}9;4;3;0${BEL}`;
}

export function progressClear() {
  return `${OSC}9;4;0;0${BEL}`;
}

function resolveInProject(path, cwd) {
  const root = resolve(cwd);
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
  return absolute === root || absolute.startsWith(root + sep) ? absolute : undefined;
}

export function linkifyCitations(text, cwd) {
  if (text.length > MAX_TEXT_CHARS || text.includes(ESC)) return text;
  return text.replace(CITATION_RE, (match, path) => {
    const absolute = resolveInProject(path, cwd);
    return absolute === undefined ? match : hyperlink(encodeURI(`file://${absolute}`), match);
  });
}

export function readOscConfig(ctx) {
  const raw = ctx.readScopedSettings("osc");
  const record = typeof raw === "object" && raw !== null ? raw : {};
  return {
    hyperlinks: record.hyperlinks === true,
    marks: record.marks === true,
    progress: record.progress === true,
  };
}

function interactive(ctx) {
  return ctx.hasUI === true && ctx.mode === "tui";
}

function failed(results) {
  return results.some(
    (result) => typeof result === "object" && result !== null && result.isError === true,
  );
}

export function createOscExtension(api, { write, caps, readConfig }) {
  if (caps.hyperlinks) {
    api.on("tool_result", (event, ctx) => {
      if (!interactive(ctx) || !readConfig(ctx).hyperlinks) return undefined;
      let changed = false;
      const content = event.content.map((item) => {
        if (item.type !== "text") return item;
        const linked = linkifyCitations(item.text, ctx.cwd);
        if (linked === item.text) return item;
        changed = true;
        return { ...item, text: linked };
      });
      return changed ? { content } : undefined;
    });
  }
  if (caps.marks) {
    api.on("turn_start", (_event, ctx) => {
      if (interactive(ctx) && readConfig(ctx).marks) write(promptMark() + outputMark());
    });
    api.on("turn_end", (event, ctx) => {
      if (interactive(ctx) && readConfig(ctx).marks)
        write(commandFinishedMark(failed(event.toolResults) ? 1 : 0));
    });
  }
  if (caps.progress) {
    api.on("agent_start", (_event, ctx) => {
      if (interactive(ctx) && readConfig(ctx).progress) write(progressIndeterminate());
    });
    const clear = (_event, ctx) => {
      if (interactive(ctx) && readConfig(ctx).progress) write(progressClear());
    };
    api.on("agent_end", clear);
    api.on("agent_settled", clear);
    api.on("session_shutdown", clear);
  }
}

function registerOscSettings(api) {
  if (typeof api.registerSettingsRow !== "function") return;
  const settings = () =>
    readOscConfig({ readScopedSettings: (name) => api.readRegistrationScopedSettings(name) });
  for (const [key, label, description] of [
    ["hyperlinks", "terminal hyperlinks", "turn citation paths into clickable terminal links"],
    ["marks", "shell command marks", "emit terminal prompt and command-complete markers"],
    ["progress", "terminal progress", "show native progress indicators while the agent works"],
  ]) {
    api.registerSettingsRow({
      id: `extension-osc-${key}`,
      tab: "integrations",
      group: "terminal OSC",
      label,
      description,
      currentValue: () => String(settings()[key]),
      values: ["false", "true"],
      change: (value, ctx) => {
        ctx.updateScopedSettings("osc", (current) => ({ ...current, [key]: value === "true" }));
      },
    });
  }
}

export default function osc(api) {
  registerOscSettings(api);
  createOscExtension(api, {
    write: (bytes) => process.stdout.write(bytes),
    caps: detectTerminal(process.env, process.stdout.isTTY === true),
    readConfig: readOscConfig,
  });
}
