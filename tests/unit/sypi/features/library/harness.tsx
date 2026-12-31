import type {
  AdmissionRow,
  ControlResult,
  LibraryChange,
  LibraryControl,
  LibraryResult,
  LibrarySession,
  Paged,
  RecordedControl,
  RecoveryName,
  RuntimeControl,
  SavedMessageHit,
  StoredMessage,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../testing.tsx";
import { LIBRARY_OPEN } from "../../../../../apps/sypi/src/features/library/ids.ts";
import { libraryFeature } from "../../../../../apps/sypi/src/features/library/index.tsx";

export const CTRL = (key: string): string => `{Control>}${key}{/Control}`;
export const ALT = (key: string): string => `{Alt>}${key}{/Alt}`;
export const ALT_SHIFT = (key: string): string => `{Alt>}{Shift>}${key}{/Shift}{/Alt}`;
const pad = (n: number): string => String(n).padStart(3, "0");

/** A catalogue the test owns: updates apply to `sessions` and bump the revision, like the runtime. */
export class FakeLibrary implements LibraryControl {
  readonly updates: { id: string; change: LibraryChange }[] = [];
  /** Session ids whose update the runtime refuses, with its words. */
  readonly refuse = new Map<string, string>();
  /** Ids the runtime deleted, in order. */
  readonly removed: string[] = [];
  /** Session ids whose deletion the runtime refuses, with its words. */
  readonly refuseRemove = new Map<string, string>();
  /** What the runtime says beside a deletion it did. */
  readonly removeNotes = new Map<string, string>();
  /** Holds every update until released, to act while one is on its way. */
  gate: Promise<void> | undefined;
  sessions: LibrarySession[];
  recorded: RecordedControl | undefined;
  constructor(sessions: LibrarySession[], recorded?: RecordedControl) {
    this.sessions = sessions;
    this.recorded = recorded;
  }
  profileId = (): string | undefined => "p1";
  /** Holds `list` until released, to act while the library is still loading. */
  listGate: Promise<void> | undefined;
  list = async (): Promise<readonly LibrarySession[]> => {
    await this.listGate;
    return this.sessions;
  };
  remove = async (session: Pick<LibrarySession, "id">): Promise<ControlResult> => {
    const refused = this.refuseRemove.get(session.id);
    if (refused !== undefined) return { ok: false, reason: refused };
    this.removed.push(session.id);
    this.sessions = this.sessions.filter((item) => item.id !== session.id);
    const note = this.removeNotes.get(session.id);
    return note === undefined ? { ok: true } : { ok: true, note };
  };
  update = async (session: LibrarySession, change: LibraryChange): Promise<LibraryResult> => {
    await this.gate;
    this.updates.push({ id: session.id, change });
    const refused = this.refuse.get(session.id);
    if (refused !== undefined) return { ok: false, reason: refused };
    const next = { ...session, ...change, revision: String(Number(session.revision) + 1) };
    this.sessions = this.sessions.map((item) => (item.id === session.id ? next : item));
    return { ok: true, session: next };
  };
}

/** Saved admissions, messages and filters the test owns; lists come two to a page. */
export class FakeRecorded implements RecordedControl {
  readonly admissionReads: (string | undefined)[] = [];
  readonly previewReads: string[] = [];
  readonly searches: string[] = [];
  readonly filters: { profileId: string | null; state: RecoveryName | null }[] = [];
  readonly messageReads: string[] = [];
  admissionRows: Record<string, AdmissionRow[]> = {};
  previews: Record<string, string[] | undefined> = {};
  hits: SavedMessageHit[] = [];
  stored: Record<string, StoredMessage[]> = {};
  matchingIds: Record<string, string[]> = {};
  failFilter: string | undefined;
  /** Holds every search until released. */
  searchGate: Promise<void> | undefined;

  private page<T>(all: readonly T[], cursor: string | undefined): Paged<T> {
    const at = cursor === undefined ? 0 : Number(cursor);
    const items = all.slice(at, at + 2);
    return { items, next: at + 2 < all.length ? String(at + 2) : undefined };
  }
  admissions = (sessionId: string, cursor?: string): Promise<Paged<AdmissionRow>> => {
    this.admissionReads.push(cursor);
    return Promise.resolve(this.page(this.admissionRows[sessionId] ?? [], cursor));
  };
  preview = (submissionId: string): Promise<readonly string[] | undefined> => {
    this.previewReads.push(submissionId);
    return Promise.resolve(this.previews[submissionId]);
  };
  search = async (query: string, cursor?: string): Promise<Paged<SavedMessageHit>> => {
    this.searches.push(query);
    await this.searchGate;
    const found = this.hits.filter((hit) => hit.excerpt.includes(query));
    return this.page(found, cursor);
  };
  matching = (filter: {
    profileId: string | null;
    state: RecoveryName | null;
  }): Promise<ReadonlySet<string>> => {
    this.filters.push(filter);
    if (this.failFilter !== undefined) return Promise.reject(new Error(this.failFilter));
    return Promise.resolve(
      new Set(this.matchingIds[`${filter.profileId ?? ""}/${filter.state ?? ""}`] ?? []),
    );
  };
  /** First user message by session id. */
  openings: Record<string, string> = {};
  openingReads: string[] = [];
  opening = (sessionId: string): Promise<string | undefined> => {
    this.openingReads.push(sessionId);
    return Promise.resolve(this.openings[sessionId]);
  };
  recent = (sessionId: string, count: number): Promise<readonly StoredMessage[]> =>
    Promise.resolve((this.stored[`${sessionId}/`] ?? []).slice(-count));
  messages = (sessionId: string, submissionId?: string) => {
    this.messageReads.push(`${sessionId}/${submissionId ?? ""}`);
    const messages = this.stored[`${sessionId}/${submissionId ?? ""}`];
    return Promise.resolve(
      messages === undefined
        ? { ok: false as const, reason: "that session has no stored messages" }
        : { ok: true as const, messages },
    );
  };
}

export const fixture = (count: number): LibrarySession[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `s${pad(index + 1)}`,
    title: `Session ${pad(index + 1)}`,
    pinned: false,
    archived: false,
    profileId: "p1",
    sequence: String(index + 1),
    revision: "1",
  }));

const unmounts: (() => Promise<void>)[] = [];

/** Unmounts every library the test mounted; call from `afterEach`. */
export async function unmountLibraries(): Promise<void> {
  for (const undo of unmounts.splice(0)) await undo();
}

export async function mountLibrary(
  library: LibraryControl | null = new FakeLibrary(fixture(300)),
  settings: Record<string, Record<string, unknown>> = {},
  columns = 80,
) {
  const control = { library: library ?? undefined } as unknown as RuntimeControl;
  const m = await mountFeature(libraryFeature({ control }), ["transcript", "composer"], {
    settings,
    rows: 40,
    columns,
    before: ({ slots }) => {
      slots.declare("transcript", () => <span>TRANSCRIPT</span>);
      slots.declare("composer", () => <span>COMPOSER</span>);
    },
  });
  unmounts.push(() => m.view.unmount());
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  const open = async (): Promise<void> => {
    await m.actions.run(LIBRARY_OPEN);
    await m.settle();
  };
  /** Screen lines that list a session, top to bottom. */
  const rows = (): string[] =>
    m.view
      .frame()
      .split("\n")
      .filter((line) => /Session \d{3}|Release notes/u.test(line));
  return { ...m, keys, open, rows, frame: () => m.view.frame() };
}
