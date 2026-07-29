/**
 * sypi-core/multiplexer — which terminal multiplexer hosts this process, read
 * purely from the environment each one injects into its panes. Detection
 * never touches the filesystem or spawns anything: an empty environment means
 * no multiplexer, and nothing else changes.
 */

/** A multiplexer this project knows how to detect. */
export type MultiplexerId = "cmux" | "herdr" | "tmux";

/**
 * How a detected multiplexer can be driven from inside one of its panes.
 * `socket` carries the path the multiplexer advertised — reported as given,
 * never probed — and the client command that speaks to it.
 */
export type MultiplexerControl =
  | { readonly kind: "socket"; readonly socketPath: string; readonly client: string }
  | { readonly kind: "none" };

export interface DetectedMultiplexer {
  readonly id: MultiplexerId;
  /** Id of the pane hosting this process, when the multiplexer exports one. */
  readonly paneId?: string;
  readonly control: MultiplexerControl;
}

type Env = Readonly<Record<string, string | undefined>>;

/** An unset and an empty variable mean the same thing: not inside. */
function nonEmpty(env: Env, key: string): string | undefined {
  const value = env[key];
  return value !== undefined && value !== "" ? value : undefined;
}

/**
 * `$TMUX` is `<socket-path>,<server-pid>,<session-id>`. The path may itself
 * contain commas, so the two trailing fields anchor the parse; a session id
 * may carry tmux's `$` prefix.
 */
function tmuxSocketOf(tmux: string): string | undefined {
  return /^(.+),\d+,\$?\d+$/.exec(tmux)?.[1];
}

function detectTmux(env: Env): DetectedMultiplexer | undefined {
  const tmux = nonEmpty(env, "TMUX");
  if (tmux === undefined) return undefined;
  const socketPath = tmuxSocketOf(tmux);
  const paneId = nonEmpty(env, "TMUX_PANE");
  return {
    id: "tmux",
    ...(paneId !== undefined ? { paneId } : {}),
    control:
      socketPath !== undefined ? { kind: "socket", socketPath, client: "tmux" } : { kind: "none" },
  };
}

/**
 * herdr injects `HERDR_ENV=1`, `HERDR_SOCKET_PATH`, and pane coordinates into
 * every managed pane process. Its socket speaks JSON, but `HERDR_BIN_PATH`
 * names a client that hides the Unix/Windows socket-transport difference, so
 * it is the client of record when present.
 */
function detectHerdr(env: Env): DetectedMultiplexer | undefined {
  const socketPath = nonEmpty(env, "HERDR_SOCKET_PATH");
  if (nonEmpty(env, "HERDR_ENV") === undefined && socketPath === undefined) return undefined;
  const paneId = nonEmpty(env, "HERDR_PANE_ID");
  return {
    id: "herdr",
    ...(paneId !== undefined ? { paneId } : {}),
    control:
      socketPath !== undefined
        ? { kind: "socket", socketPath, client: nonEmpty(env, "HERDR_BIN_PATH") ?? "herdr" }
        : { kind: "none" },
  };
}

/** cmux marks its panes with a workspace id and publishes no control socket. */
function detectCmux(env: Env): DetectedMultiplexer | undefined {
  if (nonEmpty(env, "CMUX_WORKSPACE_ID") === undefined) return undefined;
  return { id: "cmux", control: { kind: "none" } };
}

const DETECTORS: ReadonlyArray<(env: Env) => DetectedMultiplexer | undefined> = [
  detectHerdr,
  detectTmux,
  detectCmux,
];

/**
 * Every multiplexer whose environment markers are present. Nesting order is
 * not recoverable from the environment — every layer's variables reach the
 * innermost process — so the order is fixed: richest control surface first.
 */
export function detectMultiplexers(env: Env = process.env): DetectedMultiplexer[] {
  const found: DetectedMultiplexer[] = [];
  for (const detect of DETECTORS) {
    const hit = detect(env);
    if (hit !== undefined) found.push(hit);
  }
  return found;
}

/** The multiplexer to drive when several are present; undefined outside any. */
export function activeMultiplexer(env: Env = process.env): DetectedMultiplexer | undefined {
  return detectMultiplexers(env)[0];
}
