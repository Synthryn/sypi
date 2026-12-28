import { useEffect, useRef, type ReactElement } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import { withSystemMotion } from "../config/domains/progress.ts";
import type { SypiConfig } from "../config/schema.ts";
import type { Store } from "../state/create-store.ts";

/**
 * Reads the reduced-motion setting SyTUI applies (the system's, or `SYTUI_REDUCED_MOTION`): only the
 * engine knows it, so it is read from the width of a node that `motion-reduce:` collapses.
 */
export function SystemMotionProbe({
  config,
}: {
  readonly config: Store<SypiConfig>;
}): ReactElement {
  const node = useRef<DirectHandle>(null);
  const reduced = useRef<boolean | null>(null);
  const apply = (): void => {
    if (reduced.current !== null)
      config.set((now) => withSystemMotion(now, reduced.current === true));
  };
  // A rebuilt configuration starts from the built-in default again, so it is answered every time.
  useEffect(() => config.subscribe(apply));
  return (
    <div
      ref={node}
      aria-hidden
      className="absolute w-[1ch] h-[1px] pointer-events-none motion-reduce:w-0"
      onLayoutChange={() => {
        const width = node.current?.getRect()?.width;
        if (width === undefined) return;
        reduced.current = width === 0;
        apply();
      }}
    />
  );
}
