#!/usr/bin/env node
// The published entry. It sets up the process before the client's module graph loads (a static
// import would load the graph first): React and its reconciler load their production builds (a
// development build checks every render and is several times slower) unless the environment
// already chose, and V8's compile cache lets a repeat launch skip recompiling the graph.
import { mkdirSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { join } from "node:path";
import { sypiHome } from "./config/home.ts";

process.env["NODE_ENV"] ??= "production";
try {
  const cache = join(sypiHome(), "cache", "compile");
  mkdirSync(cache, { recursive: true, mode: 0o700 }); // a first run creates the home: keep it private
  enableCompileCache(cache);
} catch {
  // A read-only home only loses the speed-up.
}
await import("./client.ts");
