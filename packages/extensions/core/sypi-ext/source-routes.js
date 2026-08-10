function decodeSafePath(value) {
  let decoded;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return undefined;
  }
  if (
    decoded === "" ||
    decoded.startsWith("/") ||
    decoded.includes("\\") ||
    decoded.split("/").some((part) => part === "" || part === "." || part === "..") ||
    Array.from(decoded).some((char) => char.charCodeAt(0) < 0x20)
  ) {
    return undefined;
  }
  return decoded;
}
function parseRepository(repository) {
  const scp = repository.match(/^git@([^:]+):(.+)$/u);
  if (scp !== null) {
    const host = scp[1] ?? "";
    const path = decodeSafePath(scp[2]?.replace(/\.git$/u, "") ?? "");
    return host === "" || path === undefined ? undefined : { host, path };
  }
  try {
    const parsed = new URL(repository);
    const path = decodeSafePath(parsed.pathname.replace(/^\/+|\/+$/gu, "").replace(/\.git$/u, ""));
    return path === undefined || parsed.hostname === ""
      ? undefined
      : { host: parsed.hostname, path };
  } catch {
    return undefined;
  }
}
function parseHomepageTree(homepage) {
  if (homepage === undefined) return undefined;
  try {
    const parts = new URL(homepage).pathname.split("/").filter((part) => part !== "");
    const treeIndex = parts.indexOf("tree");
    if (treeIndex < 0) return { ref: "main" };
    const ref = decodeSafePath(parts[treeIndex + 1] ?? "");
    if (ref === undefined) return undefined;
    const directoryParts = parts.slice(treeIndex + 2).map(decodeSafePath);
    if (directoryParts.some((part) => part === undefined)) return undefined;
    const directory = directoryParts.join("/");
    return directory === "" ? { ref } : { ref, directory };
  } catch {
    return undefined;
  }
}
/** The Git source for an indexed package, including its monorepo directory. */
export function gitSourceForEntry(entry) {
  if (entry.source.kind === "remote" && entry.source.spec.startsWith("git:")) {
    return entry.source.spec;
  }
  const repository = entry.repository === undefined ? undefined : parseRepository(entry.repository);
  if (repository === undefined) return undefined;
  const tree = parseHomepageTree(entry.homepage);
  if (tree === undefined) return undefined;
  return `git:${repository.host}/${repository.path}@${tree.ref}${tree.directory === undefined ? "" : `#${tree.directory}`}`;
}
/** The selected install channel's source, always retaining the prefix. */
export function installSourceForEntry(entry, method) {
  if (method === "git") return gitSourceForEntry(entry);
  if (entry.source.kind === "remote" && entry.source.spec.startsWith("npm:")) {
    return entry.source.spec;
  }
  return entry.extension.trim() === "" ? undefined : `npm:${entry.extension}`;
}
