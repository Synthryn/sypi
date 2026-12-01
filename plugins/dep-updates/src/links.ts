import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Outdated } from "./parse.ts";

/** `https://github.com/owner/repo` from the forms a repository field takes, or "". */
export function repositoryPage(repository: unknown): string {
  const raw =
    typeof repository === "string"
      ? repository
      : repository && typeof repository === "object" && "url" in repository
        ? String(repository.url)
        : "";
  const found =
    /(github\.com|gitlab\.com)[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?(?:[/#?].*)?$/iu.exec(raw) ??
    /^github:([\w.-]+\/[\w.-]+)$/iu.exec(raw) ??
    /^([\w.-]+\/[\w.-]+)$/u.exec(raw);
  if (!found) return "";
  const host = found[2] === undefined ? "github.com" : (found[1] ?? "github.com").toLowerCase();
  return `https://${host}/${found[2] ?? found[1]}`;
}

/**
 * Where to read what changed in the newest version: the repository's releases when the package says
 * where it lives (an installed npm package's own package.json, a Go module on a code host), else its
 * registry page.
 */
export function linkOf(item: Outdated, workspace: string): string {
  if (item.link !== "") return item.link;
  const { name, latest } = item;
  switch (item.ecosystem) {
    case "node": {
      try {
        const pkg: unknown = JSON.parse(
          readFileSync(join(workspace, "node_modules", name, "package.json"), "utf8"),
        );
        const page = repositoryPage(
          typeof pkg === "object" && pkg !== null ? Reflect.get(pkg, "repository") : undefined,
        );
        if (page !== "")
          return `${page}${page.includes("gitlab.com") ? "/-/releases" : "/releases"}`;
      } catch {
        // Not installed here, or no readable manifest: the registry page does.
      }
      return `https://www.npmjs.com/package/${name}/v/${latest}`;
    }
    case "cargo":
      return `https://crates.io/crates/${name}/${latest}`;
    case "python":
      return `https://pypi.org/project/${name}/${latest}/`;
    case "go": {
      const host = /^(github\.com\/[^/]+\/[^/]+)/u.exec(name)?.[1];
      return host === undefined
        ? `https://pkg.go.dev/${name}?tab=versions`
        : `https://${host}/releases/tag/${latest}`;
    }
  }
}
