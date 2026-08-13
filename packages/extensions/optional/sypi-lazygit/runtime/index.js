import xterm from "@xterm/headless";
import { modalOverlayOptions } from "@synthryn/sypi-coding-agent/extension-api";
const LAZYGIT_COMMAND = "lazygit";
const LEGACY_SLASH_COMMAND = "git";
const LAZYGIT_MODAL_COLUMNS = 90;
const LAZYGIT_MODAL_ROWS = 30;
const HeadlessTerminal = xterm.Terminal;
/*
 * The host decodes pointer reports in screen coordinates. A PTY application
 * inside a centered overlay still expects coordinates relative to its own
 * terminal, so preserve the SGR report while rebasing its row and column.
 */
function pointerData(event, viewport) {
  const column = event.column - viewport.screenColumn;
  const row = event.row - viewport.screenRow;
  if (column < 0 || row < 0 || column >= viewport.columns || row >= viewport.rows) {
    return undefined;
  }
  const suffix = event.action === "release" ? "m" : "M";
  return `\u001b[<${event.rawButton};${column + 1};${row + 1}${suffix}`;
}
function inputData(event, viewport) {
  return event.type === "key" ? event.data : pointerData(event, viewport);
}
function modalViewport(terminalColumns, terminalRows, columns, rows) {
  return {
    columns,
    rows,
    screenColumn: Math.max(0, Math.floor((terminalColumns - columns) / 2)),
    screenRow: Math.max(0, Math.floor((terminalRows - rows) / 2)),
  };
}
/*
 * Lazygit needs more room than a picker, but a fixed cap keeps it reading as a
 * modal on large terminals. Overlay layout clamps these dimensions to the
 * viewport, including narrow terminals, without entering fullscreen mode.
 */
