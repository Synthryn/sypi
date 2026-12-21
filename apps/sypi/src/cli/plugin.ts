import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ExtensionTarget } from "../runtime/extensions.ts";
import { processIo, splitFlags, whereFrom, WHERE_FLAGS, type Io } from "./shared-io.ts";

const USAGE = "usage: sypi --plugin install <source> | list | remove <id>\n";

/** A folder or archive that exists is installed from that path; any other word is a catalog id. */
const targetOf = (io: Io, source: string): ExtensionTarget => {
  const path = resolve(io.cwd, source);
  return existsSync(path) ? { kind: "path", path } : { kind: "catalog", id: source };
};

/** `sypi --plugin install <source>|list|remove <id>`: runs the app's plugin installer; returns the exit code. */
export async function run(args: readonly string[], io: Io = processIo()): Promise<number> {
  const parsed = splitFlags(args, ["--state-directory", ...WHERE_FLAGS], []);
  const [verb, argument, ...extra] = typeof parsed === "string" ? [] : parsed.positional;
  const wanted = verb === "list" ? 0 : 1;
  if (
    typeof parsed === "string" ||
    (verb !== "install" && verb !== "list" && verb !== "remove") ||
    (argument === undefined ? 0 : 1) !== wanted ||
    extra.length > 0
  ) {
    io.err(`sypi --plugin: ${typeof parsed === "string" ? parsed : "bad arguments"}\n${USAGE}`);
    return 2;
  }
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
    const reviewed = await source.review(targetOf(io, argument as string));
    if (!reviewed.ok) {
      io.err(`sypi --plugin: ${reviewed.reason}\n`);
      return 1;
    }
    const { details } = reviewed.review;
    io.out(`Installing ${details.id} ${details.version}: ${details.name}\n`);
    if (details.permissions.mode === "required")
      io.out(`  permissions: ${details.permissions.capabilities.join(", ") || "none"}\n`);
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
