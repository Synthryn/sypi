import { realpathSync } from "node:fs";
import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { call, message, reply, scriptedProvider } from "./private-provider.ts";

const node = realpathSync(process.execPath);

/** A build that prints a line a second for a while and succeeds; a watcher that never ends. */
const BUILD =
  "let n = 0; const t = setInterval(() => { console.log('build step ' + ++n + ' of 6: compiling'); if (n === 6) { clearInterval(t); console.log('build done'); } }, 1000)";
const WATCH = "console.log('watching for changes'); setInterval(() => {}, 1000)";

const background = (script: string, why: string): string =>
  JSON.stringify({
    executable: node,
    argv: ["-e", script],
    cwd: ".",
    why,
    background: true,
    intent: null,
  });

/**
 * Explicit contributor-only model fixture for the background jobs demo. Whatever the person types,
 * the model starts a build and a watcher as background commands (each asks for approval like any
 * command), waits for the first one to end, and reports. It never uses the network.
 */
export function createJobsProviderFixture() {
  return scriptedProvider((text) => {
    const body = JSON.parse(text) as { readonly tools?: readonly ControlObject[] };
    const id = `fixture-jobs-${text.length}-${Date.now()}`;
    if (!body.tools?.some((tool) => tool["name"] === "wait"))
      return reply(id, [message(`${id}-off`, "Background jobs are not offered here.")]);
    const results = text.split("function_call_output").length - 1;
    if (results === 0) {
      return reply(id, [
        message(`${id}-lead`, "I will start the build and a watcher in the background. "),
        call(`${id}-build`, `${id}-build-call`, "command", background(BUILD, "Build the project")),
        call(`${id}-watch`, `${id}-watch-call`, "command", background(WATCH, "Watch for changes")),
      ]);
    }
    if (results === 2) {
      return reply(id, [
        message(`${id}-wait`, "Both are running; I will wait for the build. "),
        call(
          `${id}-waiting`,
          `${id}-waiting-call`,
          "wait",
          JSON.stringify({ jobs: null, timeoutSeconds: 60, until: "any", intent: null }),
        ),
      ]);
    }
    return reply(id, [
      message(`${id}-done`, "The build has finished; the watcher keeps running in the background."),
    ]);
  });
}
