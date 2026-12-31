import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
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
      if (client.get().ui[sessionId]?.draft === shown) client.setDraft(sessionId, "");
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

/** What windows of this folder that are gone left behind, oldest first, with the file each is in. */
function leftBehind(
  place: Place & { readonly own: ReadonlySet<string> },
): (Unsent & { readonly path: string })[] {
  const directory = folder(place.home);
  let names: string[];
  try {
    names = readdirSync(directory).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      const path = join(directory, name);
      const entry = parse(fileStorage(path).read() ?? "");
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

async function inSession(
  recorded: Pick<RecordedControl, "admissions"> | undefined,
  { sessionId, submissionId }: Unsent,
): Promise<boolean> {
  if (sessionId === undefined || submissionId === undefined) return false;
  if (recorded === undefined) throw new Error("this runtime cannot read stored sessions");
  let cursor: string | undefined;
  do {
    const page = await recorded.admissions(sessionId, cursor);
    if (page.items.some((row) => row.submissionId === submissionId)) return true;
    cursor = page.next;
  } while (cursor !== undefined);
  return false;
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
    let doubt: string | undefined;
    try {
      if (await inSession(recorded, entry)) {
        rmSync(entry.path, { force: true });
        continue;
      }
    } catch (error) {
      doubt = error instanceof Error ? error.message : String(error);
    }
    const sessionId = client.get().activeSessionId;
    if (sessionId === undefined) return;
    const held = holdUnsent(client, entry.text, { pictures: entry.pictures });
    // Looked up again at the next start, should this window end before it is sent.
    if (doubt !== undefined && entry.sessionId !== undefined && entry.submissionId !== undefined)
      held.goesAs(entry.sessionId, entry.submissionId);
    rmSync(entry.path, { force: true });
    keepAsDraft(client, sessionId, entry.text);
    held.back();
    postNotice(
      client,
      [
        doubt === undefined
          ? "A message was not sent before SyPi ended. It is in the message box."
          : `A message may not have been sent before SyPi ended. It is in the message box; look in session ${String(entry.sessionId)} before you send it again (${doubt}).`,
        ...(entry.pictures ? ["Its pictures were not kept: attach them again."] : []),
      ].join(" "),
    );
  }
}
