import { join } from "node:path";
export function formatBytes(bytes) {
  const mib = bytes / (1024 * 1024);
  return `${mib < 10 ? mib.toFixed(1) : Math.round(mib)} MiB`;
}
export function stateLabel(status) {
  switch (status.state) {
    case "ready":
      return "ready";
    case "not-installed":
      return "download available";
    case "not-found":
      return "not found";
    case "external-missing":
      return "user-managed, not found";
    case "unsupported":
      return "unsupported";
    case "blocked":
      return "security blocked";
  }
}
export function stateColor(status) {
  if (status.state === "ready") return "success";
  if (status.state === "not-installed") return "accent";
  if (status.state === "blocked") return "error";
  return "warning";
}
export function installLocation(manager, runtime) {
  return runtime.version === undefined
    ? manager.root
    : join(manager.root, runtime.id, runtime.version);
}
export function fitLines(lines, rows) {
  if (rows <= 0) return [];
  if (lines.length <= rows) return [...lines];
  if (rows === 1) return [lines[0] ?? ""];
  return [...lines.slice(0, rows - 1), "..."];
}
