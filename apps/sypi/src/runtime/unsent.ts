import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { diagnostics } from "../diagnostics.ts";
import { fileStorage } from "../features/ledger/file-storage.ts";
import type { ClientStore } from "../state/client-store.ts";
import { keepAsDraft } from "../state/keep-draft.ts";
import { postNotice } from "../state/notice.ts";
import type { RecordedControl } from "./control.ts";
import { windowId } from "./window-id.ts";

// A message on its way is no longer in the message box and not yet in the session. Until the runtime
// answered it is kept in a file, so that it is not lost with this process. The next start in the
// folder looks for it in its session, and puts it back in the message box when it is not there.

interface Place {
  readonly home: string;
  /** The state folder of the runtime the messages go to. */
  readonly state: string;
  readonly workspace: () => string;
  /** While true nothing is written: a file would outlive the private session. */
  readonly private: () => boolean;
}

interface Unsent {
  readonly pid: number;
  readonly window: string;
  readonly state: string;
  readonly workspace: string;
  readonly at: number;
  readonly text: string;
  /** Pictures went with it, which are not kept. */
  readonly pictures: boolean;
  /** Set once it was handed to the runtime, which knows it by these. */
  readonly sessionId?: string;
  readonly submissionId?: string;
}

/** A message from Enter until the runtime has it, or until it has left the message box again. */
export interface Unanswered {
  /** Runs what sends it; `travelling` answers with this message in there. */
  send<T>(run: () => T): T;
  goesAs(sessionId: string, submissionId: string): void;
  /** The runtime has it, or it needs no keeping any more. */
  done(): void;
  /** It went back to the message box: kept until it is sent from there or deleted. */
  back(): void;
  /** The runtime had it after all, so it leaves the message box. */
  arrived(sessionId: string): void;
}

/** Per client, where it keeps them, and the files of its own that are still held. */
const places = new WeakMap<ClientStore, Place & { readonly own: Set<string> }>();
const onItsWay = new AsyncLocalStorage<Unanswered>();
const folder = (home: string): string => join(home, "unsent");

export const keepUnsent = (client: ClientStore, place: Place): void =>
  void places.set(client, { ...place, own: new Set() });

/** The message being sent by the calling code. */
export const travelling = (): Unanswered | undefined => onItsWay.getStore();

