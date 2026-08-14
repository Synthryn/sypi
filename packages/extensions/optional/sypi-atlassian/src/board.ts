/**
 * sypi-atlassian/board: the `/atlassian` Convention-A board.
 *
 * Bare `/atlassian` mounts one shared picker overlay. Its rows show
 * auth/login state, granted scopes, and the live tool catalogue. Scope and tool
 * views drill in and fetch their data lazily. A write step-up row appears when
 * the stored token cannot write. Login and logout re-render the same overlay.
 * `Esc` backs out of a drill-in before closing the board.
 *
 * {@link AtlassianBoardDeps} injects every side effect. Tests for
 * `createAtlassianBoard` run offline without a real TUI.
 */
import type {
  Component,
  RenderContext,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";

import { clampLines, legendLine, Picker } from "@synthryn/sypi-coding-agent/extension-api";
import { tokenAllowsWrite, type McpToolSchema, type StoredAuth } from "./api.ts";

const BOARD_MAX_VISIBLE = 8;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  // Wider label column so the auth-row description (site, mode, expiry) breathes
  // in the centered frame instead of crowding the primary column.
  maxPrimaryColumnWidth: 40,
  regionIdPrefix: "select-item",
};
const MOVE_BINDING = {
  kind: "move",
  capability: "cursor",
  keys: [
    ["\x1b[A", -1],
    ["\x1b[B", 1],
  ],
  keyHint: "↑↓",
  pointers: ["wheel", "hover"],
  pointerHint: "wheel",
  action: "move",
} as const;
const ACT_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["\r", 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "act",
} as const;
const LOGOUT_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["l", 0]],
  keyHint: "l",
  pointers: ["click"],
  pointerHint: "click",
  action: "logout",
} as const;
const CLOSE_BINDING = {
  kind: "cancel",
  capability: "dismiss",
  keys: [
    ["q", 0],
    ["\x1b", 0],
  ],
  keyHint: "q/esc",
  pointers: ["outside"],
  pointerHint: "click outside",
  action: "close",
} as const;
const BACK_BINDING = { ...CLOSE_BINDING, action: "back" } as const;
const MAIN_BINDINGS = [
  MOVE_BINDING,
  ACT_BINDING,
  LOGOUT_BINDING,
  CLOSE_BINDING,
] as const satisfies Parameters<typeof legendLine>[0];
const SUB_BINDINGS = [MOVE_BINDING, BACK_BINDING] as const satisfies Parameters<
  typeof legendLine
>[0];
/** One-line key hint shown under the main view. */
export const BOARD_HINT_MAIN = legendLine(MAIN_BINDINGS, Number.MAX_SAFE_INTEGER);
/** One-line key hint shown under a drill-in view. */
export const BOARD_HINT_SUB = legendLine(SUB_BINDINGS, Number.MAX_SAFE_INTEGER);
/** Shown while an async action (login/tool fetch) is in flight. */
export const BOARD_WORKING = "Atlassian: working…";

type View = "main" | "scopes" | "tools";

/**
 * Same text the pre-board `status` fast-path computed inline, reused so the
 * board's auth row and `/atlassian status` never drift apart.
 */
export function describeAuthStatus(auth: StoredAuth, readOnly: boolean): string {
  const expiry =
    auth.expires !== undefined ? `, token expires ${new Date(auth.expires).toISOString()}` : "";
  const stepUp = readOnly && !tokenAllowsWrite(auth) ? " (write: /atlassian login --write)" : "";
  const modeLabel = readOnly ? "read-only" : "read-write";
  return `${auth.siteName} (${auth.siteUrl}) — ${modeLabel}${stepUp}${expiry}`;
}

/** Build the board's main row set from the current auth/mode. */
export function buildMainRows(auth: StoredAuth | undefined, readOnly: boolean): SelectItem[] {
  const rows: SelectItem[] = [
    auth === undefined
      ? { value: "auth", label: "Not logged in", description: "Enter to log in" }
      : { value: "auth", label: auth.siteName, description: describeAuthStatus(auth, readOnly) },
    {
      value: "scopes",
      label: "Scopes",
      description:
        auth?.scopes !== undefined && auth.scopes.length > 0 ? auth.scopes.join(", ") : "none",
    },
    { value: "tools", label: "Tools", description: "Enter to list the live tool catalogue" },
  ];
  if (auth !== undefined && !tokenAllowsWrite(auth)) {
    rows.push({
      value: "stepup",
      label: "Step up to read-write",
      description: "Enter to request write scopes",
    });
  }
  if (auth !== undefined) {
    rows.push({
      value: "logout",
      label: "log out",
      description: `end the session for ${auth.siteName}`,
    });
  }
  return rows;
}

/** Full scope list for the scopes drill-in view. */
export function buildScopeRows(auth: StoredAuth | undefined): SelectItem[] {
  const scopes = auth?.scopes ?? [];
  if (scopes.length === 0)
    return [{ value: "none", label: "(no scopes recorded)", description: "" }];
  return scopes.map((scope) => ({ value: scope, label: scope, description: "" }));
}

