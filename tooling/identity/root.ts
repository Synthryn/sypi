/**
 * Repository-root resolution shared by every module in this domain — the one
 * place that knows `tooling/identity/` sits two directories below the root.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
