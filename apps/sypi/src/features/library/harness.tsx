import type {
  LibraryChange,
  LibraryControl,
  LibraryResult,
  LibrarySession,
  RuntimeControl,
} from "../../runtime/control.ts";
import { mountFeature } from "../testing.tsx";
import { LIBRARY_OPEN, libraryFeature } from "./index.tsx";

export const CTRL = (key: string): string => `{Control>}${key}{/Control}`;
const pad = (n: number): string => String(n).padStart(3, "0");

/** A catalogue the test owns: updates apply to `sessions` and bump the revision, like the runtime. */
export class FakeLibrary implements LibraryControl {
  readonly updates: { id: string; change: LibraryChange }[] = [];
  sessions: LibrarySession[];
  constructor(sessions: LibrarySession[]) {
    this.sessions = sessions;
  }
  list = (): Promise<readonly LibrarySession[]> => Promise.resolve(this.sessions);
  update = (session: LibrarySession, change: LibraryChange): Promise<LibraryResult> => {
    this.updates.push({ id: session.id, change });
    const next = { ...session, ...change, revision: String(Number(session.revision) + 1) };
    this.sessions = this.sessions.map((item) => (item.id === session.id ? next : item));
    return Promise.resolve({ ok: true, session: next });
  };
}

export const fixture = (count: number): LibrarySession[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `s${pad(index + 1)}`,
    title: `Session ${pad(index + 1)}`,
    pinned: false,
    archived: false,
    sequence: String(index + 1),
    revision: "1",
  }));

const unmounts: (() => Promise<void>)[] = [];

/** Unmounts every library the test mounted; call from `afterEach`. */
export async function unmountLibraries(): Promise<void> {
  for (const undo of unmounts.splice(0)) await undo();
}

export async function mountLibrary(library: LibraryControl | null = new FakeLibrary(fixture(300))) {
  const control = { library: library ?? undefined } as unknown as RuntimeControl;
  const m = await mountFeature(libraryFeature({ control }), ["transcript", "composer"], {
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
