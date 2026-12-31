import { useEffect, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { GemMark } from "../../shell/gem-mark.tsx";
import { mix } from "../../theme/color.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { scaledMs, useTransition } from "../../ui/motion.ts";
import { useVeil } from "../../ui/modals-open.ts";
import { look } from "./timeline.ts";

const markRowsFor = (rows: number): number => Math.min(8, Math.max(3, Math.floor(rows / 4)));

/**
 * The intro over the app: a veil dims it, the mark springs in, the title rises under it, and they
 * leave together. It takes no pointer input and no focus, so typing and clicking go on beneath it,
 * and it calls `done` when it has gone.
 */
export function Launch({ done }: { readonly done: () => void }): ReactElement | null {
  const { config, theme } = useEnvironment();
  const { rows } = useRenderContext().viewport;
  useVeil();
  const p = useTransition(1, scaledMs(config, config.launch.durationMs), "in-out", 0);
  useEffect(() => {
    if (p >= 1) done();
  }, [p, done]);
  if (p >= 1) return null;
  const now = look(p, markRowsFor(rows));
  const { canvas, ink } = theme.colors;
  return (
    <div
      className="absolute inset-0 flex flex-col items-center justify-center"
      style={{ pointerEvents: "none" }}
    >
      <div className="absolute inset-0 bg-canvas" style={{ opacity: now.scrim }} />
      {now.markRows > 0 && (
        <div className="relative">
          <GemMark rows={now.markRows} />
        </div>
      )}
      <div className="relative" style={{ paddingTop: `${now.titleRise + 1}rem` }}>
        <span
          className={`${theme.typography.title} ${theme.typography.strong}`}
          style={{ color: mix(ink, canvas, now.titleOpacity) }}
        >
          {config.labels.title}
        </span>
      </div>
    </div>
  );
}
