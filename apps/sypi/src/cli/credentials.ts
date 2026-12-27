import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  pruneCredentials,
  type PruneReport,
} from "../../../../packages/runtime/src/providers/_shared/credential-prune.ts";
import {
  credentialStoreMode,
  resolveSecretStorage,
  type SecretBackend,
} from "../../../../packages/runtime/src/providers/_shared/secret-backends.ts";
import { defaultStateDirectory } from "../runtime/open.ts";
import { processIo, splitFlags, WHERE_FLAGS, type Io } from "./shared-io.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

const USAGE = `usage: sypi --credentials prune [--apply [--include-unlabeled]]
Also: --config-file <file>, --workspace <dir>, --state-directory <dir>
`;

export function describe(report: PruneReport, apply: boolean, includeUnlabeled: boolean): string {
  const orphaned = report.orphaned.length;
  const unlabeled = report.unlabeled.length;
  const deleting = includeUnlabeled ? orphaned + unlabeled : orphaned;
  const lines = [
    apply
      ? `keychain: removed ${report.removed} of ${deleting}`
      : `keychain: ${orphaned} orphaned (their home is gone or no longer lists them)`,
    `unlabeled: ${unlabeled} saved before SyPi recorded their home${
      apply && !includeUnlabeled && unlabeled > 0 ? ", kept" : ""
    }`,
    `kept: ${report.kept} of this home or of homes that still exist`,
  ];
  if (!apply) {
    lines.push(
      "Nothing was deleted. Run `sypi --credentials prune --apply` to remove the orphaned ones.",
    );
    if (unlabeled > 0)
      lines.push(
        "Add --include-unlabeled to remove the unlabeled ones too; another SyPi home on this machine would have to sign in again.",
      );
  }
  return `${lines.join("\n")}\n`;
}

/** The state directory as given and as on disk: either spelling may have named its stores. */
function spellings(directory: string): string[] {
  return existsSync(directory) ? [directory, realPath(directory)] : [directory];
}

/** `sypi --credentials prune`: returns the exit code. Dry run unless `--apply`; this home's credentials are always kept. */
export async function run(
  args: readonly string[],
  io: Io = processIo(),
  backend: () => SecretBackend | undefined = () =>
    resolveSecretStorage({ platform: process.platform, env: io.env }).backend,
): Promise<number> {
  const parsed = splitFlags(
    args,
    ["--state-directory", ...WHERE_FLAGS],
    ["--apply", "--include-unlabeled"],
  );
  const problem =
    typeof parsed === "string"
      ? parsed
      : parsed.positional.length !== 1 || parsed.positional[0] !== "prune"
        ? "expects prune"
        : parsed.on.has("--include-unlabeled") && !parsed.on.has("--apply")
          ? "--include-unlabeled needs --apply"
          : undefined;
  if (problem !== undefined || typeof parsed === "string") {
    io.err(`sypi --credentials: ${problem}\n${USAGE}`);
    return 2;
  }
  if (credentialStoreMode(io.env) === "file") {
    io.err(
      "sypi --credentials: SYPI_CREDENTIAL_STORE=file keeps credentials inside each home; there is no keychain to prune.\n",
    );
    return 1;
  }
  const store = backend();
  if (store === undefined) {
    io.out("No OS keychain is in use; credentials live inside each home. Nothing to prune.\n");
    return 0;
  }
  const apply = parsed.on.has("--apply");
  const includeUnlabeled = parsed.on.has("--include-unlabeled");
  const home = resolve(defaultStateDirectory(io.env));
  const given = parsed.values.get("--state-directory");
  const stateDirectories = [
    ...spellings(home),
    ...(given === undefined ? [] : spellings(resolve(io.cwd, given))),
  ];
  try {
    const report = pruneCredentials({ backend: store, stateDirectories, apply, includeUnlabeled });
    io.out(describe(report, apply, includeUnlabeled));
    return 0;
  } catch (error) {
    io.err(`sypi --credentials: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
