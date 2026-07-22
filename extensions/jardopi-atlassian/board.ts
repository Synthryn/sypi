/**
 * jardopi-atlassian/board — the `/atlassian` Convention-A board.
 *
 * Bare `/atlassian` mounts one `SelectList`-backed overlay (`ctx.ui.custom`,
 * `overlay:false`, anchored above the prompt like native `/model`)
 * with three main-view rows: auth/login state, granted scopes (drill-in to
 * the full list), and the live tool catalogue (drill-in, lazily fetched —
 * `mcpListTools` never fires just to render the board). A fourth row, write
 * step-up, appears only when the stored token cannot write. Login/logout act
 * in place: the same overlay re-renders afterward instead of closing, and
 * `Esc` backs out of a drill-in view before it finally closes the board.
 *
 * Every side effect (login, logout, the lazy tool fetch, notify, re-render)
 * is injected via {@link AtlassianBoardDeps}, so `createAtlassianBoard` tests
 * fully offline — no real `ctx.ui.custom`/TUI needed, mirroring
 * `jardopi-subagents/drilldown.ts`.
 */
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { clampLines } from "../../core/index.ts";
import { tokenAllowsWrite, type McpToolSchema, type StoredAuth } from "./api.ts";

const BOARD_MAX_VISIBLE = 8;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  // Wider label column so the auth-row description (site, mode, expiry) breathes
  // in the centered frame instead of crowding the primary column.
  maxPrimaryColumnWidth: 40,
};
/** One-line key hint shown under the main view. */
export const BOARD_HINT_MAIN = "enter act · l logout · q/esc close";
/** One-line key hint shown under a drill-in view. */
export const BOARD_HINT_SUB = "q/esc back";
/** Shown while an async action (login/tool fetch) is in flight. */
export const BOARD_WORKING = "Atlassian: working…";

type View = "main" | "scopes" | "tools";

/**
 * Same text the pre-board `status` fast-path computed inline — reused so the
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

/** What the board needs from the caller — all seams, so it tests headless. */
export interface AtlassianBoardDeps {
  listTheme: SelectListTheme;
  /** Re-read current auth + the effective read-only mode (fresh after login/logout). */
  readState: () => { auth: StoredAuth | undefined; readOnly: boolean };
  /** Lazy tool fetch — called at most once per drill-in, only on demand. */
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
 * The board: a `SelectList` of the current view's rows (main/scopes/tools),
 * with row actions performed in place — login/logout/tool-fetch re-render the
 * same overlay instead of closing it. Esc backs out one view, then closes.
 */
export function createAtlassianBoard(deps: AtlassianBoardDeps): Component {
  let view: View = "main";
  let busy = false;
  let toolsCache: McpToolSchema[] | undefined;

  function makeList(next: View): SelectList {
    const { auth, readOnly } = deps.readState();
    const items =
      next === "main"
        ? buildMainRows(auth, readOnly)
        : next === "scopes"
          ? buildScopeRows(auth)
          : buildToolRows(toolsCache ?? []);
    const created = new SelectList(items, BOARD_MAX_VISIBLE, deps.listTheme, BOARD_LAYOUT);
    created.onCancel = (): void => {
      if (next === "main") deps.done(undefined);
      else switchTo("main");
    };
    created.onSelect = (item): void => {
      if (next === "main") handleMainSelect(item.value);
    };
    return created;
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

  let list: SelectList = makeList("main");

  return {
    render(width: number): string[] {
      if (busy) return clampLines([BOARD_WORKING], width);
      const hint = view === "main" ? BOARD_HINT_MAIN : BOARD_HINT_SUB;
      return clampLines([...list.render(width), hint], width);
    },
    handleInput(data: string): void {
      if (busy) return;
      if (view === "main" && data === "l") {
        const { auth } = deps.readState();
        if (auth !== undefined) {
          deps.logout();
          switchTo("main");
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
