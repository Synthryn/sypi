import type { ExtensionsSource } from "../runtime/extensions.ts";
import { reviewText } from "./plugin-review.ts";
import { processIo, type Io } from "./shared-io.ts";

/** A frozen runtime must not hold the exit for longer. */
const REMOVE_MS = 5_000;

interface Connection {
  readonly extensions: ExtensionsSource;
  close(): Promise<void>;
}

/**
 * `--plugin-dir` with SDK plugin folders: each is reviewed and confirmed in the terminal, installed,
 * and removed by the returned function when the run ends.
 * shortcut: a killed process leaves the plugin installed and listed; `sypi --plugin remove` drops it.
 * That command takes only an id, so a folder never runs beside another plugin with its id.
 */
export async function installForRun(
  folders: readonly string[],
  connect: () => Promise<Connection>,
  io: Pick<Io, "out" | "err" | "ask" | "interactive"> = processIo(),
): Promise<() => Promise<void>> {
  if (!io.interactive) throw new Error("--plugin-dir asks before a plugin runs: use a terminal");
  const installed: { readonly id: string; readonly origin?: string }[] = [];
  const remove = async (): Promise<void> => {
    if (installed.length === 0) return;
    const connection = await connect();
    try {
      const listing = await connection.extensions.list();
      for (const { id, ...from } of installed.splice(0)) {
        // A refused install may still have been stored, or not.
        if (listing.ok && !listing.installed.some((item) => item.id === id)) continue;
        const removed = await connection.extensions.remove(id, from);
        if (!removed.ok) io.err(`sypi: ${id} is still installed: ${removed.reason}\n`);
      }
    } finally {
      await connection.close();
    }
  };
  const connection = await connect();
  try {
    for (const path of folders) {
      const reviewed = await connection.extensions.review({ kind: "path", path });
      if (!reviewed.ok) throw new Error(`${path}: ${reviewed.reason}`);
      const { details, installedVersion, token } = reviewed.review;
      // Removing at the end of the run must never remove an install the person made.
      const listing = await connection.extensions.list();
      if (!listing.ok) throw new Error(`${path}: ${listing.reason}`);
      if (
        installedVersion !== undefined ||
        listing.installed.some((item) => item.id === details.id)
      ) {
        throw new Error(`${details.id} is already installed: remove it to run it from a folder`);
      }
      io.out(`${reviewText(reviewed.review)}\n`);
      const answer = await io.ask(`Use ${details.id} for this run? [y/N] `);
      if (!/^y(es)?$/iu.test(answer.trim())) throw new Error(`${details.id} was not approved`);
      const { id, origin } = details;
      // Noted first: an install can fail after the plugin was stored.
      installed.push({ id, ...(origin === undefined ? {} : { origin }) });
      const done = await connection.extensions.install(token);
      if (!done.ok) throw new Error(`${details.id}: ${done.reason}`);
    }
  } catch (error) {
    await remove();
    throw error;
  } finally {
    await connection.close();
  }
  return async () => {
    const ids = installed.map((item) => item.id).join(", ");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((done) => {
      timer = setTimeout(() => {
        io.err(`sypi: ${ids} may still be installed: sypi --plugin remove drops it\n`);
        done();
      }, REMOVE_MS);
    });
    await Promise.race([remove(), late]).finally(() => clearTimeout(timer));
  };
}
