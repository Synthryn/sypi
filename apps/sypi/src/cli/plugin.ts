import { existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { machineUseLines } from "../../../../packages/runtime/src/plugins/manifest-machine-use.ts";
import { engineAccepts } from "../../../../packages/runtime/src/plugins/manifest-values.ts";
import {
  HOST_PROTOCOL,
  validatePluginManifestGraph,
} from "../../../../packages/runtime/src/plugins/manifest.ts";
import { version } from "../../../../packages/runtime/src/package-version.ts";
import type { ExtensionTarget } from "../runtime/extensions.ts";
import { reviewText } from "./plugin-review.ts";
import { processIo, splitFlags, whereFrom, WHERE_FLAGS, type Io } from "./shared-io.ts";

const USAGE = "usage: sypi --plugin install <source> | check <folder> | list | remove <id>\n";

/**
 * A path is written as one (`./name`, `a/b`, `name.tgz`); a bare word is always a catalog id, so a
 * folder in the current project can never stand in for the catalog's plugin of that name.
 */
const targetOf = (io: Io, source: string): ExtensionTarget =>
  /[/\\]|^\.{1,2}$|\.tgz$/u.test(source)
    ? { kind: "path", path: resolve(io.cwd, source) }
    : { kind: "catalog", id: source };

/** Everything an install would refuse about a built plugin folder, without a runtime. */
async function check(folder: string, io: Io): Promise<number> {
  // Not a static import: only this and an install read archives.
  const { packFolder } = await import("../runtime/extensions-artifact.ts");
  try {
    const { archive, manifest } = packFolder(folder);
    rmSync(dirname(archive), { recursive: true, force: true });
    const graph = validatePluginManifestGraph([manifest], [manifest.identity], {
      hostProtocol: HOST_PROTOCOL,
      platform: `${process.platform}-${process.arch}`,
      runtimes: { node: process.versions.node },
    });
    if (graph.status !== "disclosed") throw new Error(`manifest refused: ${JSON.stringify(graph)}`);
    const wanted = manifest.engines?.sypi;
    if (wanted !== undefined && !engineAccepts(wanted, version())) {
      throw new Error(`manifest field "engines.sypi" asks ${wanted}; this is SyPi ${version()}`);
    }
    const { id, version: release } = manifest.identity;
    io.out(`${id} ${release} passes the checks an install makes.\n`);
    for (const line of machineUseLines(manifest)) io.out(`  ${line}\n`);
    return 0;
  } catch (error) {
    io.err(`sypi --plugin: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--state-directory", ...WHERE_FLAGS], []);
  const [verb, argument, ...extra] = typeof parsed === "string" ? [] : parsed.positional;
  const wanted = verb === "list" ? 0 : 1;
  if (
    typeof parsed === "string" ||
    (verb !== "install" && verb !== "check" && verb !== "list" && verb !== "remove") ||
    (argument === undefined ? 0 : 1) !== wanted ||
    extra.length > 0
  ) {
    io.err(`sypi --plugin: ${typeof parsed === "string" ? parsed : "bad arguments"}\n${USAGE}`);
    return 2;
  }
  if (verb === "check") return check(resolve(io.cwd, argument as string), io);
  const connection = await io.extensions?.(
    parsed.values.get("--state-directory"),
    whereFrom(parsed.values),
  );
  if (connection === undefined) {
    io.err("sypi --plugin: this runtime cannot manage plugins.\n");
    return 1;
  }
  const { source } = connection;
  try {
    if (verb === "list") {
      const listing = await source.list();
      if (!listing.ok) {
        io.err(`sypi --plugin: ${listing.reason}\n`);
        return 1;
      }
      for (const item of listing.installed)
        io.out(`${item.id}  ${item.version}${item.enabled ? "" : "  (disabled)"}  ${item.name}\n`);
      return 0;
    }
    if (verb === "remove") {
      const removed = await source.remove(argument as string);
      if (!removed.ok) {
        io.err(`sypi --plugin: ${removed.reason}\n`);
        return 1;
      }
      io.out(`Removed ${argument}.\n`);
      return 0;
    }
    // The install is exactly what its review showed, printed first; running this command is the approval.
    const target = targetOf(io, argument as string);
    const reviewed = await source.review(target);
    if (!reviewed.ok) {
      io.err(`sypi --plugin: ${reviewed.reason}\n`);
      if (target.kind === "catalog" && existsSync(resolve(io.cwd, target.id)))
        io.err(`To install the folder of that name here, write ./${target.id}\n`);
      return 1;
    }
    const { details } = reviewed.review;
    io.out(`Installing ${reviewText(reviewed.review)}\n`);
    const installed = await source.install(reviewed.review.token);
    if (!installed.ok) {
      io.err(`sypi --plugin: ${installed.reason}\n`);
      return 1;
    }
    io.out(`Installed ${details.id}.\n`);
    return 0;
  } finally {
    await connection.close();
  }
}