function lazygitOverlayOptions() {
  return {
    ...modalOverlayOptions("normal"),
    width: LAZYGIT_MODAL_COLUMNS,
    maxHeight: LAZYGIT_MODAL_ROWS,
    pointerPolicy: "full",
  };
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function isPtyModule(value) {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "spawn") === "function";
}
function environment() {
  return { ...process.env, TERM: "xterm-256color" };
}
function colorSequence(mode, cell) {
  const prefix = mode === "foreground" ? 38 : 48;
  const isRgb = mode === "foreground" ? cell.isFgRGB() : cell.isBgRGB();
  const isPalette = mode === "foreground" ? cell.isFgPalette() : cell.isBgPalette();
  const color = mode === "foreground" ? cell.getFgColor() : cell.getBgColor();
  if (isRgb) {
    const red = (color >> 16) & 0xff;
    const green = (color >> 8) & 0xff;
    const blue = color & 0xff;
    return `\u001b[${prefix};2;${red};${green};${blue}m`;
  }
  if (isPalette) return `\u001b[${prefix};5;${color}m`;
  return "";
}
function cellStyle(cell) {
  if (cell.isAttributeDefault()) return "";
  const styles = [];
  if (cell.isBold()) styles.push("1");
  if (cell.isDim()) styles.push("2");
  if (cell.isItalic()) styles.push("3");
  if (cell.isUnderline()) styles.push("4");
  if (cell.isBlink()) styles.push("5");
  if (cell.isInverse()) styles.push("7");
  if (cell.isInvisible()) styles.push("8");
  if (cell.isStrikethrough()) styles.push("9");
  if (cell.isOverline()) styles.push("53");
  const foreground = colorSequence("foreground", cell);
  const background = colorSequence("background", cell);
  const attributes = styles.length > 0 ? `\u001b[${styles.join(";")}m` : "";
  return `${attributes}${foreground}${background}`;
}
function renderTerminal(terminal) {
  const buffer = terminal.buffer.active;
  const cell = buffer.getNullCell();
  const lines = [];
  for (let row = 0; row < terminal.rows; row += 1) {
    const line = buffer.getLine(buffer.viewportY + row);
    if (line === undefined) {
      lines.push("");
      continue;
    }
    let output = "";
    let style = "";
    for (let column = 0; column < terminal.cols; column += 1) {
      const current = line.getCell(column, cell);
      if (current === undefined) {
        output += " ";
        continue;
      }
      const nextStyle = cellStyle(current);
      if (nextStyle !== style) {
        output += nextStyle === "" ? "\u001b[0m" : nextStyle;
        style = nextStyle;
      }
      const chars = current.getChars();
      output += chars === "" && current.getWidth() > 0 ? " " : chars;
    }
    lines.push(`${output}\u001b[0m`);
  }
  return lines;
}
async function loadPtySpawn() {
  let loaded;
  try {
    loaded = await import("node-pty");
  } catch (error) {
    throw new Error(`node-pty is unavailable: ${errorMessage(error)}`, { cause: error });
  }
  const moduleValue =
    typeof loaded === "object" && loaded !== null && "default" in loaded
      ? Reflect.get(loaded, "default")
      : loaded;
  if (!isPtyModule(moduleValue)) {
    throw new Error("node-pty is unavailable: the native module did not expose spawn");
  }
  return (command, args, options) => moduleValue.spawn(command, [...args], options);
}
/** Check PATH without starting the interactive child process. */
export async function isLazygitInstalled(api, cwd) {
  try {
    const result = await api.exec(LAZYGIT_COMMAND, ["--version"], { cwd, timeout: 2000 });
    return result.code === 0;
  } catch {
    return false;
  }
}
/** Run lazygit in a real pseudo-terminal without taking SyPi's stdin. */
export async function runLazygit(cwd, options = {}) {
  const command = options.command ?? LAZYGIT_COMMAND;
  const args = options.args ?? [];
  let spawnPty;
  try {
    spawnPty = options.ptySpawn ?? (await loadPtySpawn());
  } catch (error) {
    return { kind: "error", message: errorMessage(error) };
  }
  return new Promise((resolve) => {
    let settled = false;
    let pty;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      pty = spawnPty(command, args, {
        name: "xterm-256color",
        cols: Math.max(1, options.columns ?? 80),
        rows: Math.max(1, options.rows ?? 24),
        cwd,
        env: environment(),
      });
      pty.onData((data) => {
        if (settled) return;
        try {
          options.onData?.(data);
        } catch (error) {
          finish({ kind: "error", message: errorMessage(error) });
          pty?.kill("SIGTERM");
        }
      });
      pty.onExit((event) => {
        finish({
          kind: "exit",
          code: event.exitCode >= 0 ? event.exitCode : null,
          signal: event.signal ?? null,
        });
      });
      options.onPty?.(pty);
    } catch (error) {
      try {
        pty?.kill("SIGTERM");
      } catch (killError) {
        finish({ kind: "error", message: `${errorMessage(error)}; ${errorMessage(killError)}` });
        return;
      }
      finish({ kind: "error", message: errorMessage(error) });
    }
  });
}
/** Keep SyPi alive while a PTY-backed lazygit surface owns a centered overlay. */
export function openLazygit(ctx, options = {}) {
  return ctx.ui.custom(
    async (tui, _theme, _keybindings, done) => {
      let viewport = modalViewport(
        tui.terminal.columns,
        tui.terminal.rows,
        Math.max(1, tui.terminal.columns),
        Math.max(1, tui.terminal.rows),
      );
      const terminal = new HeadlessTerminal({
        allowProposedApi: true,
        cols: viewport.columns,
        rows: viewport.rows,
        scrollback: 0,
      });
      let pty;
      let pendingInput = "";
      let launchScheduled = false;
      let finished = false;
      let childExited = false;
      let lastColumns = 0;
      let lastRows = 0;
      const finish = (result) => {
        if (finished) return;
        finished = true;
        childExited = result.kind === "exit";
        done(result);
      };
      const resizePty = (rawColumns, rawRows) => {
        const columns = Math.max(1, Math.floor(rawColumns));
        const rows = Math.max(1, Math.floor(rawRows));
        viewport = modalViewport(tui.terminal.columns, tui.terminal.rows, columns, rows);
        if (columns === lastColumns && rows === lastRows) return;
        if (columns !== terminal.cols || rows !== terminal.rows) terminal.resize(columns, rows);
        if (pty === undefined) {
          lastColumns = columns;
          lastRows = rows;
          return;
        }
        try {
          pty.resize(columns, rows);
          lastColumns = columns;
          lastRows = rows;
        } catch (error) {
          finish({ kind: "error", message: `could not resize lazygit: ${errorMessage(error)}` });
        }
      };
      const start = () => {
        if (finished) return;
        void runLazygit(ctx.cwd, {
          ...options,
          columns: viewport.columns,
          rows: viewport.rows,
          onPty: (spawned) => {
            pty = spawned;
            options.onPty?.(spawned);
            if (pendingInput !== "") {
              spawned.write(pendingInput);
              pendingInput = "";
            }
          },
          onData: (data) => {
            if (finished) return;
            try {
              terminal.write(data, () => tui.requestRender());
            } catch (error) {
              finish({
                kind: "error",
                message: `could not render lazygit: ${errorMessage(error)}`,
              });
            }
          },
        }).then(finish, (error) => finish({ kind: "error", message: errorMessage(error) }));
      };
      const surface = {
        inputLayer: {
          pointerPolicy: "full",
          directPointer: true,
          handleInput: (event) => {
            if (finished) return;
            const data = inputData(event, viewport);
            if (data === undefined) return;
            if (pty === undefined) {
              pendingInput += data;
              return;
            }
            try {
              pty.write(data);
            } catch (error) {
              finish({
                kind: "error",
                message: `could not send input to lazygit: ${errorMessage(error)}`,
              });
            }
          },
        },
        render: (width) => {
          resizePty(width, terminal.rows);
          if (!launchScheduled) {
            launchScheduled = true;
            queueMicrotask(start);
          }
          return renderTerminal(terminal);
        },
        renderViewport: (width, rows) => {
          resizePty(width, rows);
          if (!launchScheduled) {
            launchScheduled = true;
            queueMicrotask(start);
          }
          return renderTerminal(terminal);
        },
        invalidate: () => undefined,
        dispose: () => {
          const runningPty = childExited ? undefined : pty;
          finished = true;
          try {
            runningPty?.kill(process.platform === "win32" ? undefined : "SIGTERM");
          } finally {
            terminal.dispose();
          }
        },
      };
      return surface;
    },
    { overlay: true, overlayOptions: lazygitOverlayOptions },
  );
}
function reportResult(ctx, result) {
  if (result === undefined || (result.kind === "exit" && result.code === 0)) return;
  if (result.kind === "error") {
    ctx.ui.notify(`lazygit: could not launch lazygit — ${result.message}`, "error");
    return;
  }
  const status =
    result.signal !== null
      ? `signal ${result.signal}`
      : result.code === null
        ? "without an exit code"
        : `exit code ${result.code}`;
  ctx.ui.notify(`lazygit: lazygit exited with ${status}`, "warning");
}
export function registerLazygit(api, dependencies = {}) {
  const checkInstalled = dependencies.isInstalled ?? ((cwd) => isLazygitInstalled(api, cwd));
  const open = dependencies.open ?? openLazygit;
  const command = {
    description: "Open lazygit for the current project",
    handler: async (args, ctx) => {
      if (args.trim() !== "") {
        ctx.ui.notify("lazygit: usage /lazygit", "warning");
        return;
      }
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        ctx.ui.notify("lazygit: /lazygit requires an interactive terminal", "warning");
        return;
      }
      if (!(await checkInstalled(ctx.cwd))) {
        ctx.ui.notify(
          "lazygit: lazygit is not installed or not on PATH — install lazygit, then run /lazygit again",
          "warning",
        );
        return;
      }
      try {
        reportResult(ctx, await open(ctx));
      } catch (error) {
        ctx.ui.notify(`lazygit: ${errorMessage(error)}`, "error");
      }
    },
  };
  api.registerCommand(LAZYGIT_COMMAND, command);
  api.registerCommand(LEGACY_SLASH_COMMAND, { ...command, hidden: true });
}
export default function lazygit(api) {
  registerLazygit(api);
}
