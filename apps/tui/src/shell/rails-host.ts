/** What the Full workspace rails need from the app; `client-app.tsx` implements it. */
import type { SidebarLayoutV1 } from "../../../../packages/runtime/src/profiles/appearance-settings.ts";
import type { RailSide } from "./workspace-rails.ts";

export interface SessionRailRow {
  /** Stable opaque key for one catalogue identity; `openSession` receives it back. */
  readonly key: string;
  readonly title: string;
  readonly pinned: boolean;
  /** The session this window is showing. */
  readonly selected: boolean;
}

export interface SessionsRailHost {
  /** Catalogue rows, newest first; `undefined` while the catalogue is unavailable or not loaded. */
  rows(): readonly SessionRailRow[] | undefined;
  /** Absent when the runtime cannot start a session; the button renders disabled. */
  newSession?(): void;
  /** Must refuse keys that are no longer in the catalogue. */
  openSession(key: string): void;
  /** Opens the existing global search scoped to sessions. */
  searchSessions(): void;
  /** Opens the sidebar layout editor. */
  customizeSidebar(): void;
}

export type RailCollapseOverride = Readonly<Partial<Record<RailSide, boolean>>>;

export interface WorkspaceRailsHost {
  /** Without it the left rail keeps only its sidebar modules. */
  readonly sessions?: SessionsRailHost;
  /** Session-local collapse chosen from the rails; wins over the saved `rails[side].collapsed`. */
  railCollapsed?(): RailCollapseOverride;
  /** Stores the session override for `side`; the host invalidates the shell. */
  setRailCollapsed(side: RailSide, collapsed: boolean): void;
}

/** The session override wins over the saved layout; unsaved layouts expand. */
export function effectiveRailCollapsed(
  saved: SidebarLayoutV1["rails"] | undefined,
  override: RailCollapseOverride | undefined,
  side: RailSide,
): boolean {
  return override?.[side] ?? saved?.[side].collapsed ?? false;
}
