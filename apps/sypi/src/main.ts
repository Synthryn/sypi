#!/usr/bin/env -S node --no-memory-reducer --max-semi-space-size=2
// The published entry. It sets up the process before the client's module graph loads (a static
// import would load the graph first): React and its reconciler load their production builds (a
// development build checks every render and is several times slower) unless the environment
// already chose, V8's compile cache lets a repeat launch skip recompiling the graph, and V8
// allocates a function's type feedback on its first call instead of its second (a start runs
// thousands of functions a few times each; measured about 10 ms off the start to the composer).
// The young-generation cap must be on the command line (the heap exists before any code runs):
// without it the start-up allocation burst leaves 32 MB of new space committed for the session.
// At 2 MB a streamed answer costs about 2% more CPU than at 4 MB and the client holds some 15 MB
// less at idle and 50 MB less while streaming; 1 MB costs about 10% more CPU for no further memory.
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { sypiHome } from "./config/home.ts";
import { settleCompileCache, unsupportedNode, startCompileCache } from "./config/node-runtime.ts";
import { takeResumeToken } from "./features/terminal-status/resume-token.ts";
import { takeWindowId } from "./runtime/window-id.ts";

const unsupported = unsupportedNode(process.versions.node);
if (unsupported !== undefined) {
  process.stderr.write(unsupported);
  process.exit(1);
}
takeResumeToken(); // before any child process (the runtime first) can inherit it
takeWindowId();
setFlagsFromString("--no-lazy-feedback-allocation");
setFlagsFromString("--no-memory-reducer"); // no heap-shrinking collections while idle
process.env["NODE_ENV"] ??= "production";
if (process.platform === "win32") {
  (await import("../../../packages/protocol/src/program-lookup.ts")).findProgramsOnPathOnly();
  // The mode the cache folder is created with means nothing there, and settings in a home that
  // others can write to choose what runs. Outside the `try`: a home left open is no mere slow start.
  const access = await import("../../../packages/protocol/src/private-access.ts");
  try {
    access.makePrivateDirectory(sypiHome());
  } catch (error) {
    process.stderr.write(`sypi: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
try {
  const cache = join(sypiHome(), "cache", "compile");
  startCompileCache(cache);
  // Well after the first frame, which the flush would otherwise delay.
  setTimeout(() => settleCompileCache(cache), 3_000).unref();
} catch {
  // A read-only home only loses the speed-up.
}
// Modes, `--help`, `--version` and a malformed command line end here, before anything of
// the TUI loads; headless runs (`--print`, `--mode`) never load the TUI, React or SyTUI either.
const argv = process.argv.slice(2);
const terminal = [process.stdin, process.stdout].every((stream) => stream.isTTY);
const code = await (await import("./cli/index.ts")).dispatch(argv, terminal);
if (code !== undefined) process.exitCode = code;
else if ((await import("./headless/args.ts")).isHeadless(argv)) {
  await (await import("./headless/index.ts")).main(argv);
} else await import("./client.ts");
