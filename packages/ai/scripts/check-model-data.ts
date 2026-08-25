#!/usr/bin/env node

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateGeneratedModelData } from "./model-data.ts";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

try {
  validateGeneratedModelData(packageRoot);
  process.stdout.write("Generated model data is valid.\n");
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.stderr.write(
    "\nModel data is missing or stale. Run `npm run model-data -- --refresh` from the repository root.\n",
  );
  process.exitCode = 1;
}
