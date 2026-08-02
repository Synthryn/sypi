import { dirname, isAbsolute, join, relative } from "node:path";

export type GateRootFinder = (fileDir: string, ceiling: string) => string | undefined;

export function absPath(file: string, cwd: string): string {
  return isAbsolute(file) ? file : join(cwd, file);
}

export function whereLabel(root: string, cwd: string): string {
  return root === cwd ? "" : ` in ${relative(cwd, root) || root}`;
}

export function fileInRoot(file: string, root: string, cwd: string): boolean {
  const rel = relative(root, absPath(file, cwd));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function distinctGateRoots(
  files: readonly string[],
  cwd: string,
  findRoot: GateRootFinder,
): string[] {
  const roots = new Set<string>();
  for (const file of files) roots.add(findRoot(dirname(absPath(file, cwd)), cwd) ?? cwd);
  if (roots.size === 0) roots.add(cwd);
  return [...roots];
}

export function bashExitCode(details: unknown): number | null {
  if (typeof details !== "object" || details === null) return null;
  const code = (details as { exitCode?: unknown }).exitCode;
  return typeof code === "number" ? code : null;
}

export function changedFiles(
  toolName: string,
  input: Record<string, unknown>,
  details: unknown,
): string[] {
  if (toolName === "edit" || toolName === "write") {
    const path = input["path"];
    return typeof path === "string" ? [path] : [];
  }
  if (toolName === "ast_edit") {
    if (input["op"] !== "apply") return [];
    const paths = input["paths"];
    return Array.isArray(paths)
      ? paths.filter((path): path is string => typeof path === "string")
      : [];
  }
  if (toolName !== "apply_patch") return [];
  const changes = (details as { changes?: unknown } | undefined)?.changes;
  if (!Array.isArray(changes)) return [];
  return changes
    .map((change) =>
      typeof change === "object" &&
      change !== null &&
      typeof (change as { path?: unknown }).path === "string"
        ? (change as { path: string }).path
        : "",
    )
    .filter((path) => path !== "");
}

export function tail(output: string, max: number): string {
  const trimmed = output.trim();
  return trimmed.length <= max ? trimmed : `…\n${trimmed.slice(trimmed.length - max)}`;
}

export function parsePorcelainPaths(stdout: string): string[] {
  const paths: string[] = [];
  for (const line of stdout.split("\n")) {
    if (line.length < 4) continue;
    const rest = line.slice(3);
    const arrow = rest.indexOf(" -> ");
    const path = (arrow >= 0 ? rest.slice(arrow + 4) : rest).trim();
    if (path !== "") paths.push(path);
  }
  return paths;
}
