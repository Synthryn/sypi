/**
 * Regenerate the committed `profile.schema.json` (T-268) from the single source
 * of truth, `PROFILE_DOC_SCHEMA` in core/profile.ts. Run via `npm run gen:schema`.
 *
 * Typebox schemas ARE JSON Schema, so this is a serialize-to-disk. The result is
 * committed at the repo root so editors resolve the profile `$schema` without a
 * build step; a vitest drift guard fails if the committed file falls out of sync.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROFILE_DOC_SCHEMA } from "../core/profile.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "profile.schema.json");
writeFileSync(out, `${JSON.stringify(PROFILE_DOC_SCHEMA, null, 2)}\n`);
console.log(`wrote ${out}`);
