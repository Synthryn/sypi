import { useEffect, useState, type ReactElement } from "react";
import { useApp, type AppServices, type SytuiInputKeyEvent } from "@synthryn/sytui";
import { chordOf } from "../features/settings/panels/chords.ts";
import { formatChord } from "./chord-text.ts";
import { useEnvironment } from "../theme/context.tsx";

const listeners = new Set<(chord: string) => void>();

/** Every key the app reads, before the keymap routes it; never takes it. */
export function noteKey(event: Pick<SytuiInputKeyEvent, "key" | "modifiers" | "eventType">): false {
  if (event.eventType === "release") return false;
  const chord = chordOf({ ...event, shortcutKey: event.key });
  if (chord !== undefined) for (const listener of listeners) listener(chord);
  return false;
}

/** Hears each pressed (and repeated) key as a chord, wherever the focus is; returns the way to stop. */
export function hearKeys(listener: (chord: string) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The keys of a sequence that waits for its next one. SyTUI says whether one waits. */
export function ChordHint({ pending }: { readonly pending?: () => boolean }): ReactElement | null {
  // On the running app only: a tree drawn without one (tests) has no keymap to wait on.
  const app: ReturnType<typeof useApp> & Pick<AppServices, "chordPending"> = useApp();
  const { config } = useEnvironment();
  const [strokes, setStrokes] = useState<readonly string[]>([]);
  const waiting = strokes.length > 0;
  useEffect(() => {
    const isPending = pending ?? app.chordPending;
    if (isPending === undefined) return;
    // The keymap has routed the key by the next turn of the event loop.
    const heard = (chord: string): void => {
      setTimeout(() => setStrokes((held) => (isPending() ? [...held, chord] : [])), 0);
    };
    listeners.add(heard);
    // A sequence that times out sends no key: look while one is shown.
    const poll = waiting
      ? setInterval(() => {
          if (!isPending()) setStrokes([]);
        }, 100)
      : undefined;
    return () => {
      listeners.delete(heard);
      clearInterval(poll);
    };
  }, [app, pending, waiting]);
  if (!waiting) return null;
  return (
    <div className="absolute bottom-0 right-0 bg-mist text-ink px-1">
      {config.keys.chordHint.replace("{keys}", () => formatChord(strokes.join(" ")))}
    </div>
  );
}
