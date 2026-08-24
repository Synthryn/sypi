import type * as PublicTypes from "./public-types.ts";
import { SytuiAppError } from "./errors.ts";
import type { SytuiAdvancedAppOptions, SytuiRenderOptions } from "./facade-types.ts";

export function mergeStyleEnvironments(
  appStyleEnvironment: PublicTypes.StyleEnvironment | undefined,
  renderStyleEnvironment: PublicTypes.StyleEnvironment | undefined,
): PublicTypes.StyleEnvironment | undefined {
  if (appStyleEnvironment === undefined && renderStyleEnvironment === undefined) return undefined;
  return Object.freeze({ ...appStyleEnvironment, ...renderStyleEnvironment });
}

export function resolveCanonicalRenderOptions(
  options: SytuiRenderOptions,
  theme: PublicTypes.SytuiTheme | undefined,
): SytuiRenderOptions {
  if (options.theme === undefined && theme === undefined) return options;
  return Object.freeze({ ...options, theme: options.theme ?? theme });
}

export function applyMouseCaptureStyle(
  styleEnvironment: PublicTypes.StyleEnvironment | undefined,
  advanced: SytuiAdvancedAppOptions | undefined,
): PublicTypes.StyleEnvironment | undefined {
  const policy = advanced?.mouseCapture ?? advanced?.environment?.mouseCapture;
  const capability = advanced?.environment?.capabilities?.mouse;
  const passthrough = policy === "passthrough" || capability === false;
  if (!passthrough) return styleEnvironment;
  if (styleEnvironment?.mouse === true) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message: "style mouse interaction requires negotiated terminal mouse capture",
      remedy: "remove styleEnvironment.mouse or request mouseCapture: capture",
    });
  }
  return Object.freeze({ ...styleEnvironment, mouse: false });
}
