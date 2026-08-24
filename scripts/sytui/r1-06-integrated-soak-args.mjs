import { resolve } from "node:path";

export function parseArguments(argv) {
  let output = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--output requires a path");
      }
      output = resolve(value);
      index += 1;
      continue;
    }
    if (argument?.startsWith("--") === true) throw new Error(`unknown option ${argument}`);
    throw new Error(`unexpected argument ${argument}`);
  }
  return Object.freeze({ output });
}
