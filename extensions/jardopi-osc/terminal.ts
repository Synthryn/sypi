/**
 * jardopi-osc/terminal — capability-detect the host terminal from the environment.
 *
 * Support for OSC 8 (hyperlinks), OSC 133 (shell-integration marks) and OSC 9;4
 * (taskbar progress) is uneven across emulators, so each is gated on its own
 * conservative allowlist keyed off `TERM` / `TERM_PROGRAM` / emulator-specific
 * env markers. The detection is a pure function of an env snapshot plus whether
 * stdout is a TTY — no globals, no I/O — so every branch is unit-testable.
 *
 * Fail-safe posture: a non-TTY stream, `TERM=dumb`, or the `JARDOPI_OSC=off`
 * kill switch turns everything off. An unrecognized terminal also gets nothing —
 * we would rather miss a capable terminal than corrupt an incapable one with
 * bytes it renders as visible garbage.
 */

/** Which OSC families the detected terminal is trusted to understand. */
export interface TerminalCaps {
  /** OSC 8 clickable hyperlinks. */
  hyperlinks: boolean;
  /** OSC 133 prompt/output/finished scrollback marks. */
  marks: boolean;
  /** OSC 9;4 dock/taskbar/tab progress. */
  progress: boolean;
}

/** All-off — the answer for a non-TTY, `TERM=dumb`, or the kill switch. */
const NONE: TerminalCaps = { hyperlinks: false, marks: false, progress: false };

/** A read-only environment snapshot (shape of `process.env`). */
export type Env = Readonly<Record<string, string | undefined>>;

function has(env: Env, key: string): boolean {
  const value = env[key];
  return value !== undefined && value !== "";
}

/**
 * Detect the terminal's OSC capabilities. `isTTY` should be
 * `process.stdout.isTTY === true`; when false, nothing is emitted regardless of
 * the terminal, since the stream is redirected/piped (a file, a subagent
 * channel) where control bytes are corruption, not polish.
 */
export function detectTerminal(env: Env, isTTY: boolean): TerminalCaps {
  if (!isTTY) return NONE;
  if ((env["JARDOPI_OSC"] ?? "").toLowerCase() === "off") return NONE;
  const term = (env["TERM"] ?? "").toLowerCase();
  if (term === "" || term === "dumb") return NONE;
  const program = env["TERM_PROGRAM"] ?? "";

  // Per-emulator identity probes. Apple Terminal (TERM_PROGRAM=Apple_Terminal)
  // is deliberately absent: it implements none of these three, so leaving it
  // unmatched is exactly the conservative default we want.
  const iterm = program === "iTerm.app";
  const vscode = program === "vscode";
  const wezterm = program === "WezTerm" || has(env, "WEZTERM_PANE");
  const ghostty = program === "ghostty" || has(env, "GHOSTTY_RESOURCES_DIR");
  const kitty = term === "xterm-kitty" || has(env, "KITTY_WINDOW_ID");
  const windowsTerminal = has(env, "WT_SESSION");
  const conemu = env["ConEmuANSI"] === "ON" || has(env, "ConEmuPID");
  const vte = has(env, "VTE_VERSION");
  const konsole = has(env, "KONSOLE_VERSION");
  const alacritty = has(env, "ALACRITTY_WINDOW_ID") || term.includes("alacritty");
  const foot = term.includes("foot");
  const hyper = program === "Hyper";
  const tabby = program === "Tabby";

  // OSC 8 hyperlinks — broadly supported by modern emulators. Apple Terminal is
  // the notable holdout, so it is never included (its markers set nothing here).
  const hyperlinks =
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
    tabby;

  // OSC 133 shell-integration marks — the emulators that expose scrollback
  // command navigation.
  const marks = iterm || vscode || wezterm || ghostty || kitty || windowsTerminal || vte || foot;

  // OSC 9;4 taskbar progress — narrower: the ConEmu-origin lineage plus the
  // emulators that adopted it. iTerm2 and Apple Terminal do not implement it.
  const progress = windowsTerminal || conemu || wezterm || ghostty || kitty || foot;

  return { hyperlinks, marks, progress };
}
