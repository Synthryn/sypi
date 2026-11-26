import { useEnvironment } from "../../theme/context.tsx";
import { glyphTones, type Tone } from "./text.ts";

/** The status glyphs the settings name; cheap enough to rebuild on every draw. */
export function useTones(): ReadonlyMap<string, Tone> {
  return glyphTones(useEnvironment().config.pluginViews);
}
