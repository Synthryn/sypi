import { setFlagsFromString } from "node:v8";

/**
 * Every Node 24 release can abort the process ("Check failed: jit_page.has_value()") when V8 frees
 * a wasm import wrapper twice across threads: https://github.com/nodejs/node/issues/66366.
 * Worker threads run wasm (type stripping, fetch), so call this before starting one.
 * Node 22 and 26 lack the bug; drop this once 24.x takes V8 9b8ca54d5a.
 */
export function disableWasmCodeGcOnNode24(): void {
  if (process.versions.node.startsWith("24.")) setFlagsFromString("--no-wasm-code-gc");
}
