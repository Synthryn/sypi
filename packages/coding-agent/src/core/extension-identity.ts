import { statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { extensionGateName } from "./profile-gates.ts";

export interface ExtensionIdentityResolver {
  resolve(path: string, packageRoot?: string): string;
}

function entryIdentity(path: string): string {
  return `entry:${extensionGateName(path)}`;
}

function isWithin(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return (
    fromRoot === "" ||
    (fromRoot !== ".." && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot))
  );
}

function isPackageRoot(path: string): boolean {
  try {
    return statSync(join(path, "package.json")).isFile();
  } catch {
    return false;
  }
}

export function createExtensionIdentityResolver(): ExtensionIdentityResolver {
  const cache = new Map<string, string | undefined>();

  return {
    resolve(path: string, packageRoot?: string): string {
      if (packageRoot === undefined) return entryIdentity(path);

      const root = resolve(packageRoot);
      const resolvedPath = resolve(path);
      let directory: string;
      try {
        directory = statSync(resolvedPath).isDirectory() ? resolvedPath : dirname(resolvedPath);
      } catch {
        directory = dirname(resolvedPath);
      }
      if (!isWithin(root, directory)) return entryIdentity(resolvedPath);

      const key = `${root}\0${directory}`;
      if (cache.has(key)) return cache.get(key) ?? entryIdentity(resolvedPath);

      const visited: string[] = [];
      let candidate = directory;
      let identity: string | undefined;
      for (;;) {
        const candidateKey = `${root}\0${candidate}`;
        if (cache.has(candidateKey)) {
          identity = cache.get(candidateKey);
          break;
        }
        visited.push(candidate);
        if (isPackageRoot(candidate)) {
          identity = `package:${basename(candidate)}`;
          break;
        }
        if (candidate === root) break;
        candidate = dirname(candidate);
      }

      for (const visitedDirectory of visited) {
        cache.set(`${root}\0${visitedDirectory}`, identity);
      }
      return identity ?? entryIdentity(resolvedPath);
    },
  };
}
