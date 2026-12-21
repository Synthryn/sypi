import { version } from "../../../../packages/runtime/src/package-version.ts";
import { diagnostics } from "../diagnostics.ts";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionsSource } from "./extensions.ts";

/** The subagents package archive the catalog build leaves in the checkout this client runs from. */
function builtArchive(from: string): string {
  for (let root = resolve(from); ; root = dirname(root)) {
    const file = join(root, ".cache", "catalog", `sypi-subagents-${version()}.tgz`);
    if (existsSync(file)) return file;
    if (dirname(root) === root) {
      throw new Error(
        `sypi-subagents-${version()}.tgz is not built here; run node scripts/catalog.mjs --package subagents`,
      );
    }
  }
}

/**
 * The `subagents` fixture scenario needs the subagents package installed in the runtime: the
 * model's delegate tool comes from it. Installs the checkout's built archive through the same
 * review and install the extension manager uses, and does nothing when it is already there.
 */
export async function installSubagentPackage(extensions: ExtensionsSource): Promise<void> {
  const listing = await extensions.list();
  if (listing.ok && listing.installed.some((item) => item.id === "subagents")) return;
  const path = builtArchive(dirname(fileURLToPath(import.meta.url)));
  const review = await extensions.review({ kind: "path", path });
  if (!review.ok) throw new Error(`subagents package review failed: ${review.reason}`);
  const installed = await extensions.install(review.review.token);
  if (!installed.ok) throw new Error(`subagents package install failed: ${installed.reason}`);
}

/** Client launch hook: the scenario's delegate tool comes from the package; a failure is a held notice, not terminal text. */
export function installSubagentsLater(opened: { readonly extensions: ExtensionsSource }): void {
  installSubagentPackage(opened.extensions).catch((error: unknown) =>
    diagnostics.report(
      `could not install the subagents package for this scenario: ${error instanceof Error ? error.message : String(error)}`,
    ),
  );
}