/** Keeps `text`, which the message box shows as `shown`. */
export function holdUnsent(
  client: ClientStore,
  text: string,
  { shown = text, pictures = false }: { shown?: string; pictures?: boolean } = {},
): Unanswered {
  const place = places.get(client);
  const path =
    place === undefined || place.private() || text.trim() === ""
      ? undefined
      : join(folder(place.home), `${randomUUID()}.json`);
  let entry: Unsent | undefined =
    place === undefined || path === undefined
      ? undefined
      : {
          pid: process.pid,
          window: windowId(),
          state: place.state,
          workspace: place.workspace(),
          at: Date.now(),
          text,
          pictures,
        };
  const write = (): void => {
    if (path === undefined || entry === undefined) return;
    place?.own.add(path);
    try {
      fileStorage(path).write(JSON.stringify(entry));
    } catch (error) {
      diagnostics.report(`a message on its way could not be kept on disk: ${String(error)}`);
    }
  };
  write();
  let stop: (() => void) | undefined;
  const held: Unanswered = {
    send: (run) => onItsWay.run(held, run),
    goesAs(sessionId, submissionId) {
      if (entry === undefined) return;
      entry = { ...entry, sessionId, submissionId };
      write();
    },
    done() {
      stop?.();
      entry = undefined;
      if (path === undefined) return;
      place?.own.delete(path);
      rmSync(path, { force: true });
    },
    back() {
      if (entry === undefined || stop !== undefined) return;
      let seen = false;
      const look = (): void => {
        const there = Object.values(client.get().ui).some((ui) => ui.draft.includes(shown));
        if (seen && !there) held.done();
        seen ||= there;
      };
      stop = client.subscribe(look);
      look();
    },
    arrived(sessionId) {
      held.done();
      const draft = client.get().ui[sessionId]?.draft ?? "";
      // What was typed behind it stays.
      if (draft.startsWith(shown))
        client.setDraft(sessionId, draft.slice(shown.length).trimStart());
    },
  };
  return held;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function parse(text: string): Unsent | undefined {
  try {
    const value = JSON.parse(text) as Unsent;
    return typeof value.text === "string" && typeof value.pid === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The process a file's name ends in: the one that took it over, or that was writing it. */
const processIn = (name: string): number | undefined => {
  const pid = /\.(\d+)\.(?:json|tmp)$/u.exec(name)?.[1];
  return pid === undefined ? undefined : Number(pid);
};

/** Runs `step` on a kept file; one that cannot be used is reported and stays where it is. */
function tryFile<T>(path: string, step: () => T): T | undefined {
  try {
    return step();
  } catch (error) {
    // Another window was faster.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      diagnostics.report(`a message kept in ${path} could not be restored: ${String(error)}`);
    return undefined;
  }
}

/** What windows of this folder that are gone left behind, oldest first, with the file each is in. */
function leftBehind(
  place: Place & { readonly own: ReadonlySet<string> },
): (Unsent & { readonly path: string })[] {
  const directory = folder(place.home);
  let names: string[];
  try {
    names = readdirSync(directory).filter((name) => {
      const owner = processIn(name);
      return owner === undefined || !alive(owner);
    });
  } catch {
    return [];
  }
  // Half-written by a process that ended meanwhile.
  for (const name of names.filter((entry) => entry.endsWith(".tmp"))) {
    const path = join(directory, name);
    tryFile(path, () => rmSync(path, { force: true }));
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      const path = join(directory, name);
      const entry = parse(tryFile(path, () => fileStorage(path).read()) ?? "");
      return entry === undefined ? [] : [{ ...entry, path }];
    })
    .filter(
      (entry) =>
        entry.state === place.state &&
        entry.workspace === place.workspace() &&
        !place.own.has(entry.path) &&
        // After `/restart` the window's earlier process waits for this one to end.
        (entry.window === windowId() || !alive(entry.pid)),
    )
    .toSorted((a, b) => a.at - b.at);
}

/** Takes the file over, so that no other start restores it too; its new path, if it was still there. */
function claim(path: string): string | undefined {
  const claimed = join(dirname(path), `${randomUUID()}.${process.pid}.json`);
  return tryFile(path, () => {
    renameSync(path, claimed);
    return claimed;
  });
}

/** Whether the session has the message; `unknown` when it has none at all, as a deleted one. */
async function inSession(
  recorded: Pick<RecordedControl, "admissions"> | undefined,
  { sessionId, submissionId }: Unsent,
): Promise<"yes" | "no" | "unknown"> {
  if (sessionId === undefined || submissionId === undefined) return "no";
  if (recorded === undefined) throw new Error("this runtime cannot read stored sessions");
  let cursor: string | undefined;
  let empty = true;
  do {
    const page = await recorded.admissions(sessionId, cursor);
    if (page.items.some((row) => row.submissionId === submissionId)) return "yes";
    empty &&= page.items.length === 0;
    cursor = page.next;
  } while (cursor !== undefined);
  return empty ? "unknown" : "no";
}

/** What became of a message that is put back, as far as it is known. */
function lostWords({ sessionId }: Unsent, gone: boolean, doubt: string | undefined): string {
  if (gone)
    return "A message may not have been sent before SyPi ended: its session holds no messages. It is in the message box.";
  return doubt === undefined
    ? "A message was not sent before SyPi ended. It is in the message box."
    : `A message may not have been sent before SyPi ended. It is in the message box; look in session ${String(sessionId)} before you send it again (${doubt}).`;
}

/** Puts what an earlier window of the folder could not send into the message box of the open session. */
export async function restoreUnsent(
  client: ClientStore,
  recorded: Pick<RecordedControl, "admissions"> | undefined,
): Promise<void> {
  const place = places.get(client);
  if (place === undefined || place.private()) return;
  // Newest first: each goes in front of what the message box holds.
  for (const entry of leftBehind(place).toReversed()) {
    const path = claim(entry.path);
    if (path === undefined) continue;
    let doubt: string | undefined;
    let gone = false;
    try {
      const found = await inSession(recorded, entry);
      if (found === "yes") {
        rmSync(path, { force: true });
        continue;
      }
      gone = found === "unknown";
    } catch (error) {
      doubt = error instanceof Error ? error.message : String(error);
    }
    const sessionId = client.get().activeSessionId;
    if (sessionId === undefined) return;
    const held = holdUnsent(client, entry.text, { pictures: entry.pictures });
    // Looked up again at the next start, should this window end before it is sent.
    if (
      (gone || doubt !== undefined) &&
      entry.sessionId !== undefined &&
      entry.submissionId !== undefined
    )
      held.goesAs(entry.sessionId, entry.submissionId);
    rmSync(path, { force: true });
    keepAsDraft(client, sessionId, entry.text);
    held.back();
    postNotice(
      client,
      [
        lostWords(entry, gone, doubt),
        ...(entry.pictures ? ["Its pictures were not kept: attach them again."] : []),
      ].join(" "),
    );
  }
}
