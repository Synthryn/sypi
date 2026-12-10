import type { SessionUsage } from "../../runtime/control.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { createStore } from "../../state/create-store.ts";
import {
  realSources,
  type Battery,
  type Git,
  type Load,
  type Sources,
  type Versions,
} from "./sources.ts";

/** Session spend as the runtime's receipts total it. */
export interface Cost {
  /** US dollars the providers reported; `null` while none did. */
  readonly usd: number | null;
  readonly tokens: number;
  readonly input: number;
  readonly output: number;
  /** Input tokens served from the provider's cache; `null` while none reported. */
  readonly cacheRead: number | null;
}

export interface Timing {
  readonly start: number;
  readonly end: number | null;
  readonly spent: number;
  readonly baseline: number | null;
}

/** What the machine segments last read; a missing key is hidden (not read yet, or unavailable). */
export interface Readings {
  readonly git?: Git;
  readonly cost?: Cost;
  readonly load?: Load;
  readonly battery?: Battery;
  readonly versions?: Versions;
  /** The open session's runs: the newest turn's start and end (`null` while running), the time of the turns that ended, and the output tokens counted when it began. */
  readonly timing?: Timing;
}
type Key = Exclude<keyof Readings, "timing">;

/** Segments that read what another segment's key reads. */
const READS_FOR: Readonly<Record<string, Key>> = { tokens: "cost", cache: "cost", rate: "cost" };

const MINUTE = 60_000;

export interface ProbeDeps {
  readonly client: ClientStore;
  readonly app: AppStore;
  /** Totals of the open session's requests; absent when the runtime keeps none. */
  readonly usage?: (() => Promise<SessionUsage | undefined>) | undefined;
  readonly sources?: Sources;
  /** `git.enabled`: off, the git segment reads nothing. */
  readonly git?: () => boolean;
  readonly now?: () => number;
}

const workspace = (d: ProbeDeps): string | undefined => d.app.get().runtime?.workspace;

/**
 * Reads what the git, cost, load, battery and tool-version segments show, and only while one of
 * them is on the bar. Nothing here is a timer: git and cost are read when the segment first shows,
 * when a run ends, and when the workspace or session changes; versions once per workspace; load
 * and battery when the bar's shared minute tick passes (`refresh`).
 */
