import { basename } from "node:path";
import xterm, { type Terminal as HeadlessTerminalType } from "@xterm/headless";
import { type CancelClaim, type Component, type TUI, type TuiInputEvent } from "@synthryn/sypi-tui";
import {
  modalComponent,
  modalOverlayMaxHeight,
  modalOverlayOptions,
  mountOverlay,
  tuiComponent,
  visibleWidth,
  type ExtensionAPI,
  type ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";

const LAZYGIT_COMMAND = "lazygit";
const LAZYGIT_EMBEDDED_ARGS = ["--screen-mode", "normal"] as const;
// Shared framed overlays reserve these asymmetric insets around their body.
// Pointer reports remain screen-relative, so this geometry is load-bearing.
const MODAL_FRAME_COLUMNS = 6;
const MODAL_FRAME_ROWS = 4;
const MODAL_CONTENT_COLUMN = 4;
const MODAL_CONTENT_ROW = 2;
const LAZYGIT_MIN_ROWS = 16;
const LAZYGIT_FRAMED_MIN_TERMINAL_ROWS = 24;
const LAZYGIT_LEGENDS = [
  "click/scroll · 1–5 side panels · 0 diff · esc back · q quit · ? help",
  "click/scroll · 1–5 side · 0 diff · esc back · q quit",
  "1–5 panels · 0 diff · esc back · q quit",
  "esc back · q quit",
  "q quit",
] as const;
const LAZYGIT_BLOCKED_LEGENDS = ["esc close", "esc"] as const;
const HeadlessTerminal = xterm.Terminal;

type LazyGitPointerEvent = Extract<TuiInputEvent, { readonly type: "pointer" }>;

interface LazyGitViewport {
  readonly columns: number;
  readonly rows: number;
  readonly screenColumn: number;
  readonly screenRow: number;
}

/*
 * The host decodes pointer reports in screen coordinates. A PTY application
 * inside a centered overlay still expects coordinates relative to its own
 * terminal, so preserve the SGR report while rebasing its row and column.
 */
function pointerData(event: LazyGitPointerEvent, viewport: LazyGitViewport): string | undefined {
  const column = event.column - viewport.screenColumn;
  const row = event.row - viewport.screenRow;
  if (column < 0 || row < 0 || column >= viewport.columns || row >= viewport.rows) {
    return undefined;
  }
  const suffix = event.action === "release" ? "m" : "M";
  return `\u001b[<${event.rawButton};${column + 1};${row + 1}${suffix}`;
}

function inputData(event: TuiInputEvent, viewport: LazyGitViewport): string | undefined {
  return event.type === "key" ? event.data : pointerData(event, viewport);
}

function modalViewport(
  terminalColumns: number,
  terminalRows: number,
  columns: number,
  rows: number,
): LazyGitViewport {
  const modalColumns = columns + MODAL_FRAME_COLUMNS;
  const modalRows = rows + MODAL_FRAME_ROWS;
  return {
    columns,
    rows,
    screenColumn: Math.max(
      0,
      Math.floor((terminalColumns - modalColumns) / 2) + MODAL_CONTENT_COLUMN,
    ),
    screenRow: Math.max(0, Math.floor((terminalRows - modalRows) / 2) + MODAL_CONTENT_ROW),
  };
}

type LazyGitLayout = "blocked" | "fullscreen" | "framed";

function lazygitLayout(rows: number): LazyGitLayout {
  if (rows < LAZYGIT_MIN_ROWS) return "blocked";
  if (rows < LAZYGIT_FRAMED_MIN_TERMINAL_ROWS) return "fullscreen";
  return "framed";
}

function lazygitViewportRows(terminalRows: number): number {
  const rows = Math.max(1, Math.floor(terminalRows));
  const size = lazygitLayout(rows) === "framed" ? "large" : "fullscreen";
  const maxHeight = modalOverlayMaxHeight(size, rows);
  const modalRows =
    typeof maxHeight === "number"
      ? maxHeight
      : Math.floor((rows * Number.parseFloat(maxHeight)) / 100);
  return Math.max(1, modalRows - MODAL_FRAME_ROWS);
}

function lazygitLegend(width: number): string[] {
  const available = Math.max(0, Math.floor(width) - 2);
  return [LAZYGIT_LEGENDS.find((legend) => visibleWidth(legend) <= available) ?? ""];
}

function blockedLegend(width: number): string[] {
  const available = Math.max(0, Math.floor(width) - 2);
  return [LAZYGIT_BLOCKED_LEGENDS.find((legend) => visibleWidth(legend) <= available) ?? ""];
}

export type LazyGitResult =
  | {
      readonly kind: "exit";
      readonly code: number | null;
      readonly signal: NodeJS.Signals | number | null;
    }
  | { readonly kind: "error"; readonly message: string };

export interface LazyGitPty {
  onData(listener: (data: string) => void): void;
  onExit(listener: (event: { readonly exitCode: number; readonly signal?: number }) => void): void;
  write(data: string): void;
  resize(columns: number, rows: number): void;
  kill(signal?: string): void;
}

export interface LazyGitPtyOptions {
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export type LazyGitPtySpawn = (
  command: string,
  args: readonly string[],
  options: LazyGitPtyOptions,
) => LazyGitPty;

export interface LazyGitLaunchOptions {
  readonly args?: readonly string[];
  readonly command?: string;
  readonly columns?: number;
  readonly rows?: number;
  readonly onData?: (data: string) => void;
  readonly onPty?: (pty: LazyGitPty) => void;
  readonly ptySpawn?: LazyGitPtySpawn;
}

export interface LazyGitCommandDependencies {
  readonly isInstalled?: (cwd: string) => Promise<boolean>;
  readonly open?: (ctx: ExtensionCommandContext) => Promise<LazyGitResult | undefined>;
}

function resizePrompt(width: number, rows?: number): string[] {
  const minimum = `${LAZYGIT_MIN_ROWS}+ rows`;
  const message =
    width >= 18 ? ["terminal too short", `resize to ${minimum}`] : [`need ${minimum}`];
  if (rows === undefined) return message;
  const available = Math.max(1, Math.floor(rows));
  const shown = message.slice(0, available);
  const before = Math.max(0, Math.floor((available - shown.length) / 2));
  return [
    ...Array<string>(before).fill(""),
    ...shown,
    ...Array<string>(available - before - shown.length).fill(""),
  ];
}

type HeadlessCell = ReturnType<HeadlessTerminalType["buffer"]["active"]["getNullCell"]>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function terminatePty(pty: LazyGitPty): void {
  pty.kill(process.platform === "win32" ? undefined : "SIGTERM");
}

function isPtyModule(value: unknown): value is { readonly spawn: LazyGitPtySpawn } {
  if (typeof value !== "object" || value === null) return false;
  return typeof Reflect.get(value, "spawn") === "function";
}

function environment(): Readonly<Record<string, string | undefined>> {
  return { ...process.env, TERM: "xterm-256color" };
}

function colorSequence(mode: "foreground" | "background", cell: HeadlessCell): string {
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

function cellStyle(cell: HeadlessCell): string {
  if (cell.isAttributeDefault()) return "";
  const styles: string[] = [];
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

function renderTerminal(terminal: HeadlessTerminalType): string[] {
  const buffer = terminal.buffer.active;
  const cell = buffer.getNullCell();
  const lines: string[] = [];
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

async function loadPtySpawn(): Promise<LazyGitPtySpawn> {
  let loaded: unknown;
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
export async function isLazygitInstalled(api: ExtensionAPI, cwd: string): Promise<boolean> {
  try {
    const result = await api.exec(LAZYGIT_COMMAND, ["--version"], { cwd, timeout: 2000 });
    return result.code === 0;
  } catch {
    return false;
  }
}

/** Run lazygit in a real pseudo-terminal without taking SyPi's stdin. */
export async function runLazygit(
  cwd: string,
  options: LazyGitLaunchOptions = {},
): Promise<LazyGitResult> {
  const command = options.command ?? LAZYGIT_COMMAND;
  const args = options.args ?? [];
  let spawnPty: LazyGitPtySpawn;
  try {
    spawnPty = options.ptySpawn ?? (await loadPtySpawn());
  } catch (error) {
    return { kind: "error", message: errorMessage(error) };
  }

  return new Promise((resolve) => {
    let settled = false;
    let pty: LazyGitPty | undefined;
    const finish = (result: LazyGitResult): void => {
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
export function openLazygit(
  ctx: ExtensionCommandContext,
  options: LazyGitLaunchOptions = {},
): Promise<LazyGitResult | undefined> {
  let hostTui: TUI | undefined;
  const controller = mountOverlay<LazyGitResult | undefined>(
    ctx.ui,
    (tui, theme, _keybindings, done) => {
      hostTui = tui;
      let viewport = modalViewport(tui.terminal.columns, tui.terminal.rows, 1, 1);
      const terminal = new HeadlessTerminal({
        allowProposedApi: true,
        cols: viewport.columns,
        rows: viewport.rows,
        scrollback: 0,
      });
      let pty: LazyGitPty | undefined;
      let pendingInput = "";
      let launchScheduled = false;
      let finished = false;
      let childExited = false;
      let disposed = false;
      let renderRevision = 0;
      let lastColumns = 0;
      let lastRows = 0;

      const finish = (result: LazyGitResult | undefined): void => {
        if (finished) return;
        finished = true;
        childExited = result?.kind === "exit";
        done(result);
      };

      const managed = tuiComponent({
        render: () => renderTerminal(terminal),
        stateKey: () => `${terminal.cols}:${terminal.rows}:${renderRevision}`,
        dispose: () => {
          if (disposed) return;
          disposed = true;
          const runningPty = childExited ? undefined : pty;
          finished = true;
          try {
            if (runningPty !== undefined) terminatePty(runningPty);
          } finally {
            terminal.dispose();
          }
        },
      });

      const resizePty = (rawColumns: number, rawRows: number): void => {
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

      const start = (): void => {
        if (finished) return;
        void runLazygit(ctx.cwd, {
          ...options,
          args: options.args ?? LAZYGIT_EMBEDDED_ARGS,
          columns: viewport.columns,
          rows: viewport.rows,
          onPty: (spawned) => {
            if (finished || disposed) {
              terminatePty(spawned);
              return;
            }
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
              terminal.write(data, () => {
                renderRevision += 1;
                managed.invalidate();
                tui.requestRender();
              });
            } catch (error) {
              finish({
                kind: "error",
                message: `could not render lazygit: ${errorMessage(error)}`,
              });
            }
          },
        }).then(finish, (error: unknown) =>
          finish({ kind: "error", message: errorMessage(error) }),
        );
      };

      const close = (): void => finish(undefined);
      const cancelClaim: CancelClaim = {
        rung: "focused-layer",
        isActive: () => !finished && lazygitLayout(tui.terminal.rows) === "blocked",
        settle: close,
      };
      const surface: Component = {
        cancelClaim,
        inputLayer: {
          pointerPolicy: "full",
          directPointer: true,
          handleInput: (event: TuiInputEvent): void => {
            if (finished) return;
            if (lazygitLayout(tui.terminal.rows) === "blocked") return;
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
        render: (width: number): string[] => {
          if (lazygitLayout(tui.terminal.rows) === "blocked") return resizePrompt(width);
          resizePty(width, lazygitViewportRows(tui.terminal.rows));
          if (!launchScheduled) {
            launchScheduled = true;
            queueMicrotask(start);
          }
          return managed.render(width);
        },
        renderViewport: (width: number, rows: number): string[] => {
          if (lazygitLayout(tui.terminal.rows) === "blocked") return resizePrompt(width, rows);
          resizePty(width, rows);
          if (!launchScheduled) {
            launchScheduled = true;
            queueMicrotask(start);
          }
          return managed.render(width);
        },
        invalidate: (): void => managed.invalidate(),
        dispose: (): void => managed.dispose?.(),
      };
      return modalComponent(surface, {
        title: `lazygit · ${basename(ctx.cwd) || "repository"}`,
        theme,
        size: "large",
        legend: (width) =>
          lazygitLayout(tui.terminal.rows) === "blocked"
            ? blockedLegend(width)
            : lazygitLegend(width),
      });
    },
    {
      overlayOptions: () => {
        const viewport =
          hostTui === undefined
            ? {}
            : { columns: hostTui.terminal.columns, rows: hostTui.terminal.rows };
        const layout = lazygitLayout(viewport.rows ?? LAZYGIT_FRAMED_MIN_TERMINAL_ROWS);
        if (layout !== "framed") {
          return {
            fullscreen: true,
            dimBackground: true,
            pointerPolicy: "full",
          };
        }
        return {
          ...modalOverlayOptions("large", viewport),
          pointerPolicy: "full",
        };
      },
      cancelValue: () => undefined,
    },
  );
  return controller.result;
}

function reportResult(ctx: ExtensionCommandContext, result: LazyGitResult | undefined): void {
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

export function registerLazygit(
  api: ExtensionAPI,
  dependencies: LazyGitCommandDependencies = {},
): void {
  const checkInstalled =
    dependencies.isInstalled ?? ((cwd: string) => isLazygitInstalled(api, cwd));
  const open = dependencies.open ?? openLazygit;

  const command = {
    description: "Open lazygit for the current project",
    handler: async (args: string, ctx: ExtensionCommandContext): Promise<void> => {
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
  api.registerCommand("lazygit", command);
  api.registerCommand("git", { ...command, hidden: true });
}

export default function lazygit(api: ExtensionAPI): void {
  registerLazygit(api);
}
