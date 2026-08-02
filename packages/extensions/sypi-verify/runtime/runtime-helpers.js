import { dirname, isAbsolute, join, relative } from "node:path";
export function absPath(file, cwd) {
  return isAbsolute(file) ? file : join(cwd, file);
}
export function whereLabel(root, cwd) {
  return root === cwd ? "" : ` in ${relative(cwd, root) || root}`;
}
export function fileInRoot(file, root, cwd) {
  const rel = relative(root, absPath(file, cwd));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}
export function distinctGateRoots(files, cwd, findRoot) {
  const roots = new Set();
  for (const file of files) roots.add(findRoot(dirname(absPath(file, cwd)), cwd) ?? cwd);
  if (roots.size === 0) roots.add(cwd);
  return [...roots];
}
export function bashExitCode(details) {
  if (typeof details !== "object" || details === null) return null;
  const code = details.exitCode;
  return typeof code === "number" ? code : null;
}
export function changedFiles(toolName, input, details) {
  if (toolName === "edit" || toolName === "write") {
    const path = input["path"];
    return typeof path === "string" ? [path] : [];
  }
  if (toolName === "ast_edit") {
    if (input["op"] !== "apply") return [];
    const paths = input["paths"];
    return Array.isArray(paths) ? paths.filter((path) => typeof path === "string") : [];
  }
  if (toolName !== "apply_patch") return [];
  const changes = details?.changes;
  if (!Array.isArray(changes)) return [];
  return changes
    .map((change) =>
      typeof change === "object" && change !== null && typeof change.path === "string"
        ? change.path
        : "",
    )
    .filter((path) => path !== "");
}
export function tail(output, max) {
  const trimmed = output.trim();
  return trimmed.length <= max ? trimmed : `…\n${trimmed.slice(trimmed.length - max)}`;
}
export function parsePorcelainPaths(stdout) {
  const paths = [];
  for (const line of stdout.split("\n")) {
    if (line.length < 4) continue;
    const rest = line.slice(3);
    const arrow = rest.indexOf(" -> ");
    const path = (arrow >= 0 ? rest.slice(arrow + 4) : rest).trim();
    if (path !== "") paths.push(path);
  }
  return paths;
}
