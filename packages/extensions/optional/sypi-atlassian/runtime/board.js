import { clampLines, legendLine, Picker } from "@synthryn/sypi-coding-agent/extension-api";
import { tokenAllowsWrite } from "./api.js";
const BOARD_MAX_VISIBLE = 8;
const BOARD_LAYOUT = {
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
};
const ACT_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["\r", 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "act",
};
const LOGOUT_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["l", 0]],
  keyHint: "l",
  pointers: ["click"],
  pointerHint: "click",
  action: "logout",
};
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
};
const BACK_BINDING = { ...CLOSE_BINDING, action: "back" };
const MAIN_BINDINGS = [MOVE_BINDING, ACT_BINDING, LOGOUT_BINDING, CLOSE_BINDING];
const SUB_BINDINGS = [MOVE_BINDING, BACK_BINDING];
/** One-line key hint shown under the main view. */
export const BOARD_HINT_MAIN = legendLine(MAIN_BINDINGS, Number.MAX_SAFE_INTEGER);
/** One-line key hint shown under a drill-in view. */
export const BOARD_HINT_SUB = legendLine(SUB_BINDINGS, Number.MAX_SAFE_INTEGER);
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
 * The board: a shared picker of the current view's rows (main/scopes/tools),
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
    return new Picker({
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
      onCancel: () => {
        if (next === "main") deps.done(undefined);
        else switchTo("main");
      },
      onSelect: ({ value }) => {
        if (next === "main") handleMainSelect(value);
      },
    });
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
  function hintFor(width) {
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
    get pointerPolicy() {
      return busy ? "none" : "full";
    },
    render(width, context) {
      if (busy) return clampLines([BOARD_WORKING], width);
      return clampLines([...list.render(width, context), hintFor(width)], width);
    },
    handleInput(data) {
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
    invalidate() {
      list.invalidate();
    },
  };
}
