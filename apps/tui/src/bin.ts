#!/usr/bin/env node

// The runtime launch starts before the client's modules load so the two overlap; a static
// import of the client would load everything first.
void (async () => {
  try {
    const { beginEarlyLaunch } = await import("./app/runtime-host.ts");
    beginEarlyLaunch(process.argv.slice(2));
  } catch {
    // An optimization only: the client's normal path starts the runtime or reports the error.
  }
  const { runCommandLine } = await import("./main.tsx");
  runCommandLine();
})();
