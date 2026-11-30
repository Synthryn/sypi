import { join } from "node:path";
import { startWakeHost } from "./host.ts";
import { openWakeViews, type WakeSession } from "./views.ts";

/** Starts the runtime's wakes over `session`; the returned function stops them. */
export async function startWakes(session: WakeSession, stateDirectory: string) {
  const views = await openWakeViews(session);
  const stop = startWakeHost({
    views,
    file: join(stateDirectory, "wakes.json"),
    onLate: (packageId, command, dueAt) =>
      process.stdout.write(
        `Wake ${packageId}/${command} was due ${new Date(dueAt).toISOString()}; running it late.\n`,
      ),
    onHeld: (packageId, command, reason) =>
      process.stdout.write(`Wake ${packageId}/${command} is held: ${reason}.\n`),
    onProblem: (message) => process.stdout.write(`Wakes: ${message}.\n`),
  });
  return async () => {
    stop();
    await views.close();
  };
}
