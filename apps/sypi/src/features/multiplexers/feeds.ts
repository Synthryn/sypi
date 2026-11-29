import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { RuntimeEntry } from "../../runtime/adapter.ts";
import type { SubagentSource } from "../../runtime/subagents.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Spawn } from "./drivers.ts";

/** What a native pane runs to follow `file`. */
export const followCommand = (file: string): Pick<Spawn, "command" | "args"> => ({
  command: "tail",
  args: ["-n", "+1", "-f", file],
});

const CHUNK = 65_536;

/**
 * Files a native pane can follow: a job's output and a child agent's transcript are SyPi's own
 * data, so each is mirrored into a private temporary file while its pane is open. Everything
 * written is what the client already shows (redacted); `dispose` stops every feed and deletes them.
 */
export interface Feeds {
  /** The file mirroring job `id`'s output; the pane that follows it is the caller's to open. */
  job(id: string): string | undefined;
  /** The file mirroring child agent `id`'s transcript. */
  agent(id: string): string | undefined;
  dispose(): void;
}

function entryText(entry: RuntimeEntry): string {
  const head = entry.tool === undefined ? entry.kind : `${entry.kind} ${entry.tool}`;
  return `\n── ${head}${entry.title === undefined ? "" : ` · ${entry.title}`} ──\n`;
}

export function createFeeds(deps: {
  readonly client: ClientStore | undefined;
  readonly control: RuntimeControl | undefined;
  readonly source: SubagentSource | undefined;
}): Feeds {
  let dir: string | undefined;
  const stops: (() => void)[] = [];
  const fileFor = (name: string): string => {
    dir ??= mkdtempSync(join(tmpdir(), "sypi-mux-")); // mode 0700 by default
    const file = join(dir, `${name.replaceAll(/[^\w.-]/gu, "_")}.log`);
    writeFileSync(file, "", { mode: 0o600 });
    return file;
  };

  return {
    job(id) {
      const { client, control } = deps;
      if (client === undefined || control?.jobOutput === undefined) return undefined;
      const file = fileFor(`job-${id}`);
      let offset = 0;
      let pumping = false;
      let again = false;
      const pump = async (): Promise<void> => {
        if (pumping) {
          again = true;
          return;
        }
        pumping = true;
        try {
          do {
            again = false;
            for (;;) {
              const job = client.get().entities.jobs[id];
              if (job === undefined || offset >= job.outputBytes) break;
              const read = await control.jobOutput?.(id, offset, CHUNK);
              if (read === undefined || !read.ok || read.range.text === "") break;
              appendFileSync(file, read.range.text);
              offset = read.range.nextOffset;
            }
          } while (again);
        } finally {
          pumping = false;
        }
      };
      stops.push(client.subscribe(() => void pump()));
      void pump();
      return file;
    },
    agent(id) {
      const { source } = deps;
      if (source === undefined) return undefined;
      const file = fileFor(`agent-${id}`);
      const seen = new Map<string, string>();
      const sync = (): void => {
        const agent = source.agents.get().find((candidate) => candidate.id === id);
        for (const entry of agent?.transcript ?? []) {
          const before = seen.get(entry.id);
          if (before === undefined) appendFileSync(file, `${entryText(entry)}${entry.content}`);
          else if (entry.content.startsWith(before)) {
            appendFileSync(file, entry.content.slice(before.length));
          } else appendFileSync(file, `\n── ${entry.kind} (updated) ──\n${entry.content}`);
          seen.set(entry.id, entry.content);
        }
      };
      stops.push(source.agents.subscribe(sync));
      sync();
      return file;
    },
    dispose() {
      for (const stop of stops.splice(0)) stop();
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    },
  };
}
