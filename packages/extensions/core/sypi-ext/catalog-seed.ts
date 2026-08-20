import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/** Exact v2 seed snapshots retired by the extension API 0.5 bump. */
const RETIRED_SEED_DIGESTS = new Set([
  "2232bb5ffdaf53555fbf13afe2ba794a3075391a1d5ef2434fde22ffdf1b62ce",
  "f1a01b94cb7336abbf6dbf5011528844df7c463664da4de67529e6313805e144",
  "70c9b690abd25130f3b28a984d9001c577d7107b35061139e1ab10c233d6243b",
  "9510c3010a365713cd3969d23da7e9e632cf4041a84887a48a567e491a4e9d67",
]);

export function isRetiredSeed(path: string): boolean {
  try {
    return RETIRED_SEED_DIGESTS.has(createHash("sha256").update(readFileSync(path)).digest("hex"));
  } catch {
    return false;
  }
}
