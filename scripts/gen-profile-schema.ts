/**
 * Regenerate the committed `profile.schema.json` from `PROFILE_DOC_SCHEMA`
 * (packages/coding-agent/src/core/profile-schema.ts). A vitest drift guard
 * fails if it falls out of sync.
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROFILE_DOC_SCHEMA } from "../packages/coding-agent/src/core/profile-schema.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "profile.schema.json");
writeFileSync(out, `${JSON.stringify(PROFILE_DOC_SCHEMA, null, 2)}\n`);
console.log(`wrote ${out}`);
