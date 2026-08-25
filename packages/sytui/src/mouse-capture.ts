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
  const capability = routeMouseCapability(advanced);
  const negotiatedCapability = policy === "passthrough" ? false : capability;
  if (
    negotiatedCapability !== undefined &&
    styleEnvironment?.mouse !== undefined &&
    styleEnvironment.mouse !== negotiatedCapability
  ) {
    throw new SytuiAppError({
      code: "SYTUI_APP_INVALID_STATE",
      message: negotiatedCapability
        ? "style mouse interaction must match negotiated terminal mouse capture"
        : "style mouse interaction requires negotiated terminal mouse capture",
      remedy: "remove styleEnvironment.mouse or align it with host-negotiated mouse capture",
    });
  }
  if (negotiatedCapability !== false) return styleEnvironment;
  return Object.freeze({ ...styleEnvironment, mouse: false });
}

function routeMouseCapability(advanced: SytuiAdvancedAppOptions | undefined): boolean | undefined {
  const environment = advanced?.environment;
  const capabilities = environment?.capabilities;
  if (capabilities === undefined) {
    return isPeerRoute(environment?.route) ? false : undefined;
  }
  const route = environment?.route;
  const capabilityRoute = capabilities.route;
  if (route === undefined || route === "direct") {
    return capabilityRoute === undefined || capabilityRoute === "direct"
      ? capabilities.mouse
      : undefined;
  }
  return capabilityRoute === route ? capabilities.mouse : false;
}

function isPeerRoute(route: NonNullable<SytuiAdvancedAppOptions["environment"]>["route"]): boolean {
  return route === "ssh" || route === "tmux" || route === "zellij" || route === "screen";
}