export function createProbes() {
  const readings = createStore<Readings>({});
  /** Keys whose first read came back (with a value or none); the bar holds a placeholder until then. */
  const answered = createStore<ReadonlySet<Key>>(new Set());
  const answer = (key: Key, done: boolean): void =>
    answered.set((all) => {
      if (all.has(key) === done) return all;
      const next = new Set(all);
      if (done) next.add(key);
      else next.delete(key);
      return next;
    });
  const owners = new Map<symbol, ReadonlySet<Key>>();
  let deps: ProbeDeps | undefined;
  /** Newest read per key; an older answer arriving late is dropped. */
  const serial = new Map<Key, number>();
  const busy = new Set<Key>();
  const again = new Set<Key>();
  let minute = -1;
  let spent = 0;
  const started = new Map<string, number>();
  const settled = new Set<string>();

  const wants = (key: Key): boolean => [...owners.values()].some((keys) => keys.has(key));
  const put = <K extends Key>(key: K, value: Readings[K] | null): void =>
    readings.set((all) => {
      if (value === null || value === undefined) {
        if (all[key] === undefined) return all;
        const { [key]: _gone, ...rest } = all;
        return rest;
      }
      return JSON.stringify(all[key]) === JSON.stringify(value) ? all : { ...all, [key]: value };
    });

  /** Runs `read` for `key` now; a request arriving meanwhile reads once more afterwards. */
  function read<K extends Key>(
    key: K,
    probe: (d: ProbeDeps) => Promise<Readings[K] | null> | Readings[K] | null,
  ): void {
    const d = deps;
    if (d === undefined || !wants(key)) return;
    if (busy.has(key)) {
      again.add(key);
      return;
    }
    busy.add(key);
    const mine = (serial.get(key) ?? 0) + 1;
    serial.set(key, mine);
    void Promise.resolve()
      .then(() => probe(d))
      .catch(() => null)
      .then((value) => {
        busy.delete(key);
        if (deps === d && serial.get(key) === mine && wants(key)) {
          put(key, value);
          answer(key, true);
        }
        if (again.delete(key)) read(key, probe);
        return undefined;
      });
  }

  const sources = (): Sources => deps?.sources ?? realSources;
  const reads = {
    git: () =>
      read("git", async (d) => {
        const at = workspace(d);
        return at === undefined || d.git?.() === false ? null : sources().git(at);
      }),
    cost: () =>
      read("cost", async (d) => {
        const totals = await d.usage?.();
        if (totals === undefined) return null;
        const input = totals.input.value ?? 0;
        const output = totals.output.value ?? 0;
        const cacheRead = totals.cacheRead?.value ?? null;
        return input + output === 0 && totals.cost.value === null
          ? null
          : { usd: totals.cost.value, tokens: input + output, input, output, cacheRead };
      }),
    versions: () =>
      read("versions", async (d) => {
        const at = workspace(d);
        return at === undefined ? null : sources().versions(at);
      }),
    load: () => read("load", () => sources().load()),
    battery: () => read("battery", () => sources().battery()),
  } satisfies Record<Key, () => void>;

  /** Marks the minute that was just read, so the tick effect does not read it again. */
  const stamp = (): void => {
    minute = Math.floor((deps?.now ?? Date.now)() / MINUTE);
  };

  return {
    readings,
    answered,
    /** Whether segment `id` waits on its first read, so the bar shows a placeholder in its place. */
    waiting: (id: string, done: ReadonlySet<Key>): boolean => {
      const key = READS_FOR[id] ?? id;
      return key in reads && !done.has(key as Key);
    },
    /** What `owner` (one status line on screen) lists; reads each segment that just became wanted. */
    show(owner: symbol, ids: readonly string[]): void {
      const before = new Set(Object.keys(reads).filter((key) => wants(key as Key)));
      const keys = new Set(
        ids.map((id) => READS_FOR[id] ?? id).filter((id): id is Key => id in reads),
      );
      if (keys.size === 0) owners.delete(owner);
      else owners.set(owner, keys);
      for (const key of Object.keys(reads) as Key[]) {
        if (!wants(key)) {
          serial.set(key, (serial.get(key) ?? 0) + 1);
          busy.delete(key);
          again.delete(key);
          put(key, null);
          answer(key, false);
        } else if (!before.has(key)) reads[key]();
      }
      if (!before.has("load") && !before.has("battery")) stamp();
    },
    /** `git.enabled` changed: reads the branch now, or drops it. */
    rereadGit: () => reads.git(),
    /** The bar's minute tick passed: read load and battery again, once per minute. */
    refresh(): void {
      const at = Math.floor((deps?.now ?? Date.now)() / MINUTE);
      if (at === minute) return;
      minute = at;
      reads.load();
      reads.battery();
    },
    /** Starts following runs, the session and the workspace; the result stops it and clears the readings. */
    attach(next: ProbeDeps): () => void {
      deps = next;
      const { client, app } = next;
      let runs = client.get().entities.runs;
      let session = client.get().activeSessionId;
      let at = workspace(next);
      let ended = new Set(
        Object.values(runs)
          .filter((r) => r.status !== "running")
          .map((r) => r.id),
      );
      for (const id of ended) settled.add(id);
      const clock = next.now ?? Date.now;
      const resetTiming = (): void => {
        spent = 0;
        readings.set(({ timing: _gone, ...rest }) => rest);
      };
      /** Times the open session's runs: when the newest began and ended, and the total of those that ended. */
      const follow = (state: ClientState): void => {
        for (const run of Object.values(state.entities.runs)) {
          if (run.sessionId !== session) continue;
          const when = clock();
          if (run.status === "running" && !started.has(run.id)) {
            started.set(run.id, when);
            const baseline = readings.get().cost?.output ?? null;
            readings.set((all) => ({
              ...all,
              timing: { start: when, end: null, spent, baseline },
            }));
          } else if (run.status !== "running" && started.has(run.id) && !settled.has(run.id)) {
            settled.add(run.id);
            const start = started.get(run.id) ?? when;
            spent += when - start;
            readings.set((all) => ({
              ...all,
              timing: { start, end: when, spent, baseline: all.timing?.baseline ?? null },
            }));
          }
        }
      };
      follow(client.get());
      const stopClient = client.subscribe(() => {
        const state = client.get();
        if (state.activeSessionId !== session) {
          session = state.activeSessionId;
          resetTiming();
          reads.cost();
        }
        if (state.entities.runs === runs) return;
        runs = state.entities.runs;
        follow(state);
        const done = new Set(
          Object.values(runs)
            .filter((r) => r.status !== "running")
            .map((r) => r.id),
        );
        const fresh = [...done].some((id) => !ended.has(id));
        ended = done;
        if (fresh) {
          reads.git();
          reads.cost();
        }
      });
      const stopApp = app.subscribe(() => {
        const now = workspace(next);
        if (now === at) return;
        at = now;
        reads.git();
        reads.versions();
      });
      return () => {
        stopClient();
        stopApp();
        deps = undefined;
        for (const key of Object.keys(reads) as Key[]) serial.set(key, (serial.get(key) ?? 0) + 1);
        busy.clear();
        again.clear();
        readings.set({});
        answered.set(new Set());
      };
    },
  };
}

/** The one set of readings of this client; the status line feature attaches it. */
export const probes = createProbes();
