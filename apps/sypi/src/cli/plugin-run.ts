import type { ExtensionsSource } from "../runtime/extensions.ts";
import { reviewText } from "./plugin-review.ts";
import { processIo, type Io } from "./shared-io.ts";

interface Connection {
  readonly extensions: ExtensionsSource;
  close(): Promise<void>;
}

/**
 * `--plugin-dir` with SDK plugin folders: each is reviewed and confirmed in the terminal, installed,
 * and removed by the returned function when the run ends.
 * shortcut: a killed process leaves the plugin installed and listed; `sypi --plugin remove` drops it.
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
      for (const { id, ...from } of installed.splice(0)) {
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
      if (installedVersion !== undefined) {
        throw new Error(`${details.id} is already installed: remove it to run it from a folder`);
      }
      io.out(`${reviewText(reviewed.review)}\n`);
      const answer = await io.ask(`Use ${details.id} for this run? [y/N] `);
      if (!/^y(es)?$/iu.test(answer.trim())) throw new Error(`${details.id} was not approved`);
      const done = await connection.extensions.install(token);
      if (!done.ok) throw new Error(`${details.id}: ${done.reason}`);
      const { id, origin } = details;
      installed.push({ id, ...(origin === undefined ? {} : { origin }) });
    }
  } catch (error) {
    await remove();
    throw error;
  } finally {
    await connection.close();
  }
  return remove;
}
