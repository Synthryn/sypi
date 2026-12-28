import { useEffect, useRef, useState, type ReactElement } from "react";
import { join } from "node:path";
import { sypiHome } from "../../config/home.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ImageView, undrawable } from "../images/view.tsx";
import type { Drawn } from "./draw.ts";
import type { Kind } from "./engine/render.ts";
import { openImage } from "../images/open.ts";
import type { CodeBlock } from "../transcript/code-blocks.ts";
import { fill } from "../../text/template.ts";

const KINDS: Readonly<Record<string, Kind>> = {
  mermaid: "mermaid",
  dot: "dot",
  graphviz: "dot",
  gv: "dot",
  plantuml: "plantuml",
  puml: "plantuml",
  svg: "svg",
};

/** The diagram language a fence names, or nothing for any other code. */
export const diagramKind = (language: string): Kind | undefined => KINDS[language];

/**
 * A diagram block as a picture, drawn by the renderer module (loaded the first time a block needs
 * it), with a button that swaps it for its source. Whatever cannot be drawn stays `code`, with the
 * reason above it: renderer missing, bad source, too large, no graphics on this route.
 */
export function DiagramBlock({
  kind,
  block,
  code,
}: {
  readonly kind: Kind;
  readonly block: CodeBlock;
  /** The block as code, drawn by the caller. */
  readonly code: ReactElement;
}): ReactElement {
  const { config, theme, graphics } = useEnvironment();
  const t = config.diagrams;
  const { colors } = theme;
  const [source, setSource] = useState<boolean | undefined>(undefined);
  const [drawn, setDrawn] = useState<Drawn | undefined>(undefined);
  const wanted =
    graphics && config.images.enabled && t[kind] && block.code.length <= t.maxSourceChars;
  // Every setting and colour that changes the picture; a change elsewhere must not redraw it.
  // The effect reads the live settings and theme through this ref; `look` decides when to redraw.
  const latest = useRef({ t, theme });
  useEffect(() => {
    latest.current = { t, theme };
  });
  const look = JSON.stringify([
    t.scale,
    t.maxWidth,
    t.maxHeight,
    t.maxSourceChars,
    t.mermaidEngine,
    t.mmdcPath,
    t.dotPath,
    t.plantumlPath,
    t.svgPath,
    t.mmdcBrowserConfig,
    t.mmdcSandbox,
    t.timeoutSeconds,
    t.cacheMegabytes,
    theme.scheme,
    colors.canvas,
    colors.surface,
    colors.raised,
    colors.ink,
    colors.subtle,
    colors.border,
    colors.accent,
  ]);
  useEffect(() => {
    if (!wanted) return undefined;
    const controller = new AbortController();
    setDrawn(undefined);
    const live = latest.current;
    void (async () => {
      const { drawDiagram } = await import("./draw.ts");
      const done = await drawDiagram(
        kind,
        block.code,
        live.t,
        live.theme,
        join(sypiHome(), "cache", "diagrams"),
        controller.signal,
      );
      if (!controller.signal.aborted) setDrawn(done);
    })();
    return () => controller.abort();
    // `look` stands for the settings and theme read above.
  }, [wanted, kind, block.code, look]);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  if (!wanted)
    // A terminal view without graphics says why the block stayed code; a choice made in Settings does not.
    return !graphics && config.images.enabled && t[kind] ? (
      <div className="flex flex-col w-full">
        <span className="text-subtle break-words">{fill(t.notDrawn, { why: t.cellRoute })}</span>
        {code}
      </div>
    ) : (
      code
    );
  if (drawn === undefined) {
    // The picture's size is unknown until drawn: hold about a row per source line, so the
    // transcript does not jump much when it arrives.
    const reserved = Math.min(t.rows, Math.max(3, block.code.trim().split("\n").length));
    return (
      <div className={`flex flex-col w-full shrink-0 h-[${reserved}rem]`}>
        <span className="text-subtle">{t.drawing}</span>
      </div>
    );
  }
  const why = drawn.ok ? undrawable(drawn.image, config.images) : drawn.reason;
  if (!drawn.ok || why !== undefined)
    return (
      <div className="flex flex-col w-full">
        <span className="text-subtle break-words">{fill(t.notDrawn, { why: why ?? "" })}</span>
        {code}
      </div>
    );
  const showing = source ?? t.showSource;
  return (
    <div className="flex flex-col w-full">
      <div
        className={`flex flex-row w-full items-center justify-between ${theme.spacing[config.density].gap}`}
      >
        <span className={`${theme.typography.chrome} text-subtle`}>
          {config.copy.showLanguage && !showing ? block.language : " "}
        </span>
        <div className={`flex flex-row shrink-0 ${theme.spacing[config.density].gap}`}>
          <Button
            testId="diagram-open"
            label={t.openLarger}
            variant="quiet"
            size="compact"
            iconOnly={false}
            onPress={() =>
              void openImage(drawn.image, undefined).then((result) =>
                setFailure(result.ok ? undefined : result.reason),
              )
            }
          />
          <Button
            testId="diagram-source-toggle"
            label={showing ? t.diagramLabel : t.sourceLabel}
            variant="quiet"
            size="compact"
            iconOnly={false}
            onPress={() => setSource(!showing)}
          />
        </div>
      </div>
      {failure !== undefined && <span className="text-danger break-words">{failure}</span>}
      {showing ? code : <ImageView image={drawn.image} columns={t.columns} rows={t.rows} />}
    </div>
  );
}
