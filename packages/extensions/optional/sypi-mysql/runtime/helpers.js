import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const SYSTEM_SCHEMAS = new Set(["information_schema", "performance_schema", "mysql", "sys"]);
/** Escape a MySQL identifier for safe interpolation into SHOW/DESCRIBE. */
export function quoteIdent(name) {
  return `\`${name.replace(/`/g, "``")}\``;
}
/** A table name we are willing to interpolate. Anything else is refused. */
export function isPlainIdent(name) {
  return /^[A-Za-z0-9_$]+$/.test(name);
}
/** Put MySQL's server-managed schemas after user schemas. */
export function orderSchemas(dbs) {
  const user = [];
  const system = [];
  for (const db of dbs) (SYSTEM_SCHEMAS.has(db.toLowerCase()) ? system : user).push(db);
  return [...user, ...system];
}
/** Expand a leading `~` at the filesystem boundary. */
export function expandTilde(path) {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}
export function expandedPathExists(path) {
  try {
    return existsSync(expandTilde(path));
  } catch {
    return false;
  }
}
export function ok(text) {
  return { content: [{ type: "text", text }], details: undefined };
}
export function fail(text) {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}
/** Default profile-warn sink before a tool call / command captures a real one. */
export const noopNotify = (_message) => {};
