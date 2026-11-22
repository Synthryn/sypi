import {
  replayEventProjection,
  type EventProjection,
} from "../../../../../packages/protocol/src/event-contract.ts";
import { createStore, type Store } from "../../state/store.ts";
import type { FixtureEntry, FixtureRuntime } from "./runtime.ts";

/** What the client has after attaching: the projection the real client replays, plus the transcript. */
export interface FixtureSnapshot {
  readonly profile: { readonly id: string; readonly label: string };
  readonly projection: EventProjection;
  readonly transcript: readonly FixtureEntry[];
}

/** Replays the fixture's frames through the same projection the client uses and keeps the transcript. */
export function attachFixture(
  runtime: FixtureRuntime,
  label = "Fixture",
): { readonly snapshot: Store<FixtureSnapshot>; stop(): void } {
  const { snapshotFrame, transcript: initial } = runtime.initial();
  const first = replayEventProjection(snapshotFrame, []);
  if (first.status !== "applied") throw new Error(`fixture snapshot rejected: ${first.status}`);
  const frames: Uint8Array[] = [];
  const index = new Map(initial.map((entry, position) => [entry.id, position]));
  const snapshot = createStore<FixtureSnapshot>({
    profile: { id: "fixture-profile", label },
    projection: first.projection,
    transcript: initial,
  });
  const stop = runtime.subscribe((output) => {
    if (output.kind === "entry") {
      const position = index.get(output.entry.id);
      snapshot.set((current) => {
        if (position === undefined) {
          index.set(output.entry.id, current.transcript.length);
          return { ...current, transcript: [...current.transcript, output.entry] };
        }
        const transcript = current.transcript.with(position, output.entry);
        return { ...current, transcript };
      });
      return;
    }
    frames.push(output.frame);
    const replay = replayEventProjection(snapshotFrame, frames);
    if (replay.status !== "applied") throw new Error(`fixture event rejected: ${replay.status}`);
    snapshot.set((current) => ({ ...current, projection: replay.projection }));
  });
  return { snapshot, stop };
}