/** Live tool catalogue for the tools drill-in view. */
export function buildToolRows(tools: readonly McpToolSchema[]): SelectItem[] {
  if (tools.length === 0) return [{ value: "none", label: "(no tools)", description: "" }];
  return tools.map((tool) => ({
    value: tool.name,
    label: tool.name,
    description: tool.description,
  }));
}

/** What the board needs from the caller: all seams, so it tests headless. */
export interface AtlassianBoardDeps {
  listTheme: SelectListTheme;
  /** Re-read current auth + the effective read-only mode (fresh after login/logout). */
  readState: () => { auth: StoredAuth | undefined; readOnly: boolean };
  /** Lazy tool fetch, called at most once per drill-in, only on demand. */
  listTools: () => Promise<McpToolSchema[]>;
  /** Perform login (read-only, or write step-up when `write` is true). */
  login: (write: boolean) => Promise<void>;
  logout: () => void;
  notify: (message: string, type?: "info" | "warning" | "error") => void;
  /** Ask the host TUI to redraw (async work resolves outside a keypress). */
  requestRender: () => void;
  /** Close the overlay (Esc from the main view). */
  done: (result: undefined) => void;
}

/**
 * The board: a shared picker of the current view's rows (main/scopes/tools),
 * with row actions performed in place: login/logout/tool-fetch re-render the
 * same overlay instead of closing it. Esc backs out one view, then closes.
 */
export function createAtlassianBoard(deps: AtlassianBoardDeps): Component {
  let view: View = "main";
  let busy = false;
  let toolsCache: McpToolSchema[] | undefined;

  function makeList(next: View): Picker<string> {
    const { auth, readOnly } = deps.readState();
    const items =
      next === "main"
        ? buildMainRows(auth, readOnly)
        : next === "scopes"
          ? buildScopeRows(auth)
          : buildToolRows(toolsCache ?? []);
    return new Picker<string>({
      items: items.map((item) => ({
        value: item.value,
        label: item.label,
        ...(item.description === undefined ? {} : { description: item.description }),
        ...(item.disabled === undefined ? {} : { disabled: item.disabled }),
      })),
      theme: deps.listTheme,
      layout: BOARD_LAYOUT,
      maxVisibleRows: BOARD_MAX_VISIBLE,
      legend: false,
      onCancel: (): void => {
        if (next === "main") deps.done(undefined);
        else switchTo("main");
      },
      onSelect: ({ value }): void => {
        if (next === "main") handleMainSelect(value);
      },
    });
  }

  function switchTo(next: View): void {
    view = next;
    list = makeList(next);
  }

  function handleMainSelect(value: string): void {
    const { auth } = deps.readState();
    if (value === "auth") {
      if (auth === undefined) void performLogin(false);
      return;
    }
    if (value === "logout") {
      deps.logout();
      switchTo("main");
      deps.requestRender();
      return;
    }
    if (value === "scopes") {
      switchTo("scopes");
      return;
    }
    if (value === "tools") {
      if (auth === undefined) {
        deps.notify("Atlassian: not logged in — run /atlassian first", "warning");
        return;
      }
      void loadTools();
      return;
    }
    if (value === "stepup") void performLogin(true);
  }

  async function performLogin(write: boolean): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await deps.login(write);
    } catch (error) {
      deps.notify(`Atlassian: ${error instanceof Error ? error.message : String(error)}`, "error");
    } finally {
      busy = false;
      switchTo("main");
      deps.requestRender();
    }
  }

  async function loadTools(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      toolsCache = await deps.listTools();
    } catch (error) {
      deps.notify(`Atlassian: ${error instanceof Error ? error.message : String(error)}`, "error");
      busy = false;
      deps.requestRender();
      return;
    }
    busy = false;
    switchTo("tools");
    deps.requestRender();
  }

  let list = makeList("main");

  function hintFor(width: number): string {
    if (view === "main") {
      const bindings =
        deps.readState().auth === undefined
          ? MAIN_BINDINGS.filter((binding) => binding !== LOGOUT_BINDING)
          : MAIN_BINDINGS;
      return legendLine(bindings, width);
    }
    if (BOARD_HINT_SUB.length <= width) return BOARD_HINT_SUB;
    return legendLine([BACK_BINDING], width);
  }

  return {
    get pointerPolicy(): "full" | "none" {
      return busy ? "none" : "full";
    },
    render(width: number, context?: RenderContext): string[] {
      if (busy) return clampLines([BOARD_WORKING], width);
      return clampLines([...list.render(width, context), hintFor(width)], width);
    },
    handleInput(data: string): void {
      if (busy) return;
      if (view === "main" && data === "l") {
        const { auth } = deps.readState();
        if (auth !== undefined) {
          deps.logout();
          switchTo("main");
          deps.requestRender();
        }
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
