import { resolve } from "node:path";
export function parseArguments(argv) {
  let deterministic = false;
  let enforce = false;
  let manifest = null;
  let output = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--deterministic") {
      deterministic = true;
      continue;
    }
    if (argument === "--enforce") {
      enforce = true;
      continue;
    }
    if (argument === "--manifest") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--"))
        throw new Error("--manifest requires a path");
      manifest = resolve(value);
      index += 1;
      continue;
    }
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--"))
        throw new Error("--output requires a path");
      output = resolve(value);
      index += 1;
      continue;
    }
    if (argument?.startsWith("--") === true) throw new Error("unknown option " + argument);
    throw new Error("unexpected argument " + argument);
  }
  return Object.freeze({ deterministic, enforce, manifest, output });
}
