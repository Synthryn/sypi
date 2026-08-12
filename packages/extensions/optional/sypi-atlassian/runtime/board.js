/**
 * sypi-atlassian/board: the `/atlassian` Convention-A board.
 *
 * Bare `/atlassian` mounts one `SelectList`-backed overlay. Its rows show
 * auth/login state, granted scopes, and the live tool catalogue. Scope and tool
 * views drill in and fetch their data lazily. A write step-up row appears when
 * the stored token cannot write. Login and logout re-render the same overlay.
 * `Esc` backs out of a drill-in before closing the board.
 *
 * {@link AtlassianBoardDeps} injects every side effect. Tests for
 * `createAtlassianBoard` run offline without a real TUI.
 */
import { SelectList } from "@synthryn/sypi-tui";
import { clampLines } from "@synthryn/sypi-coding-agent/extension-api";
import { tokenAllowsWrite } from "./api.js";
const BOARD_MAX_VISIBLE = 8;
const BOARD_LAYOUT = {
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
/**
 * Same text the pre-board `status` fast-path computed inline, reused so the
 * board's auth row and `/atlassian status` never drift apart.
 */
export function describeAuthStatus(auth, readOnly) {
  const expiry =
    auth.expires !== undefined ? `, token expires ${new Date(auth.expires).toISOString()}` : "";
  const stepUp = readOnly && !tokenAllowsWrite(auth) ? " (write: /atlassian login --write)" : "";
  const modeLabel = readOnly ? "read-only" : "read-write";
  return `${auth.siteName} (${auth.siteUrl}) — ${modeLabel}${stepUp}${expiry}`;
}
/** Build the board's main row set from the current auth/mode. */
export function buildMainRows(auth, readOnly) {
  const rows = [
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
export function buildScopeRows(auth) {
  const scopes = auth?.scopes ?? [];
  if (scopes.length === 0)
    return [{ value: "none", label: "(no scopes recorded)", description: "" }];
  return scopes.map((scope) => ({ value: scope, label: scope, description: "" }));
}
/** Live tool catalogue for the tools drill-in view. */
export function buildToolRows(tools) {
  if (tools.length === 0) return [{ value: "none", label: "(no tools)", description: "" }];
  return tools.map((tool) => ({
    value: tool.name,
    label: tool.name,
    description: tool.description,
  }));
}
/**
 * The board: a `SelectList` of the current view's rows (main/scopes/tools),
 * with row actions performed in place: login/logout/tool-fetch re-render the
 * same overlay instead of closing it. Esc backs out one view, then closes.
 */
export function createAtlassianBoard(deps) {
  let view = "main";
  let busy = false;
  let toolsCache;
  function makeList(next) {
    const { auth, readOnly } = deps.readState();
    const items =
      next === "main"
        ? buildMainRows(auth, readOnly)
        : next === "scopes"
          ? buildScopeRows(auth)
          : buildToolRows(toolsCache ?? []);
    const created = new SelectList(items, BOARD_MAX_VISIBLE, deps.listTheme, BOARD_LAYOUT);
    created.onCancel = () => {
      if (next === "main") deps.done(undefined);
      else switchTo("main");
    };
    created.onSelect = (item) => {
      if (next === "main") handleMainSelect(item.value);
    };
    return created;
  }
  function switchTo(next) {
    view = next;
    list = makeList(next);
  }
  function handleMainSelect(value) {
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
  async function performLogin(write) {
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
  async function loadTools() {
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
  return {
    render(width) {
      if (busy) return clampLines([BOARD_WORKING], width);
      const hint = view === "main" ? BOARD_HINT_MAIN : BOARD_HINT_SUB;
      return clampLines([...list.render(width), hint], width);
    },
    handleInput(data) {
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
    invalidate() {
      list.invalidate();
    },
  };
}
