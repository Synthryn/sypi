/**
 * Kind routing against what is actually on disk. The model picks a kind; this
 * decides whether that kind can run, gets rerouted, or is refused with the kind
 * that would have worked named in the message. A missing file can never dead-end
 * here: it either becomes a create or it says "use kind:create".
 */
import type { EditKind } from "./schema.ts";

export interface RouteProceed {
  action: "proceed";
}

export interface RouteReroute {
  action: "reroute";
  kind: EditKind;
  /** Disclosed in the receipt: an auto-selected kind is never silent. */
  note: string;
}

export interface RouteReject {
  action: "reject";
  message: string;
}

export type Route = RouteProceed | RouteReroute | RouteReject;

const PROCEED: Route = { action: "proceed" };

/**
 * The file the edit addresses does not exist. `create` is already right;
 * `rewrite` carries the whole file, so absent-means-create is unambiguous and
 * is the one auto-selection made. Every other kind carries a fragment, so
 * guessing the rest of the file would be invention - refuse and name create.
 */
export function routeMissingFile(kind: EditKind, path: string): Route {
  if (kind === "create") return PROCEED;
  if (kind === "rewrite") {
    return {
      action: "reroute",
      kind: "create",
      note: `${path} did not exist - written as a new file`,
    };
  }
  if (kind === "deleteFile") {
    return { action: "reject", message: `edit ${path}: file does not exist - nothing to delete` };
  }
  if (kind === "ast") {
    return {
      action: "reject",
      message: `edit ${path}: path does not exist - check the path, or use kind:create to write the file first`,
    };
  }
  return {
    action: "reject",
    message: `edit ${path}: file does not exist - use kind:create with the full file contents`,
  };
}

/**
 * The file exists. Only `create` conflicts, and it never overwrites silently:
 * the refusal names both the whole-file and the partial-edit alternative.
 */
export function routeExistingFile(kind: EditKind, path: string): Route {
  if (kind !== "create") return PROCEED;
  return {
    action: "reject",
    message:
      `edit ${path}: file already exists - use kind:rewrite to replace it, ` +
      "or kind:anchor/range to change part of it",
  };
}

export function route(kind: EditKind, path: string, exists: boolean): Route {
  return exists ? routeExistingFile(kind, path) : routeMissingFile(kind, path);
}
