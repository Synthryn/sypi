import { cheatsheetFeature } from "./cheatsheet/index.tsx";
import { helpFeature } from "./cheatsheet/help.tsx";
import { changes } from "./changes/index.tsx";
import { lazyExplorer } from "./explorer/lazy.ts";
import { contextMenuFeature } from "./context-menu/index.tsx";
import type { Feature } from "./feature.ts";
import { lazyMultiplexers } from "./lazy-features.ts";
import { linearFeature } from "./linear/index.tsx";
import { keyPresetsFeature } from "./key-presets/index.ts";
import { messageActionsFeature } from "./message-actions/index.tsx";
import { privacyIndicator } from "./private/index.ts";
import { outline } from "./outline/index.tsx";
import { notificationCenter } from "./notification-center/index.tsx";
import { notificationsFeature } from "./notifications/index.tsx";
import { paletteFeature } from "./palette/index.tsx";
import { promptsFeature } from "./prompts/index.tsx";
import { terminalStatusFeature } from "./terminal-status/index.ts";
import { toastsFeature } from "./toasts/index.tsx";
import { regionFocusFeature } from "../shell/region-focus.ts";
import { sidebarsFeature } from "../shell/sidebars.tsx";
import { focusFeature } from "../shell/focus.ts";

/**
 * Built-in features that draw nothing on the first screen (panels, menus, the palette, toasts):
 * they install after it is drawn, with the late features.
 */
export const DEFERRED: readonly Feature[] = [
  outline,
  lazyExplorer(),
  changes,
  privacyIndicator,
  contextMenuFeature,
  messageActionsFeature,
  paletteFeature,
  cheatsheetFeature,
  helpFeature,
  notificationsFeature,
  terminalStatusFeature,
  promptsFeature,
  lazyMultiplexers(),
  toastsFeature,
  notificationCenter,
  focusFeature,
  sidebarsFeature,
  regionFocusFeature,
  keyPresetsFeature,
  linearFeature,
];
