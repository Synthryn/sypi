import { cheatsheetFeature } from "./cheatsheet/index.tsx";
import { changes } from "./changes/index.tsx";
import { composerFeature } from "./composer/index.ts";
import { contextMenuFeature } from "./context-menu/index.tsx";
import type { Feature, FeatureContext } from "./feature.ts";
import { messageActionsFeature } from "./message-actions/index.tsx";
import { outline } from "./outline/index.tsx";
import { notificationCenter } from "./notification-center/index.tsx";
import { notificationsFeature } from "./notifications/index.tsx";
import { paletteFeature } from "./palette/index.tsx";
import { panesFeature } from "./panes/index.tsx";
import { intent } from "./intent/index.tsx";
import { promptsFeature } from "./prompts/index.tsx";
import { statusline } from "./statusline/index.tsx";
import { todos } from "./todos/index.tsx";
import { toolCards } from "./tool-cards/index.tsx";

import { transcriptFeature } from "./transcript/index.ts";
import { toastsFeature } from "./toasts/index.tsx";
import { zenFeature } from "../shell/zen.ts";

/** Built-in features, installed in order. Each lives in `features/<id>/`. */
export const FEATURES: readonly Feature[] = [
  transcriptFeature,
  outline,
  statusline,
  intent,
  todos,
  changes,
  composerFeature,
  toolCards,
  contextMenuFeature,
  messageActionsFeature,
  paletteFeature,
  cheatsheetFeature,
  notificationsFeature,
  promptsFeature,
  panesFeature,
  toastsFeature,
  notificationCenter,
  zenFeature,
];

/** Installs every built-in feature; the result uninstalls them in reverse order. */
export function installFeatures(
  context: FeatureContext,
  features: readonly Feature[] = FEATURES,
): () => void {
  const undo = features.map((feature) => feature.install(context));
  return () => {
    for (const step of undo.toReversed()) step();
  };
}
