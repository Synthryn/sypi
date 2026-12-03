#!/usr/bin/env -S node --no-memory-reducer
// The published entry. It sets up the process before the client's module graph loads (a static
// import would load the graph first): React and its reconciler load their production builds (a
// development build checks every render and is several times slower) unless the environment
// already chose, V8's compile cache lets a repeat launch skip recompiling the graph, and V8
// allocates a function's type feedback on its first call instead of its second (a start runs
// thousands of functions a few times each; measured about 10 ms off the start to the composer).
import { mkdirSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { sypiHome } from "./config/home.ts";

setFlagsFromString("--no-lazy-feedback-allocation");
setFlagsFromString("--no-memory-reducer"); // no heap-shrinking collections while idle
process.env["NODE_ENV"] ??= "production";
try {
  const cache = join(sypiHome(), "cache", "compile");
  mkdirSync(cache, { recursive: true, mode: 0o700 }); // a first run creates the home: keep it private
  enableCompileCache(cache);
} catch {
  // A read-only home only loses the speed-up.
}
// Subcommands, `--help`, `--version` and a malformed command line end here, before anything of
// the TUI loads; headless runs (`-p`, `--mode`) never load the TUI, React or SyTUI either.
const argv = process.argv.slice(2);
const code = await (await import("./cli/index.ts")).dispatch(argv);
if (code !== undefined) process.exitCode = code;
else if ((await import("./headless/args.ts")).isHeadless(argv)) {
  await (await import("./headless/index.ts")).main(argv);
} else await import("./client.ts");
